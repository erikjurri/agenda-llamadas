// Los días de mucha gente, la página: los días de más cuando se llenan, varios servidores a la vez, los topes por conexión, el aviso a
// las páginas abiertas y lo que dice la agenda de su salud.
import { beforeEach, describe, expect, it } from "vitest";
import { ErrorGoogle } from "../supabase/functions/_compartido/google.ts";
import { cancelar, conSusDias, diasQueSeAbren, horasLibres, reservar } from "../supabase/functions/_compartido/reservar.ts";
import { servidorPanel, servidorPublico } from "../supabase/functions/_compartido/servidor.ts";
import type { Evento } from "../supabase/functions/_compartido/tipos.ts";
import { AHORA, depsDePrueba, persona } from "./ayuda.ts";
import { BASE, HORA, MARTES_10, MIERCOLES_10, preparar } from "./enero.ts";

let ctx: Awaited<ReturnType<typeof preparar>>;

describe("si los días que se ofrecen se llenan", () => {
  const evento = (o: Partial<Evento> = {}) => ({ zona: "Europe/Madrid", minutos: 45, margen_antes: 0, margen_despues: 0, dias_vista: 2, dias_vista_max: 5, ...o }) as Evento;
  /** Las horas cada 30 minutos desde las 9:00 UTC, `n` por día, para los días que se digan (0 es el martes 8). */
  const horas = (porDia: number[]) => {
    const m = new Map<string, string[]>();
    porDia.forEach((n, dia) => {
      for (let i = 0; i < n; i++) m.set(new Date(Date.parse(MARTES_10) + dia * 24 * HORA + i * 30 * 60_000).toISOString(), ["a"]);
    });
    return m;
  };
  const dias = (m: ReadonlyMap<string, string[]>) => [...new Set([...m.keys()].map((h) => h.slice(8, 10)))];

  it("con sitio en los suyos, enseña solo esos", () => {
    expect(dias(diasQueSeAbren(evento(), AHORA, horas([20, 20, 20, 20])))).toEqual(["08"]);
    expect(dias(diasQueSeAbren(evento({ dias_vista: 3 }), AHORA, horas([20, 20, 20, 20])))).toEqual(["08", "09"]);
  });

  it("con menos de seis llamadas libres abre los siguientes, enteros y de uno en uno", () => {
    // Diez horas cada media hora son cinco llamadas de 45 minutos: caben cinco, así que abre el día siguiente.
    expect(dias(diasQueSeAbren(evento(), AHORA, horas([10, 20, 20, 20])))).toEqual(["08", "09"]);
    expect(diasQueSeAbren(evento(), AHORA, horas([10, 20, 20, 20])).size).toBe(30);
    expect(dias(diasQueSeAbren(evento(), AHORA, horas([0, 2, 0, 20])))).toEqual(["09", "11"]);
  });

  it("no pasa nunca de su máximo y, sin máximo, no abre ninguno", () => {
    expect(conSusDias(evento()).dias_vista).toBe(5);
    const sin = evento({ dias_vista_max: null });
    expect(conSusDias(sin)).toBe(sin);
    const m = horas([1, 20]);
    expect(diasQueSeAbren(sin, AHORA, m)).toBe(m);
  });

  it("de punta a punta: el lunes lleno abre el martes, y esa hora se puede reservar", async () => {
    ctx = await preparar({ evento: { dias_vista: 1, minutos: 60, intervalo: 60 } });
    await ctx.rpc("agenda_evento_dias", { id: ctx.evento.id, dias_vista_max: 3 });
    const primero = await horasLibres(ctx.deps, "llamada");
    if (!primero.ok) throw new Error(primero.motivo);
    // Son poco más de las 8:00 y pide dos horas de antelación: el lunes quedan 11, 12, 13, 16, 17, 18 y 19.
    expect(primero.dias.map((d) => d.dia)).toEqual(["2026-12-07"]);
    const lunes = primero.dias[0]!.huecos;
    expect(lunes).toHaveLength(7);
    for (let i = 0; i < 2; i++) await ctx.hacer(i, lunes[i]!);
    const despues = await horasLibres(ctx.deps, "llamada");
    if (!despues.ok) throw new Error(despues.motivo);
    expect(despues.dias.map((d) => d.dia)).toEqual(["2026-12-07", "2026-12-08"]);
    expect((await reservar(ctx.deps, persona(20, despues.dias[1]!.huecos[0]!))).ok).toBe(true);
    // Más allá de su máximo, no.
    expect(await reservar(ctx.deps, persona(21, "2026-12-14T09:00:00.000Z"))).toMatchObject({ ok: false, motivo: "ocupada" });
  });

  it("se guarda desde el panel, se copia al duplicar y no admite cualquier número", async () => {
    ctx = await preparar();
    await ctx.rpc("agenda_equipo_guardar", { email: "admin@ejemplo.com", rol: "admin" });
    const panel = servidorPanel(ctx.deps, { quienEs: async () => "admin@ejemplo.com", forma: null });
    const pedir = async (accion: string, datos: Record<string, unknown>) =>
      (await (await panel(new Request(`${BASE}/agenda-panel`, { method: "POST", body: JSON.stringify({ accion, ...datos }) }))).json()) as { ok: boolean; error?: string; evento: Evento };
    const e = (await ctx.deps.base.datos("llamada"))!.evento;
    expect((await pedir("evento_guardar", { evento: { ...e, dias_vista: 5, dias_vista_max: 14 } })).evento).toMatchObject({ dias_vista: 5, dias_vista_max: 14 });
    expect((await pedir("evento_duplicar", { id: e.id })).evento).toMatchObject({ dias_vista_max: 14, activo: false });
    expect(await pedir("evento_guardar", { evento: { ...e, dias_vista: 5, dias_vista_max: 900 } })).toMatchObject({ ok: false, error: expect.stringContaining("1 a 365") });
    // Igual o menos que los días de siempre es no abrir ninguno más; vacío, también.
    expect((await pedir("evento_guardar", { evento: { ...e, dias_vista: 5, dias_vista_max: 5 } })).evento.dias_vista_max).toBeNull();
    expect((await pedir("evento_guardar", { evento: { ...e, dias_vista: 5, dias_vista_max: "" } })).evento.dias_vista_max).toBeNull();
  });
});

describe("varios servidores a la vez y mucha gente", () => {
  beforeEach(async () => {
    ctx = await preparar();
  });

  it("la hora que se libera en un servidor sale enseguida en los demás, aunque guarden lo de Google", async () => {
    const otro = depsDePrueba(ctx.rpc, ctx.google, AHORA, { ahora: ctx.reloj });
    const r = await ctx.hacer(1, MARTES_10);
    const tiene = async () => {
      const h = await horasLibres(otro, "llamada");
      return h.ok && h.dias.some((d) => d.huecos.includes(MARTES_10));
    };
    expect(await tiene()).toBe(false);
    const preguntas = ctx.google.llamadas.ocupado;
    expect(await tiene()).toBe(false);
    expect(ctx.google.llamadas.ocupado).toBe(preguntas);
    await cancelar(ctx.deps, (await ctx.deps.base.leer({ id: r.reserva.id }))!, "persona");
    expect(await tiene()).toBe(true);
  });

  it("veinte reservas seguidas avisan a las páginas una vez cada dos segundos, no veinte", async () => {
    await ctx.pg.query("delete from agenda_pulso");
    const h = await horasLibres(ctx.deps, "llamada");
    if (!h.ok) throw new Error(h.motivo);
    // Una de cada tres horas, para que no se pisen.
    const horas = h.dias.flatMap((d) => d.huecos).filter((_, i) => i % 3 === 0).slice(0, 20);
    const empieza = Date.now();
    await Promise.all(horas.map((x, i) => reservar(ctx.deps, persona(i, x))));
    const segundos = (Date.now() - empieza) / 1000;
    const filas = (await ctx.pg.query<{ tabla: string }>("select tabla from agenda_pulso where tabla <> 'panel'")).rows;
    expect(filas.length).toBeGreaterThan(0);
    expect(filas.length).toBeLessThanOrEqual(Math.ceil(segundos / 2) + 1);
  });

  it("que una llamada pase a tener su evento o su «No vino» avisa solo al panel", async () => {
    const r = await ctx.hacer(1, MARTES_10);
    await ctx.pg.query("delete from agenda_pulso");
    await ctx.deps.base.actualizar(r.reserva.id, { resultado: "asistio" });
    expect((await ctx.pg.query<{ tabla: string }>("select tabla from agenda_pulso")).rows).toEqual([{ tabla: "panel" }]);
  });
});

describe("la página pública con mucha gente", () => {
  let servidor: ReturnType<typeof servidorPublico>;
  const empujes: boolean[] = [];
  beforeEach(async () => {
    ctx = await preparar();
    empujes.length = 0;
    servidor = servidorPublico(ctx.deps, { empujar: (ya) => void empujes.push(ya), topeConexionHora: 3 });
  });
  const pedir = (ruta: string, o: { cuerpo?: unknown; ip?: string; cabeceras?: Record<string, string> } = {}) =>
    servidor(
      new Request(`${BASE}/agenda${ruta}`, {
        method: o.cuerpo ? "POST" : "GET",
        headers: { "x-forwarded-for": o.ip ?? "1.1.1.1", ...o.cabeceras },
        ...(o.cuerpo ? { body: JSON.stringify(o.cuerpo) } : {}),
      }),
    );
  const formulario = (i: number, inicio: string) => ({ evento: "llamada", ...persona(i, inicio) });

  it("una conexión no puede llenar la agenda con correos distintos; las demás siguen reservando", async () => {
    const horas = ["09:00", "10:00", "11:00", "12:00"].map((h) => `2026-12-08T${h}:00.000Z`);
    for (let i = 0; i < 3; i++) expect((await pedir("/reservar", { cuerpo: formulario(i, horas[i]!) })).status).toBe(200);
    const cuarta = await pedir("/reservar", { cuerpo: formulario(3, horas[3]!) });
    expect(cuarta.status).toBe(429);
    expect(await cuarta.json()).toMatchObject({ motivo: "demasiadas", por: "conexion" });
    expect((await pedir("/reservar", { cuerpo: formulario(3, horas[3]!), ip: "2.2.2.2" })).status).toBe(200);
    // Cambiar la suya de hora no es una llamada nueva.
    const { rows } = await ctx.pg.query<{ gestion_token: string }>("select gestion_token from agenda_reservas where nombre = 'Cliente 0'");
    expect((await pedir("/cambiar", { cuerpo: { r: rows[0]!.gestion_token, inicio: MIERCOLES_10 } })).status).toBe(200);
  });

  it("la conexión sale de la cabecera que pone Cloudflare, que quien pide no puede cambiar", async () => {
    const horas = ["09:00", "10:00", "11:00", "12:00"].map((h) => `2026-12-08T${h}:00.000Z`);
    for (let i = 0; i < 3; i++) expect((await pedir("/reservar", { cuerpo: formulario(i, horas[i]!), ip: `9.9.9.${i}`, cabeceras: { "cf-connecting-ip": "5.5.5.5" } })).status).toBe(200);
    expect((await pedir("/reservar", { cuerpo: formulario(3, horas[3]!), ip: "9.9.9.9", cabeceras: { "cf-connecting-ip": "5.5.5.5" } })).status).toBe(429);
  });

  it("empuja la cola después de reservar, cambiar o cancelar, y mira si hace falta con cada visita", async () => {
    await pedir("/horas?evento=llamada");
    expect(empujes).toEqual([false]);
    const r = (await (await pedir("/reservar", { cuerpo: formulario(1, MARTES_10) })).json()) as { token: string };
    await pedir("/cambiar", { cuerpo: { r: r.token, inicio: MIERCOLES_10 } });
    await pedir("/cancelar", { cuerpo: { r: r.token } });
    expect(empujes).toEqual([false, true, true, true]);
  });

  it("/salud contesta 200 si va todo bien y 503 con el código de lo que falla, sin ningún dato", async () => {
    const bien = await pedir("/salud");
    expect(bien.status).toBe(200);
    expect(await bien.json()).toEqual({ ok: true, problemas: [] });
    await ctx.hacer(1, MARTES_10);
    await ctx.pasan(11);
    const mal = await pedir("/salud");
    expect(mal.status).toBe(503);
    const cuerpo = await mal.text();
    expect(JSON.parse(cuerpo)).toEqual({ ok: false, problemas: ["cola"] });
    expect(cuerpo).not.toMatch(/cliente1|persona1/i);
  });
});

describe("dos reservas de la misma persona en el mismo instante", () => {
  it("se queda una sola, aunque la que empezó antes se guarde la última", async () => {
    ctx = await preparar();
    const a = await ctx.hacer(1, MARTES_10);
    // Como si la primera hubiera empezado a guardarse después: sin su turno, ninguna de las dos quitaría a la otra.
    await ctx.pg.query("update agenda_reservas set creada_en = creada_en + interval '3 seconds' where id = $1", [a.reserva.id]);
    const b = await reservar(ctx.deps, { ...persona(1, MIERCOLES_10), clave_envio: "desde-el-ordenador" });
    if (!b.ok) throw new Error(b.motivo);
    expect(await ctx.fila(a.reserva.id)).toMatchObject({ estado: "cancelada", cancelada_por: "nueva_reserva" });
    expect(await ctx.fila(b.reserva.id)).toMatchObject({ estado: "reservada" });
  });
});

describe("los avisos de tu CRM", () => {
  it("salen con los de la agenda, y si no se pueden leer también se dice", async () => {
    ctx = await preparar();
    expect(await ctx.fallos()).toEqual([]);
    await ctx.pg.exec(`create function public.agenda_salud_propia() returns jsonb language sql stable as $$ select '[{"que":"crm","desde":null,"texto":"1 reserva no ha entrado en su ficha."}]'::jsonb $$`);
    expect(await ctx.deps.base.salud()).toEqual({ ok: false, problemas: [{ que: "crm", desde: null, texto: "1 reserva no ha entrado en su ficha." }] });
    await ctx.pg.exec(`create or replace function public.agenda_salud_propia() returns jsonb language plpgsql stable as $$ begin raise exception 'sin tabla'; end $$`);
    expect((await ctx.deps.base.salud()).problemas[0]!.texto).toBe("Los avisos del CRM no se pueden leer: sin tabla");
    await ctx.pg.exec("drop function public.agenda_salud_propia()");
    expect(await ctx.fallos()).toEqual([]);
  });
});

describe("el permiso de Google retirado", () => {
  beforeEach(async () => {
    ctx = await preparar();
  });

  it("sale en los avisos aunque nadie reserve; las llamadas se guardan y, al volver a conectar, reciben su evento y su enlace", async () => {
    await ctx.vuelta();
    ctx.google.fallar = "permiso";
    await ctx.pasan(31);
    await ctx.vuelta();
    expect(await ctx.fallos()).toEqual(["google_permiso"]);
    const r = await ctx.hacer(1, MARTES_10);
    expect(r.closer).toBeNull();
    await ctx.pasan(20);
    await ctx.vuelta();
    expect(await ctx.fallos()).toEqual(expect.arrayContaining(["google_permiso", "sin_evento"]));
    ctx.google.fallar = false;
    await ctx.pasan(31);
    await ctx.vuelta();
    expect(await ctx.fila(r.reserva.id)).toMatchObject({ asignacion: "asignada" });
    expect(await ctx.fallos()).toEqual([]);
    expect(ctx.buzon.a("cliente1@correo.com").at(-1)!.texto).toMatch(/https:\/\/meet\.google\.com\//);
  });

  it("un calendario que ya no deja entrar se dice por su nombre, y los demás siguen", async () => {
    ctx.google.cambios = async () => {
      throw new ErrorGoogle("Google GET /calendars: 404 notFound", 404);
    };
    expect((await ctx.vuelta()).calendarios).toMatchObject({ leidos: 0, fallos: 1 });
    const s = await ctx.deps.base.salud();
    expect(s.problemas).toEqual([expect.objectContaining({ que: "calendario", texto: expect.stringContaining("persona1@ejemplo.com") })]);
  });
});
