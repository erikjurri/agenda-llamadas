// Los días de mucha gente, la cola: lo que Google o el correo no terminan a tiempo lo termina ella, y ninguna confirmación se pierde ni
// sale dos veces.
import { beforeEach, describe, expect, it } from "vitest";
import { darVuelta, empujon } from "../supabase/functions/_compartido/cola.ts";
import { type Cartero, type Envio, ErrorCorreo } from "../supabase/functions/_compartido/correos.ts";
import { ErrorGoogle } from "../supabase/functions/_compartido/google.ts";
import { cancelar, horasLibres, reservar } from "../supabase/functions/_compartido/reservar.ts";
import { persona } from "./ayuda.ts";
import { BASE, HORA, LUNES_16, MARTES_10, MIERCOLES_10, preparar } from "./enero.ts";

let ctx: Awaited<ReturnType<typeof preparar>>;

describe("lo que Google no termina a tiempo", () => {
  beforeEach(async () => {
    ctx = await preparar();
  });

  it("si falla al crear el evento, la confirmación espera, la cola lo crea y sale una sola vez, con su enlace", async () => {
    ctx.google.fallar = "crear";
    const r = await ctx.hacer(1, MARTES_10);
    expect(r.closer).toBeNull();
    // La confirmación lleva el enlace: sin él todavía, no sale.
    expect(await ctx.vuelta()).toMatchObject({ enviados: 0, esperan: 1 });
    ctx.google.fallar = false;
    await ctx.pasan(1.2);
    const v = await ctx.vuelta();
    expect(v.pendientes).toMatchObject({ reservas_retomadas: 1 });
    expect(await ctx.fila(r.reserva.id)).toMatchObject({ asignacion: "asignada", asignacion_error: null });
    const [conf, ...otros] = ctx.buzon.a("cliente1@correo.com");
    expect(otros).toEqual([]);
    expect(conf!.texto).toMatch(/https:\/\/meet\.google\.com\//);
    expect(conf!.texto).toContain("La haces con Persona 1.");
    // A quien la atiende también le llega, una vez.
    expect(ctx.buzon.a("persona1@ejemplo.com")).toHaveLength(1);
    await ctx.pasan(30);
    await ctx.vuelta();
    expect(ctx.buzon.enviados).toHaveLength(2);
    expect(ctx.google.eventos.size).toBe(1);
  });

  it("con Google caído mucho rato, lo intenta cada vez más tarde, la confirmación sale a los diez minutos y el enlace después", async () => {
    ctx.google.fallar = "crear";
    const r = await ctx.hacer(1, MARTES_10);
    const intentos: number[] = [];
    let antes = ctx.google.llamadas.crear;
    for (let minuto = 1; minuto <= 40; minuto++) {
      await ctx.pasan(1);
      await ctx.vuelta();
      if (ctx.google.llamadas.crear > antes) intentos.push(minuto);
      antes = ctx.google.llamadas.crear;
    }
    // Al primer minuto y, desde ahí, 1, 2, 4, 8 y 15 minutos después.
    expect(intentos).toEqual([1, 2, 4, 8, 16, 31]);
    const conf = ctx.buzon.a("cliente1@correo.com");
    expect(conf).toHaveLength(1);
    expect(conf[0]!.texto).not.toMatch(/meet\.google\.com/);
    expect(conf[0]!.texto).toContain("Te mandamos el enlace de la videollamada antes de empezar.");
    expect(await ctx.fallos()).toEqual(["sin_evento"]);
    ctx.google.fallar = false;
    await ctx.pasan(31);
    await ctx.vuelta();
    const todos = ctx.buzon.a("cliente1@correo.com");
    expect(todos).toHaveLength(2);
    expect(todos[1]!.asunto).toMatch(/^El enlace de tu llamada del martes/);
    expect(todos[1]!.texto).toMatch(/https:\/\/meet\.google\.com\//);
    expect(await ctx.fila(r.reserva.id)).toMatchObject({ asignacion: "asignada" });
    expect(await ctx.fallos()).toEqual([]);
  });

  it("si la sala de Meet tarda, la llamada está apuntada y la confirmación espera a tener el enlace", async () => {
    ctx.google.salaTarda = true;
    const r = await ctx.hacer(1, MARTES_10);
    expect(r.closer?.nombre).toBe("Persona 1");
    // El aviso a quien la atiende no espera.
    expect(await ctx.vuelta()).toMatchObject({ enviados: 1, esperan: 1 });
    ctx.google.salaTarda = false;
    await ctx.pasan(1.2);
    await ctx.vuelta();
    const conf = ctx.buzon.a("cliente1@correo.com");
    expect(conf).toHaveLength(1);
    expect(conf[0]!.texto).toMatch(/https:\/\/meet\.google\.com\//);
    expect((await ctx.fila(r.reserva.id))["meet_url"]).toMatch(/^https:\/\/meet\.google\.com\//);
    expect(ctx.google.eventos.size).toBe(1);
  });

  it("si la llamada empieza en menos de 45 minutos, la confirmación sale sin esperar", async () => {
    await ctx.rpc("agenda_evento_guardar", { evento: { ...(await ctx.deps.base.datos("llamada"))!.evento, antelacion_minutos: 0 } });
    // Son las 8:00: se adelanta el reloj a las 15:30 y se reserva para las 16:00.
    await ctx.pasan(7.5 * 60);
    ctx.google.salaTarda = true;
    await ctx.hacer(1, LUNES_16);
    await ctx.vuelta();
    expect(ctx.buzon.a("cliente1@correo.com")).toHaveLength(1);
  });

  it("si se cancela antes de tener su evento, la cola ya no lo crea ni manda la confirmación", async () => {
    ctx.google.fallar = "crear";
    const r = await ctx.hacer(1, MARTES_10);
    await cancelar(ctx.deps, (await ctx.deps.base.leer({ id: r.reserva.id }))!, "persona");
    ctx.google.fallar = false;
    await ctx.pasan(5);
    await ctx.vuelta();
    expect(ctx.google.eventos.size).toBe(0);
    expect(ctx.buzon.a("cliente1@correo.com").map((e) => e.asunto)).toEqual([expect.stringMatching(/está cancelada$/)]);
  });

  it("si Google no contesta al reservar, vale lo que se leyó hace un rato: no se reserva encima de una cita suya", async () => {
    ctx.google.ocupadoExtra.set("persona1@ejemplo.com", [{ inicio: Date.parse(MARTES_10), fin: Date.parse(MARTES_10) + HORA }]);
    expect((await horasLibres(ctx.deps, "llamada")).ok).toBe(true);
    ctx.google.fallar = "todo";
    expect(await reservar(ctx.deps, persona(1, MARTES_10))).toMatchObject({ ok: false, motivo: "ocupada" });
    // Otra hora sin nada se guarda, y su evento lo pone la cola cuando Google vuelve.
    const r = await ctx.hacer(2, MIERCOLES_10);
    expect(await ctx.fila(r.reserva.id)).toMatchObject({ asignacion: "sin_closer" });
  });
});

describe("los correos cuando el proveedor cierra la puerta", () => {
  beforeEach(async () => {
    ctx = await preparar();
  });

  it("al llegar al tope del día paran todos sin gastar intentos, se dice, y a su hora salen todos una vez", async () => {
    for (const [i, h] of ["09:00", "10:00", "11:00", "12:00"].entries()) await ctx.hacer(i, `2026-12-08T${h}:00.000Z`);
    let cerrado = true;
    ctx.buzon.fallo = (_, n) => (cerrado && n > 3 ? new ErrorCorreo("Gmail 429: la cuenta llegó a su tope de envíos del día", "tope", HORA) : null);
    const v = await ctx.vuelta();
    expect(v).toMatchObject({ enviados: 3, errores: 0, parados: "tope" });
    // El cuarto fue el único que lo intentó contra la puerta cerrada, y tampoco gasta su intento.
    expect(ctx.buzon.intentos).toBe(4);
    const esperan = await ctx.correos("estado = 'pendiente' and enviar_en <= now()");
    expect(esperan).toHaveLength(5);
    expect(esperan.every((c) => c.intentos === 0)).toBe(true);
    expect(await ctx.fallos()).toEqual(["correo_tope"]);
    expect((await ctx.deps.base.salud()).problemas[0]!.texto).toMatch(/^La cuenta de correo ha llegado a su tope de envíos del día\. Esperan 5 correos y salen solos a partir del 07\/12 a las 09:0\d\.$/);
    // Mientras tanto nadie llama a la puerta.
    expect(await ctx.hayTrabajo()).toBe(false);
    await ctx.pasan(30);
    await ctx.vuelta();
    expect(ctx.buzon.intentos).toBe(4);
    cerrado = false;
    await ctx.pasan(31);
    expect(await ctx.hayTrabajo()).toBe(true);
    await ctx.vuelta();
    expect(ctx.buzon.enviados).toHaveLength(8);
    expect(new Set(ctx.buzon.enviados.map((e) => e.clave)).size).toBe(8);
    expect(await ctx.fallos()).toEqual([]);
  });

  it("con el permiso retirado, sale en los avisos y al volver a conectarlo sale todo", async () => {
    await ctx.hacer(1, MIERCOLES_10);
    let sin = true;
    ctx.buzon.fallo = () => (sin ? new ErrorCorreo("Gmail 401: invalid_grant", "permiso", 10 * 60_000) : null);
    expect(await ctx.vuelta()).toMatchObject({ enviados: 0, parados: "permiso" });
    expect(await ctx.fallos()).toEqual(["correo_permiso"]);
    // Pasan horas: sigue probando de vez en cuando, y el aviso dice desde cuándo.
    for (let i = 0; i < 12; i++) {
      await ctx.pasan(20);
      await ctx.vuelta();
    }
    expect(ctx.buzon.intentos).toBe(13);
    expect((await ctx.deps.base.salud()).problemas[0]!.texto).toMatch(/^No sale ningún correo desde el 07\/12 a las 08:0\d: /);
    sin = false;
    await ctx.pasan(11);
    await ctx.vuelta();
    expect(ctx.buzon.enviados.map((e) => e.para).sort()).toEqual(["cliente1@correo.com", "persona1@ejemplo.com"]);
    expect(await ctx.fallos()).toEqual([]);
  });

  it("una caída del proveedor de una hora no se lleva ninguna confirmación", async () => {
    await ctx.hacer(1, MIERCOLES_10);
    ctx.buzon.fallo = () => new Error("Gmail no contesta: más de 15 s");
    for (let i = 0; i < 60; i++) {
      await ctx.pasan(1);
      await ctx.vuelta();
    }
    expect(ctx.buzon.enviados).toEqual([]);
    ctx.buzon.fallo = null;
    await ctx.pasan(60);
    await ctx.vuelta();
    expect(ctx.buzon.enviados.map((e) => e.para).sort()).toEqual(["cliente1@correo.com", "persona1@ejemplo.com"]);
  });

  it("una dirección que no existe no para a las demás, y sale en los avisos", async () => {
    await ctx.hacer(1, MARTES_10);
    await ctx.hacer(2, MIERCOLES_10);
    ctx.buzon.fallo = (e) => (e.para === "cliente1@correo.com" ? new ErrorCorreo("Gmail 400: Invalid To header", "definitivo") : null);
    expect(await ctx.vuelta()).toMatchObject({ enviados: 3, errores: 1, parados: null });
    expect(await ctx.fallos()).toEqual(["correos_error"]);
    expect((await ctx.correos("estado = 'error'")).map((c) => c.plantilla)).toEqual(["confirmacion"]);
  });

  it("sale antes quien entra a su llamada dentro de una hora y quien acaba de reservar que los avisos al equipo", async () => {
    await ctx.hacer(1, MARTES_10);
    await ctx.pg.query("update agenda_correos set enviar_en = now() - interval '1 minute'");
    const tomados = await ctx.deps.base.tomarCorreos(10);
    expect(tomados.map((t) => t.plantilla)).toEqual(["recordatorio_1h", "confirmacion", "recordatorio_24h", "aviso_closer"]);
  });

  it("va al ritmo del proveedor", async () => {
    for (const [i, h] of ["09:00", "10:00", "11:00"].entries()) await ctx.hacer(i, `2026-12-08T${h}:00.000Z`);
    const momentos: number[] = [];
    const cartero: Cartero = { nombre: "lento", pausa: 200, enviar: async () => void momentos.push(Date.now()) };
    await darVuelta(ctx.deps, cartero);
    expect(momentos).toHaveLength(6);
    for (let i = 1; i < momentos.length; i++) expect(momentos[i]! - momentos[i - 1]!).toBeGreaterThanOrEqual(190);
  });

  it("al acabarse el tiempo de la vuelta, lo que no ha salido vuelve a la cola sin gastar intento", async () => {
    for (const [i, h] of ["09:00", "10:00", "11:00", "12:00"].entries()) await ctx.hacer(i, `2026-12-08T${h}:00.000Z`);
    const enviados: Envio[] = [];
    const cartero: Cartero = {
      nombre: "lento",
      enviar: async (e) => {
        await new Promise((r) => setTimeout(r, 700));
        enviados.push(e);
      },
    };
    const v = await darVuelta(ctx.deps, cartero, { segundos: 2 });
    expect(v.enviados).toBeLessThan(8);
    expect(v.enviados).toBe(enviados.length);
    const quedan = await ctx.correos("estado = 'pendiente' and enviar_en <= now()");
    expect(quedan).toHaveLength(8 - v.enviados);
    expect(quedan.every((c) => c.intentos === 0)).toBe(true);
    await ctx.vuelta();
    expect(enviados.length + ctx.buzon.enviados.length).toBe(8);
  });
});

describe("una vuelta cada vez", () => {
  beforeEach(async () => {
    ctx = await preparar();
  });

  it("cinco vueltas a la vez mandan cada correo una sola vez", async () => {
    for (const [i, h] of ["09:00", "10:00", "11:00", "12:00"].entries()) await ctx.hacer(i, `2026-12-08T${h}:00.000Z`);
    const v = await Promise.all(Array.from({ length: 5 }, () => ctx.vuelta()));
    expect(v.filter((x) => !x.ocupada).length).toBeGreaterThanOrEqual(1);
    expect(ctx.buzon.enviados).toHaveLength(8);
    expect(new Set(ctx.buzon.enviados.map((e) => e.clave)).size).toBe(8);
  });

  it("si una se corta a mitad, su turno caduca y la siguiente recoge lo que dejó", async () => {
    await ctx.hacer(1, MARTES_10);
    // Una vuelta que tomó el turno y un correo, y murió.
    expect(await ctx.deps.base.turno("muerta", 140)).toBe(true);
    expect(await ctx.deps.base.tomarCorreos(1)).toHaveLength(1);
    expect((await ctx.vuelta()).ocupada).toBe(true);
    expect(await ctx.hayTrabajo()).toBe(false);
    await ctx.pasan(3);
    expect(await ctx.vuelta()).toMatchObject({ ocupada: false, enviados: 1 });
    await ctx.pasan(3);
    expect(await ctx.vuelta()).toMatchObject({ enviados: 1 });
    expect(new Set(ctx.buzon.enviados.map((e) => e.para)).size).toBe(2);
  });
});

describe("cuando Google o el correo se caen un rato", () => {
  beforeEach(async () => {
    ctx = await preparar();
  });
  const LLAMADAS = ["09", "10"].flatMap((d) => ["09", "10", "11"].map((h) => `2026-12-${d}T${h}:00:00.000Z`));

  it("con Google sin contestar, los correos salen en la misma vuelta, y lo que no da tiempo a probar no gasta su intento", async () => {
    ctx.google.fallar = "crear";
    for (const [i, x] of LLAMADAS.entries()) await ctx.hacer(i, x);
    // A los diez minutos las confirmaciones dejan de esperar el enlace.
    await ctx.pasan(11);
    ctx.google.crearEvento = async () => {
      await new Promise((r) => setTimeout(r, 450));
      throw new ErrorGoogle("Google no contesta (prueba)", 503);
    };
    const v = await darVuelta(ctx.deps, ctx.buzon, { segundos: 2 });
    expect(v.enviados).toBeGreaterThanOrEqual(6);
    expect(LLAMADAS.map((_, i) => ctx.buzon.a(`cliente${i}@correo.com`).length)).toEqual(LLAMADAS.map(() => 1));
    const { rows } = await ctx.pg.query<{ n: number }>("select count(*)::int n from agenda_reservas where google_intentos > 0");
    expect(rows[0]!.n).toBeLessThanOrEqual(3);
  });

  it("si los calendarios acaban de fallar, lo que quedó a medias ni se intenta", async () => {
    ctx.google.fallar = "crear";
    await ctx.hacer(1, MIERCOLES_10);
    await ctx.vuelta();
    await ctx.pasan(3);
    ctx.google.fallar = "todo";
    const antes = ctx.google.llamadas.crear;
    expect(await ctx.vuelta()).toMatchObject({ calendarios: { fallos: 1 }, pendientes: null });
    expect(ctx.google.llamadas.crear).toBe(antes);
  });

  it("cuando Google vuelve, todo se termina en esa vuelta, sin esperar media hora al siguiente intento", async () => {
    ctx.google.fallar = "todo";
    for (const [i, x] of LLAMADAS.entries()) await ctx.hacer(i, x);
    for (let i = 0; i < 40; i++) {
      await ctx.pasan(1.3);
      await ctx.vuelta();
    }
    const esperan = await ctx.pg.query<{ n: number }>("select count(*)::int n from agenda_reservas where asignacion = 'sin_closer' and google_proximo > now() + interval '3 minutes'");
    expect(esperan.rows[0]!.n).toBeGreaterThan(0);
    ctx.google.fallar = false;
    await ctx.pasan(2);
    await ctx.vuelta();
    const { rows } = await ctx.pg.query<{ asignacion: string; meet_url: string | null }>("select asignacion, meet_url from agenda_reservas");
    expect(rows.filter((x) => x.asignacion !== "asignada" || !x.meet_url)).toEqual([]);
    // La confirmación salió sin el enlace, y ahora reciben el correo que lo lleva.
    expect(LLAMADAS.map((_, i) => ctx.buzon.a(`cliente${i}@correo.com`).at(-1)!.texto.includes("meet.google.com"))).toEqual(LLAMADAS.map(() => true));
    expect(await ctx.fallos()).toEqual([]);
  });

  it("cuando el correo vuelve, los que fallaron salen con los primeros que funcionan", async () => {
    ctx.buzon.fallo = () => new Error("Gmail 503: Backend Error");
    await ctx.hacer(1, LLAMADAS[0]!);
    for (let i = 0; i < 4; i++) {
      await ctx.vuelta();
      await ctx.pasan(10);
    }
    await ctx.vuelta();
    expect(await ctx.correos("estado = 'pendiente' and intentos >= 3 and enviar_en > now() + interval '5 minutes'")).toHaveLength(2);
    ctx.buzon.fallo = null;
    for (const [i, x] of LLAMADAS.slice(1, 4).entries()) await ctx.hacer(i + 2, x);
    await ctx.vuelta();
    expect(ctx.buzon.enviados).toHaveLength(8);
    expect(ctx.buzon.a("cliente1@correo.com")).toHaveLength(1);
  });
});

describe("la cola se pone en marcha sola", () => {
  beforeEach(async () => {
    ctx = await preparar();
  });

  it("después de una reserva, con la clave de la base; sin nada que hacer, no", async () => {
    const pedidas: { url: string; clave: string | null }[] = [];
    const pedir = async (url: string, init: RequestInit) => {
      pedidas.push({ url, clave: new Headers(init.headers).get("x-agenda-clave") });
      return new Response("{}");
    };
    // Que el calendario ya esté leído: es lo único que hay que hacer al principio.
    await ctx.vuelta();
    await empujon(ctx.deps, pedir)(true);
    expect(pedidas).toEqual([]);
    await ctx.hacer(1, MARTES_10);
    const empujar = empujon(ctx.deps, pedir);
    await Promise.all([empujar(true), empujar(true), empujar(true)]);
    expect(pedidas).toHaveLength(1);
    expect(pedidas[0]!.url).toBe(`${BASE}/agenda-correos`);
    const { rows } = await ctx.pg.query<{ valor: string }>("select valor from agenda_claves where nombre = 'cola'");
    expect(pedidas[0]!.clave).toBe(rows[0]!.valor);
  });

  it("con una visita, solo si pg_cron lleva tres minutos sin llamarla", async () => {
    let n = 0;
    const pedir = async () => {
      n += 1;
      return new Response("{}");
    };
    await ctx.vuelta();
    await ctx.hacer(1, MARTES_10);
    await empujon(ctx.deps, pedir)(false);
    expect(n).toBe(0);
    await ctx.pasan(4);
    await empujon(ctx.deps, pedir)(false);
    expect(n).toBe(1);
  });

  it("si la función no contesta, quien ha reservado no se entera", async () => {
    await ctx.hacer(1, MARTES_10);
    await expect(empujon(ctx.deps, async () => Promise.reject(new Error("sin red")))(true)).resolves.toBeUndefined();
  });
});
