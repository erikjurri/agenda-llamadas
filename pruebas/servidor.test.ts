// Las tres funciones por HTTP, como las llama la página: rutas, respuestas, topes, la trampa para robots, el enlace de
// gestionar, el .ics, los permisos del panel y la clave de la cola de correos.
import { beforeEach, describe, expect, it } from "vitest";
import { carteroConsola } from "../supabase/functions/_compartido/correos.ts";
import { servidorCorreos, servidorPanel, servidorPublico } from "../supabase/functions/_compartido/servidor.ts";
import { baseDePrueba, depsDePrueba, GoogleDeMentira, MIGRACION_3, persona, sembrar } from "./ayuda.ts";

const AHORA = new Date("2026-12-07T07:00:00Z");
const MARTES_10 = "2026-12-08T09:00:00.000Z";
const BASE = "https://prueba.supabase.co/functions/v1";

let ctx: Awaited<ReturnType<typeof preparar>>;
async function preparar(opciones: Parameters<typeof servidorPublico>[1] = {}) {
  const { pg, rpc } = await baseDePrueba();
  const s = await sembrar(rpc, { personas: 2 });
  await rpc("agenda_equipo_guardar", { email: "admin@ejemplo.com", rol: "admin" });
  await rpc("agenda_equipo_guardar", { email: "persona1@ejemplo.com", rol: "closer" });
  const google = new GoogleDeMentira(["persona1@ejemplo.com", "persona2@ejemplo.com"]);
  const deps = depsDePrueba(rpc, google, AHORA);
  const publico = servidorPublico(deps, opciones);
  const panel = servidorPanel(deps, { quienEs: async (req) => req.headers.get("x-correo"), forma: null });
  const correos = servidorCorreos(deps, { clave: "clave-larga-de-prueba", cartero: carteroConsola(() => {}) });
  const pedir = async (ruta: string, cuerpo?: unknown, cabeceras: Record<string, string> = {}) => {
    const r = await publico(
      new Request(`${BASE}/agenda${ruta}`, {
        method: cuerpo === undefined ? "GET" : "POST",
        headers: { "Content-Type": "application/json", "x-forwarded-for": "1.2.3.4", ...cabeceras },
        ...(cuerpo === undefined ? {} : { body: JSON.stringify(cuerpo) }),
      }),
    );
    return { estado: r.status, cuerpo: r.headers.get("content-type")?.includes("json") ? await r.json() : await r.text(), cabeceras: r.headers };
  };
  const enPanel = async (correo: string | null, accion: string, datos: Record<string, unknown> = {}) => {
    const r = await panel(
      new Request(`${BASE}/agenda-panel`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(correo ? { "x-correo": correo } : {}) },
        body: JSON.stringify({ accion, ...datos }),
      }),
    );
    return { estado: r.status, cuerpo: await r.json() };
  };
  const formulario = (i: number, inicio = MARTES_10) => {
    const p = persona(i, inicio);
    return { evento: p.slug, inicio: p.inicio, nombre: p.nombre, email: p.email, prefijo: p.prefijo, numero: p.numero, zona: p.zona, respuestas: p.respuestas, clave_envio: p.clave_envio, origen: { utm_source: "instagram" } };
  };
  return { pg, rpc, google, deps, publico, panel, correos, pedir, enPanel, formulario, ...s };
}

describe("la página pública", () => {
  beforeEach(async () => {
    ctx = await preparar();
  });

  it("da las horas de un evento, sin nada del equipo", async () => {
    const r = await ctx.pedir("/horas?evento=llamada");
    expect(r.estado).toBe(200);
    expect(r.cuerpo.ok).toBe(true);
    expect(r.cuerpo.dias.length).toBeGreaterThan(0);
    expect(JSON.stringify(r.cuerpo)).not.toMatch(/persona1@|closer/);
    expect((await ctx.pedir("/horas?evento=no-existe")).estado).toBe(404);
    expect((await ctx.pedir("/horas?evento=../../etc")).estado).toBe(404);
  });

  it("reserva, enseña la reserva con su enlace, da el .ics, la cambia de hora y la cancela", async () => {
    const r = await ctx.pedir("/reservar", ctx.formulario(1));
    expect(r.estado).toBe(200);
    expect(r.cuerpo).toMatchObject({ ok: true, reserva: { inicio: MARTES_10, email: "cliente1@correo.com" } });
    expect(r.cuerpo.enlace_videollamada).toMatch(/^https:\/\/meet\.google\.com\//);
    // Lo que vuelve no lleva nada interno.
    expect(Object.keys(r.cuerpo.reserva).sort()).toEqual(["email", "fin", "inicio", "nombre", "telefono", "zona"]);
    const token = r.cuerpo.token as string;

    const g = await ctx.pedir(`/gestionar?r=${token}`);
    expect(g.cuerpo).toMatchObject({ ok: true, estado: "reservada", se_puede_cambiar: true, slug: "llamada" });

    const ics = await ctx.pedir(`/ics?r=${token}`);
    expect(ics.cabeceras.get("content-type")).toContain("text/calendar");
    expect(ics.cuerpo).toContain("BEGIN:VCALENDAR");
    expect(ics.cuerpo).toContain("DTSTART:20261208T090000Z");

    const c = await ctx.pedir("/cambiar", { r: token, inicio: "2026-12-09T09:00:00.000Z", zona: "Europe/Madrid", clave_envio: "cambio-1" });
    expect(c.cuerpo).toMatchObject({ ok: true, reserva: { inicio: "2026-12-09T09:00:00.000Z" } });
    const nuevo = c.cuerpo.token as string;

    const x = await ctx.pedir("/cancelar", { r: nuevo, motivo: "Me ha surgido un viaje" });
    expect(x.cuerpo).toMatchObject({ ok: true });
    expect((await ctx.pedir(`/gestionar?r=${nuevo}`)).cuerpo.estado).toBe("cancelada");
    const icsCancelada = await ctx.pedir(`/ics?r=${nuevo}`);
    expect(icsCancelada.cuerpo).toContain("STATUS:CANCELLED");
    const fila = (await ctx.pg.query<{ origen: Record<string, string>; motivo_cancelacion: string }>("select origen, motivo_cancelacion from agenda_reservas where gestion_token = $1", [nuevo])).rows[0]!;
    expect(fila.motivo_cancelacion).toBe("Me ha surgido un viaje");
    expect(fila.origen).toEqual({ utm_source: "instagram" });
  });

  it("el enlace del primer correo lleva a la llamada que vale, por muchos cambios de hora que haya", async () => {
    const MIERCOLES = "2026-12-09T09:00:00.000Z";
    const JUEVES = "2026-12-10T09:00:00.000Z";
    const primero = (await ctx.pedir("/reservar", ctx.formulario(1))).cuerpo.token as string;
    const cuerpo = { r: primero, inicio: MIERCOLES, zona: "Europe/Madrid", clave_envio: "cambio-a" };
    const segundo = (await ctx.pedir("/cambiar", cuerpo)).cuerpo.token as string;
    expect(segundo).not.toBe(primero);
    expect((await ctx.pedir(`/gestionar?r=${primero}`)).cuerpo).toMatchObject({ ok: true, estado: "reservada", inicio: MIERCOLES, se_puede_cambiar: true, hay_otra: false });
    // El mismo cambio enviado dos veces (la red se cortó y se repite) no crea otra reserva.
    expect((await ctx.pedir("/cambiar", cuerpo)).cuerpo).toMatchObject({ ok: true, token: segundo });

    // Segundo cambio, también desde el enlace del primer correo.
    const c = await ctx.pedir("/cambiar", { r: primero, inicio: JUEVES, zona: "Europe/Madrid", clave_envio: "cambio-b" });
    expect(c.cuerpo).toMatchObject({ ok: true, reserva: { inicio: JUEVES } });
    for (const clave of [primero, segundo, c.cuerpo.token as string]) {
      expect((await ctx.pedir(`/gestionar?r=${clave}`)).cuerpo).toMatchObject({ estado: "reservada", inicio: JUEVES });
    }
    expect((await ctx.pedir(`/ics?r=${primero}`)).cuerpo).toContain("DTSTART:20261210T090000Z");

    // Y cancelar con él cancela la de ahora: no queda ninguna viva.
    expect((await ctx.pedir("/cancelar", { r: primero })).cuerpo).toMatchObject({ ok: true });
    expect((await ctx.pg.query("select 1 from agenda_reservas where estado = 'reservada'")).rows).toEqual([]);
    expect((await ctx.pedir(`/gestionar?r=${primero}`)).cuerpo).toMatchObject({ estado: "cancelada", inicio: JUEVES, hay_otra: false });
  });

  it("si la persona reservó otra por su cuenta, el enlace de la primera solo dice que la que vale es la otra", async () => {
    const primero = (await ctx.pedir("/reservar", ctx.formulario(1))).cuerpo.token as string;
    const otra = await ctx.pedir("/reservar", { ...ctx.formulario(1, "2026-12-09T09:00:00.000Z"), clave_envio: "otra-vez" });
    expect(otra.cuerpo).toMatchObject({ ok: true });
    const g = (await ctx.pedir(`/gestionar?r=${primero}`)).cuerpo;
    expect(g).toMatchObject({ estado: "cancelada", inicio: MARTES_10, se_puede_cambiar: false, hay_otra: true });
    expect(JSON.stringify(g)).not.toContain(otra.cuerpo.token);
    // Cancelar con el enlace viejo no toca la otra.
    await ctx.pedir("/cancelar", { r: primero });
    expect((await ctx.pedir(`/gestionar?r=${otra.cuerpo.token}`)).cuerpo.estado).toBe("reservada");
  });

  it("un enlace de gestionar inventado o mal formado no encuentra nada", async () => {
    expect((await ctx.pedir("/gestionar?r=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")).estado).toBe(404);
    expect((await ctx.pedir("/gestionar?r=corto")).estado).toBe(404);
    expect((await ctx.pedir("/cancelar", { r: "' or 1=1 --" })).estado).toBe(404);
  });

  it("los datos mal escritos vuelven con el error de cada campo (422)", async () => {
    const r = await ctx.pedir("/reservar", { ...ctx.formulario(1), email: "sin-arroba", respuestas: {} });
    expect(r.estado).toBe(422);
    expect(r.cuerpo.motivo).toBe("datos");
    expect(Object.keys(r.cuerpo.errores)).toContain("email");
  });

  it("la reserva hecha con el correo de alguien del equipo queda de prueba sin marcarla, y la de un cliente no", async () => {
    const MARTES_11 = "2026-12-08T10:00:00.000Z";
    expect((await ctx.pedir("/reservar", { ...ctx.formulario(1), email: "Admin@Ejemplo.com" })).estado).toBe(200);
    expect((await ctx.pedir("/reservar", ctx.formulario(2))).estado).toBe(200);
    expect((await ctx.pedir("/reservar", { ...ctx.formulario(3, MARTES_11), email: "persona2@ejemplo.com" })).estado).toBe(200);
    const filas = await ctx.pg.query("select email, es_prueba from public.agenda_reservas order by email");
    expect(filas.rows).toEqual([
      { email: "admin@ejemplo.com", es_prueba: true },
      { email: "cliente2@correo.com", es_prueba: false },
      { email: "persona2@ejemplo.com", es_prueba: true },
    ]);
  });

  it("una hora que ya no está libre vuelve como «ocupada» (409)", async () => {
    await ctx.pedir("/reservar", ctx.formulario(1));
    await ctx.pedir("/reservar", ctx.formulario(2));
    const r = await ctx.pedir("/reservar", ctx.formulario(3));
    expect(r.estado).toBe(409);
    expect(r.cuerpo.motivo).toBe("ocupada");
  });

  it("el campo trampa rellenado (un robot) no reserva nada", async () => {
    const r = await ctx.pedir("/reservar", { ...ctx.formulario(1), web_site: "https://spam.example" });
    expect(r.estado).toBe(400);
    expect((await ctx.pg.query("select 1 from agenda_reservas")).rows).toHaveLength(0);
  });

  it("frena a quien reserva sin parar: por conexión y por correo", async () => {
    ctx = await preparar({ topeReservas: 2, topeCorreoHora: 50 });
    expect((await ctx.pedir("/reservar", ctx.formulario(1))).estado).toBe(200);
    expect((await ctx.pedir("/reservar", ctx.formulario(2, "2026-12-09T09:00:00.000Z"))).estado).toBe(200);
    const tercera = await ctx.pedir("/reservar", ctx.formulario(3, "2026-12-10T09:00:00.000Z"));
    expect(tercera.estado).toBe(429);
    expect(tercera.cabeceras.get("retry-after")).toBe("60");
    expect(tercera.cuerpo).not.toHaveProperty("por");
    // Desde otra conexión sí entra.
    expect((await ctx.pedir("/reservar", ctx.formulario(3, "2026-12-10T09:00:00.000Z"), { "x-forwarded-for": "5.6.7.8" })).estado).toBe(200);

    ctx = await preparar({ topeReservas: 100, topeCorreoHora: 2 });
    const mismo = (inicio: string, n: number) => ({ ...ctx.formulario(1, inicio), clave_envio: `e-${n}` });
    await ctx.rpc("agenda_evento_guardar", { evento: { id: ctx.evento.id, una_por_persona: false } });
    expect((await ctx.pedir("/reservar", mismo(MARTES_10, 1))).estado).toBe(200);
    expect((await ctx.pedir("/reservar", mismo("2026-12-09T09:00:00.000Z", 2))).estado).toBe(200);
    const delCorreo = await ctx.pedir("/reservar", mismo("2026-12-10T09:00:00.000Z", 3));
    expect(delCorreo.estado).toBe(429);
    expect(delCorreo.cabeceras.get("retry-after")).toBe("3600");
    expect(delCorreo.cuerpo).toMatchObject({ motivo: "demasiadas", por: "correo" });
  });

  it("a quien se le adelantan una y otra vez, en un directo, le deja seguir probando", async () => {
    ctx = await preparar({ topeReservas: 100, topeCorreoHora: 2 });
    await ctx.pedir("/reservar", ctx.formulario(1));
    await ctx.pedir("/reservar", ctx.formulario(2));
    // Las dos personas del equipo ya están ocupadas a esa hora.
    for (let n = 0; n < 5; n++) {
      const r = await ctx.pedir("/reservar", { ...ctx.formulario(3), clave_envio: `prueba-${n}` });
      expect(r).toMatchObject({ estado: 409, cuerpo: { motivo: "ocupada" } });
    }
    expect((await ctx.pedir("/reservar", { ...ctx.formulario(3, "2026-12-09T09:00:00.000Z"), clave_envio: "la-buena" })).estado).toBe(200);
  });

  it("solo deja llamar desde las webs de la lista cuando hay lista", async () => {
    ctx = await preparar({ origenes: ["https://tuweb.com"] });
    const deLaLista = await ctx.publico(new Request(`${BASE}/agenda/horas`, { method: "OPTIONS", headers: { origin: "https://tuweb.com" } }));
    expect(deLaLista.status).toBe(204);
    expect(deLaLista.headers.get("access-control-allow-origin")).toBe("https://tuweb.com");
    const deFuera = await ctx.publico(new Request(`${BASE}/agenda/horas`, { method: "OPTIONS", headers: { origin: "https://otra.com" } }));
    expect(deFuera.headers.get("access-control-allow-origin")).toBe("https://tuweb.com");
  });
});

describe("el panel", () => {
  beforeEach(async () => {
    ctx = await preparar();
  });

  it("sin sesión, 401; con un correo que no está en el equipo, 403", async () => {
    expect((await ctx.enPanel(null, "todo")).estado).toBe(401);
    expect((await ctx.enPanel("intruso@ejemplo.com", "todo")).estado).toBe(403);
  });

  it("una persona admin lo ve todo y crea, duplica y borra eventos", async () => {
    const t = await ctx.enPanel("admin@ejemplo.com", "todo");
    expect(t.cuerpo).toMatchObject({ ok: true, rol: { rol: "admin" } });
    expect(t.cuerpo.eventos).toHaveLength(1);
    expect(t.cuerpo.closers).toHaveLength(2);
    expect(t.cuerpo.equipo).toHaveLength(2);

    const nuevo = await ctx.enPanel("admin@ejemplo.com", "evento_guardar", { evento: { slug: "mentoria", nombre: "Mentoría", minutos: 60, zona: "Europe/Madrid" }, closers: [ctx.personas[0]] });
    expect(nuevo.cuerpo).toMatchObject({ ok: true, evento: { slug: "mentoria", minutos: 60 } });
    const repetido = await ctx.enPanel("admin@ejemplo.com", "evento_guardar", { evento: { slug: "mentoria", nombre: "Otra" } });
    expect(repetido.cuerpo).toMatchObject({ ok: false, error: "Ese enlace ya lo usa otro evento. Elige otro." });
    const copia = await ctx.enPanel("admin@ejemplo.com", "evento_duplicar", { id: nuevo.cuerpo.evento.id });
    expect(copia.cuerpo.ok).toBe(true);
    expect((await ctx.enPanel("admin@ejemplo.com", "evento_borrar", { id: nuevo.cuerpo.evento.id })).cuerpo.ok).toBe(true);
    // La página pública ve el evento nuevo enseguida.
    expect((await ctx.pedir(`/horas?evento=${copia.cuerpo.evento.slug}`)).estado).toBe(200);
  });

  it("una persona del equipo con papel «closer» solo ve lo suyo y no puede tocar eventos", async () => {
    await ctx.pedir("/reservar", ctx.formulario(1));
    await ctx.pedir("/reservar", ctx.formulario(2));
    const t = await ctx.enPanel("persona1@ejemplo.com", "todo");
    expect(t.cuerpo.rol).toEqual({ rol: "closer", closer_id: ctx.personas[0] });
    expect(t.cuerpo.closers).toHaveLength(1);
    expect(t.cuerpo.equipo).toEqual([]);
    // La cifra de arriba cuenta las suyas, como su lista; la de la admin, las de todas.
    expect(t.cuerpo.cifras).toEqual({ proximas: 1, sin_closer: 0, correos_error: 0 });
    expect((await ctx.enPanel("admin@ejemplo.com", "todo")).cuerpo.cifras.proximas).toBe(2);
    expect((await ctx.enPanel("persona1@ejemplo.com", "evento_guardar", { evento: { nombre: "x" } })).estado).toBe(403);
    expect((await ctx.enPanel("persona1@ejemplo.com", "ajustes_guardar", { ajustes: {} })).estado).toBe(403);

    const lista = await ctx.enPanel("persona1@ejemplo.com", "reservas", { filtro: "proximas" });
    const suyas = lista.cuerpo.reservas as { id: string; closer_id: string }[];
    expect(suyas.length).toBe(1);
    expect(suyas.every((r) => r.closer_id === ctx.personas[0])).toBe(true);

    // Marca «Vino» en la suya; en la de otra persona, no puede.
    const todas = (await ctx.enPanel("admin@ejemplo.com", "reservas", { filtro: "proximas" })).cuerpo.reservas as { id: string; closer_id: string }[];
    const ajena = todas.find((r) => r.closer_id !== ctx.personas[0])!;
    expect((await ctx.enPanel("persona1@ejemplo.com", "reserva_resultado", { id: suyas[0]!.id, resultado: "asistio" })).cuerpo.ok).toBe(true);
    expect((await ctx.enPanel("persona1@ejemplo.com", "reserva_resultado", { id: ajena.id, resultado: "asistio" })).cuerpo).toMatchObject({ ok: false });
  });

  it("pasar una llamada a otra persona mueve el evento de calendario y avisa a las dos", async () => {
    const r = await ctx.pedir("/reservar", ctx.formulario(1));
    const fila = (await ctx.pg.query<{ id: string; closer_id: string }>("select id, closer_id from agenda_reservas")).rows[0]!;
    const otra = ctx.personas.find((p) => p !== fila.closer_id)!;
    const a = await ctx.enPanel("admin@ejemplo.com", "reserva_asignar", { id: fila.id, closer_id: otra });
    expect(a.cuerpo.ok).toBe(true);
    const despues = (await ctx.pg.query<{ closer_id: string; asignacion: string }>("select closer_id, asignacion from agenda_reservas where id = $1", [fila.id])).rows[0]!;
    expect(despues).toEqual({ closer_id: otra, asignacion: "asignada" });
    const correos = (await ctx.pg.query<{ plantilla: string; datos: { closer_id?: string } }>("select plantilla, datos from agenda_correos where para = 'closer'")).rows;
    expect(correos.some((c) => c.plantilla === "cancelacion_closer" && c.datos.closer_id === fila.closer_id)).toBe(true);
    expect(correos.filter((c) => c.plantilla === "aviso_closer").length).toBe(2);
    expect(r.cuerpo.ok).toBe(true);
  });

  it("no deja quitar la última cuenta admin", async () => {
    const r = await ctx.enPanel("admin@ejemplo.com", "equipo_guardar", { email: "admin@ejemplo.com", quitar: true });
    expect(r.cuerpo).toMatchObject({ ok: false });
  });
});

describe("la cola de correos", () => {
  it("sin la clave de pg_cron no hace nada", async () => {
    ctx = await preparar();
    const mal = await ctx.correos(new Request(`${BASE}/agenda-correos`, { method: "POST", headers: { "x-agenda-clave": "otra" } }));
    expect(mal.status).toBe(401);
    const bien = await ctx.correos(new Request(`${BASE}/agenda-correos`, { method: "POST", headers: { "x-agenda-clave": "clave-larga-de-prueba" } }));
    expect(bien.status).toBe(200);
  });

  it("vale la clave que crea la propia base, y ejecutar otra vez el SQL no la cambia", async () => {
    ctx = await preparar();
    const leer = async () => ((await ctx.pg.query("select valor from public.agenda_claves where nombre = 'cola'")).rows[0] as { valor: string }).valor;
    const clave = await leer();
    await ctx.pg.exec(MIGRACION_3);
    expect(await leer()).toBe(clave);
    const cola = async (valor: string) => (await ctx.correos(new Request(`${BASE}/agenda-correos`, { method: "POST", headers: { "x-agenda-clave": valor } }))).status;
    expect(await cola(clave)).toBe(200);
    expect(await cola(clave.slice(1))).toBe(401);
    expect(await cola("")).toBe(401);
  });

  it("con su clave enseña la comprobación de calendarios del panel, y sin ella no", async () => {
    ctx = await preparar();
    const pedir = (valor: string) => ctx.correos(new Request(`${BASE}/agenda-correos/calendarios`, { method: "GET", headers: { "x-agenda-clave": valor } }));
    expect((await pedir("otra")).status).toBe(401);
    const bien = await pedir("clave-larga-de-prueba");
    expect(bien.status).toBe(200);
    const cuerpo = (await bien.json()) as { ok: boolean; personas?: unknown[] };
    expect(cuerpo.ok).toBe(true);
    expect(Array.isArray(cuerpo.personas)).toBe(true);
  });
});
