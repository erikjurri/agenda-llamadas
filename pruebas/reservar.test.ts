// El recorrido entero contra una base Postgres (PGlite) y un Google de mentira: horas, reservar, el reparto,
// Google que falla, cambiar de hora, cancelar, una persona una llamada y los correos que se programan.
import { beforeEach, describe, expect, it } from "vitest";
import { cancelar, horasLibres, reservar } from "../supabase/functions/_compartido/reservar.ts";
import { baseDePrueba, depsDePrueba, GoogleDeMentira, persona, sembrar } from "./ayuda.ts";

// Lunes 7 de diciembre de 2026, 08:00 en Madrid.
const AHORA = new Date("2026-12-07T07:00:00Z");
// Martes 8 a las 10:00 en Madrid.
const MARTES_10 = "2026-12-08T09:00:00.000Z";

let ctx: Awaited<ReturnType<typeof preparar>>;
async function preparar(opciones: Parameters<typeof sembrar>[1] = {}) {
  const { pg, rpc } = await baseDePrueba();
  const s = await sembrar(rpc, opciones);
  const google = new GoogleDeMentira(["negocio@ejemplo.com", "persona1@ejemplo.com", "persona2@ejemplo.com", "persona3@ejemplo.com"]);
  const deps = depsDePrueba(rpc, google, AHORA);
  const correos = async () => (await pg.query<{ plantilla: string; para: string; clave: string }>("select plantilla, para, clave from agenda_correos order by creado_en, plantilla")).rows;
  return { pg, rpc, google, deps, correos, ...s };
}

describe("las horas", () => {
  beforeEach(async () => {
    ctx = await preparar();
  });

  it("salen en la rejilla del evento, dentro del horario y con la antelación mínima", async () => {
    const h = await horasLibres(ctx.deps, "llamada");
    expect(h.ok).toBe(true);
    if (!h.ok) return;
    const lunes = h.dias.find((d) => d.dia === "2026-12-07")!;
    // Lunes 08:00 + 2 h de antelación: la primera es a las 10:00. Llamadas de 45 min cada 30: la última de la mañana
    // empieza a las 13:00 (acaba 13:45) y la de la tarde a las 19:00.
    expect(lunes.huecos[0]).toBe("2026-12-07T09:00:00.000Z");
    expect(lunes.huecos).toContain("2026-12-07T12:00:00.000Z");
    expect(lunes.huecos).not.toContain("2026-12-07T12:30:00.000Z");
    expect(lunes.huecos.at(-1)).toBe("2026-12-07T18:00:00.000Z");
    // Ni sábado ni domingo.
    expect(h.dias.find((d) => d.dia === "2026-12-12")).toBeUndefined();
  });

  it("no enseñan nada del equipo", async () => {
    const h = await horasLibres(ctx.deps, "llamada");
    const texto = JSON.stringify(h);
    expect(texto).not.toContain("persona1@");
    expect(texto).not.toContain("closer");
  });

  it("una hora ocupada en Google de todas las personas desaparece; de una sola, sigue", async () => {
    const t = { inicio: Date.parse(MARTES_10), fin: Date.parse(MARTES_10) + 45 * 60_000 };
    ctx.google.ocupadoExtra.set("persona1@ejemplo.com", [t]);
    let h = await horasLibres(ctx.deps, "llamada", { sinCache: true });
    expect(h.ok && h.dias.some((d) => d.huecos.includes(MARTES_10))).toBe(true);
    ctx.google.ocupadoExtra.set("persona2@ejemplo.com", [t]);
    h = await horasLibres(ctx.deps, "llamada", { sinCache: true });
    expect(h.ok && h.dias.some((d) => d.huecos.includes(MARTES_10))).toBe(false);
  });

  it("un evento apagado dice «cerrado» y uno que no existe, «no_existe»", async () => {
    await ctx.rpc("agenda_evento_guardar", { evento: { id: ctx.evento.id, activo: false } });
    expect(await horasLibres(ctx.deps, "llamada")).toMatchObject({ ok: false, motivo: "cerrado" });
    expect(await horasLibres(ctx.deps, "otra")).toMatchObject({ ok: false, motivo: "no_existe" });
  });

  it("cien visitas a la vez hacen una sola consulta de lo ocupado a Google", async () => {
    await Promise.all(Array.from({ length: 100 }, () => horasLibres(ctx.deps, "llamada")));
    expect(ctx.google.llamadas.ocupado).toBe(1);
  });
});

describe("reservar", () => {
  beforeEach(async () => {
    ctx = await preparar();
  });

  it("guarda la reserva, crea el evento con Meet en el calendario de su persona y programa los correos", async () => {
    const r = await reservar(ctx.deps, persona(1, MARTES_10));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.reserva.asignacion).toBe("asignada");
    expect(r.closer?.nombre).toMatch(/Persona/);
    expect(r.reserva.meet_url).toMatch(/^https:\/\/meet\.google\.com\//);
    expect(r.reserva.telefono).toBe("+34 600000001");
    const ev = [...ctx.google.eventos.values()][0]!;
    expect(ev.calendario).toBe(r.closer!.calendario);
    expect(ev.invitado?.email).toBe("cliente1@correo.com");
    expect(ev.descripcion).toContain("Tu llamada: martes 8 de diciembre, de 10:00 a 10:45 (hora de España)");
    expect(ev.descripcion).toContain("¿Qué quieres resolver? Quiero ordenar mi agenda");
    expect(ev.descripcion).toContain("https://ejemplo.com/reservar/gestionar/");
    const plantillas = (await ctx.correos()).map((c) => c.plantilla).sort();
    expect(plantillas).toEqual(["aviso_closer", "confirmacion", "recordatorio_1h", "recordatorio_24h"]);
  });

  it("el mismo envío dos veces da la misma reserva", async () => {
    const a = await reservar(ctx.deps, persona(1, MARTES_10));
    const b = await reservar(ctx.deps, persona(1, MARTES_10));
    expect(a.ok && b.ok && a.reserva.id === b.reserva.id).toBe(true);
    expect(ctx.google.llamadas.crear).toBe(1);
  });

  it("rechaza los datos mal escritos, campo a campo", async () => {
    const r = await reservar(ctx.deps, { ...persona(1, MARTES_10), email: "no-es-un-correo", numero: "12", respuestas: {} });
    expect(r).toMatchObject({ ok: false, motivo: "datos" });
    if (r.ok) return;
    expect(Object.keys(r.errores!).sort()).toEqual(["email", "pregunta:presupuesto", "pregunta:reto", "telefono"]);
  });

  it("no acepta una hora fuera de la rejilla, del horario o pasada", async () => {
    expect(await reservar(ctx.deps, persona(1, "2026-12-08T09:10:00.000Z"))).toMatchObject({ ok: false, motivo: "ocupada" });
    expect(await reservar(ctx.deps, persona(1, "2026-12-08T06:00:00.000Z"))).toMatchObject({ ok: false, motivo: "ocupada" });
    expect(await reservar(ctx.deps, persona(1, "2026-12-07T07:30:00.000Z"))).toMatchObject({ ok: false, motivo: "ocupada" });
  });

  it("con dos personas, la tercera reserva a la misma hora no cabe", async () => {
    expect((await reservar(ctx.deps, persona(1, MARTES_10))).ok).toBe(true);
    expect((await reservar(ctx.deps, persona(2, MARTES_10))).ok).toBe(true);
    expect(await reservar(ctx.deps, persona(3, MARTES_10))).toMatchObject({ ok: false, motivo: "ocupada" });
    const r = await reservar(ctx.deps, persona(1, MARTES_10));
    expect(r.ok).toBe(true);
  });

  it("una llamada de 45 minutos bloquea la de media hora después de la misma persona", async () => {
    const { pg } = ctx;
    await pg.query("update agenda_evento_closers set activo = false where closer_id = $1", [ctx.personas[1]]);
    expect((await reservar(ctx.deps, persona(1, MARTES_10))).ok).toBe(true);
    const h = await horasLibres(ctx.deps, "llamada", { sinCache: true });
    expect(h.ok && h.dias.some((d) => d.huecos.includes("2026-12-08T09:30:00.000Z"))).toBe(false);
    expect(h.ok && h.dias.some((d) => d.huecos.includes("2026-12-08T10:00:00.000Z"))).toBe(true);
  });

  it("si Google falla al crear el evento, la reserva se queda «sin_closer» y la persona ve «con el equipo»", async () => {
    ctx.google.fallar = "crear";
    const r = await reservar(ctx.deps, persona(1, MARTES_10));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.reserva.asignacion).toBe("sin_closer");
    expect(r.closer).toBeNull();
    const plantillas = (await ctx.correos()).map((c) => c.plantilla);
    expect(plantillas).toContain("confirmacion");
    expect(plantillas).not.toContain("aviso_closer");
  });

  it("sin Google conectado, reparte por horario y la reserva es de su persona sin evento", async () => {
    const deps = depsDePrueba(ctx.rpc, null, AHORA);
    const r = await reservar(deps, persona(1, MARTES_10));
    expect(r.ok && r.reserva.asignacion === "asignada" && r.closer !== null && r.reserva.meet_url === null).toBe(true);
  });

  it("una persona, una llamada: al reservar otra hora se cancela la de antes y se borra su evento", async () => {
    const a = await reservar(ctx.deps, persona(1, MARTES_10));
    const b = await reservar(ctx.deps, { ...persona(1, "2026-12-09T09:00:00.000Z"), clave_envio: "otro-envio" });
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    const antes = await ctx.deps.base.leer({ id: a.reserva.id });
    expect(antes?.reserva.estado).toBe("cancelada");
    expect(ctx.google.eventos.has(a.reserva.google_evento_id!)).toBe(false);
  });

  it("el reparto «equilibrado» da la siguiente a quien menos tiene", async () => {
    await ctx.rpc("agenda_evento_guardar", { evento: { id: ctx.evento.id, reparto: "equilibrado", una_por_persona: false } });
    const a = await reservar(ctx.deps, persona(1, MARTES_10));
    const b = await reservar(ctx.deps, persona(2, "2026-12-09T09:00:00.000Z"));
    expect(a.ok && b.ok && a.reserva.closer_id !== b.reserva.closer_id).toBe(true);
  });

  it("el máximo de llamadas al día de una persona la saca de ese día", async () => {
    await ctx.rpc("agenda_closer_guardar", { closer: { id: ctx.personas[0], tope_dia: 1 } });
    await ctx.rpc("agenda_closer_guardar", { closer: { id: ctx.personas[1], tope_dia: 1 } });
    expect((await reservar(ctx.deps, persona(1, MARTES_10))).ok).toBe(true);
    expect((await reservar(ctx.deps, persona(2, "2026-12-08T15:00:00.000Z"))).ok).toBe(true);
    expect(await reservar(ctx.deps, persona(3, "2026-12-08T16:00:00.000Z"))).toMatchObject({ ok: false, motivo: "ocupada" });
  });
});

describe("cambiar y cancelar", () => {
  beforeEach(async () => {
    ctx = await preparar({ personas: 1 });
  });

  it("cambiar de hora con la misma persona mueve su evento, conserva el Meet y cancela la de antes", async () => {
    const a = await reservar(ctx.deps, persona(1, MARTES_10));
    if (!a.ok) throw new Error("no reservó");
    const c = await ctx.deps.base.leer({ token: a.token });
    // 30 minutos después: se pisa con la llamada de antes, que no ocupa porque es la que se mueve.
    const b = await reservar(ctx.deps, { ...persona(1, "2026-12-08T09:30:00.000Z"), clave_envio: "cambio-1" }, c);
    expect(b.ok).toBe(true);
    if (!b.ok) return;
    expect(b.reserva.reagendada_de).toBe(a.reserva.id);
    expect(b.reserva.meet_url).toBe(a.reserva.meet_url);
    expect(ctx.google.llamadas.mover).toBe(1);
    expect(ctx.google.eventos.size).toBe(1);
    expect((await ctx.deps.base.leer({ id: a.reserva.id }))?.reserva.estado).toBe("cancelada");
    expect((await ctx.correos()).map((x) => x.plantilla)).toContain("cambio");
  });

  it("si la hora nueva no cabe, la de antes se queda como estaba", async () => {
    const a = await reservar(ctx.deps, persona(1, MARTES_10));
    const b = await reservar(ctx.deps, { ...persona(2, "2026-12-09T09:00:00.000Z") });
    if (!a.ok || !b.ok) throw new Error("no reservó");
    const c = await ctx.deps.base.leer({ token: a.token });
    const r = await reservar(ctx.deps, { ...persona(1, "2026-12-09T09:00:00.000Z"), clave_envio: "cambio-2" }, c);
    expect(r).toMatchObject({ ok: false, motivo: "ocupada" });
    expect((await ctx.deps.base.leer({ id: a.reserva.id }))?.reserva.estado).toBe("reservada");
  });

  it("cancelar borra el evento, libera la hora y programa los dos correos; cancelar otra vez no hace nada", async () => {
    const a = await reservar(ctx.deps, persona(1, MARTES_10));
    if (!a.ok) throw new Error("no reservó");
    const c = (await ctx.deps.base.leer({ token: a.token }))!;
    expect(await cancelar(ctx.deps, c, "persona", "Me ha surgido un viaje")).toEqual({ ok: true });
    expect(ctx.google.eventos.size).toBe(0);
    const h = await horasLibres(ctx.deps, "llamada");
    expect(h.ok && h.dias.some((d) => d.huecos.includes(MARTES_10))).toBe(true);
    const plantillas = (await ctx.correos()).map((x) => x.plantilla);
    expect(plantillas).toContain("cancelacion");
    expect(plantillas).toContain("cancelacion_closer");
    const otra = (await ctx.deps.base.leer({ token: a.token }))!;
    expect(await cancelar(ctx.deps, otra, "persona")).toEqual({ ok: true });
    expect(ctx.google.llamadas.borrar).toBe(1);
  });
});
