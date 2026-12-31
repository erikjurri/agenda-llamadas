// Lo que su dueña toca en Google Calendar llega a la agenda, como en Calendly: mover una llamada, borrarla, pasarla a otro calendario, y lo
// que contesta quien reservó a la invitación.
import { beforeEach, describe, expect, it } from "vitest";
import { ErrorGoogle } from "../supabase/functions/_compartido/google.ts";
import { horasLibres, reservar } from "../supabase/functions/_compartido/reservar.ts";
import { servidorPanel } from "../supabase/functions/_compartido/servidor.ts";
import { persona } from "./ayuda.ts";
import { BASE, HORA, MARTES_10, MIERCOLES_10, preparar } from "./enero.ts";

const MARTES = Date.parse(MARTES_10);
const MIERCOLES = Date.parse(MIERCOLES_10);
const YO = "persona1@ejemplo.com";

let ctx: Awaited<ReturnType<typeof preparar>>;
beforeEach(async () => {
  ctx = await preparar();
});

/** Una llamada ya confirmada, con sus correos fuera y su calendario leído hace diez minutos. */
async function llamada(i = 1, hora = MARTES_10) {
  const r = await ctx.hacer(i, hora);
  await ctx.vuelta();
  await ctx.pasan(10);
  ctx.buzon.enviados.length = 0;
  const f = await ctx.fila(r.reserva.id);
  return { id: r.reserva.id, ev: f["google_evento_id"] as string, token: r.token };
}
const horaDe = async (id: string) => new Date((await ctx.fila(id))["inicio"] as string).toISOString();
const ofrece = async (h: string) => {
  const r = await horasLibres(ctx.deps, "llamada");
  if (!r.ok) throw new Error(r.motivo);
  return r.dias.some((d) => d.huecos.includes(h));
};

describe("mover una llamada en Google Calendar", () => {
  it("cambia la hora aquí, avisa a quien reservó, programa los recordatorios nuevos y libera la hora de antes", async () => {
    const a = await llamada();
    ctx.google.arrastrar(a.ev, MIERCOLES);
    const v = await ctx.vuelta();
    expect(v.calendarios).toMatchObject({ movidas: 1, canceladas: 0 });
    expect(await horaDe(a.id)).toBe(MIERCOLES_10);
    // A ella no se le avisa: la ha movido ella.
    expect(ctx.buzon.enviados.map((e) => e.para)).toEqual(["cliente1@correo.com"]);
    expect(ctx.buzon.enviados[0]!.asunto).toBe("Tu llamada cambia de hora: miércoles 9 de diciembre a las 10:00");
    expect(ctx.buzon.enviados[0]!.texto).toMatch(/https:\/\/meet\.google\.com\//);
    const nuevos = await ctx.correos(`plantilla like 'recordatorio%' and estado = 'pendiente' and (datos ->> 'inicio_programado')::timestamptz = '${MIERCOLES_10}'`);
    expect(nuevos.map((c) => c.plantilla).sort()).toEqual(["recordatorio_1h", "recordatorio_24h"]);
    // La descripción del evento dice la hora nueva.
    expect(ctx.google.eventos.get(a.ev)!.descripcion).toContain("miércoles 9 de diciembre");
    expect(await ofrece(MARTES_10)).toBe(true);
    expect(await ofrece(MIERCOLES_10)).toBe(false);
    expect(await reservar(ctx.deps, persona(2, MIERCOLES_10))).toMatchObject({ ok: false, motivo: "ocupada" });
    // Los recordatorios de la hora de antes ya no salen.
    await ctx.pasan(26 * 60);
    await ctx.vuelta();
    expect(ctx.buzon.enviados.map((e) => e.asunto)).toEqual([expect.stringContaining("cambia de hora"), "Mañana a las 10:00 tienes tu llamada"]);
  });

  it("si la mueve otra vez, avisa otra vez; y si no la toca, no avisa", async () => {
    const a = await llamada();
    ctx.google.arrastrar(a.ev, MIERCOLES);
    await ctx.vuelta();
    await ctx.pasan(6);
    await ctx.vuelta();
    expect(ctx.buzon.enviados).toHaveLength(1);
    ctx.google.arrastrar(a.ev, MARTES + 2 * HORA, 45, 0);
    await ctx.pasan(3);
    await ctx.vuelta();
    // Y de vuelta a la hora que ya tuvo.
    ctx.google.arrastrar(a.ev, MIERCOLES, 45, 0);
    await ctx.pasan(3);
    await ctx.vuelta();
    expect(ctx.buzon.enviados.map((e) => e.asunto)).toEqual([
      "Tu llamada cambia de hora: miércoles 9 de diciembre a las 10:00",
      "Tu llamada cambia de hora: martes 8 de diciembre a las 12:00",
      "Tu llamada cambia de hora: miércoles 9 de diciembre a las 10:00",
    ]);
  });

  it("espera un minuto antes de avisar, por si la soltó donde no era", async () => {
    const a = await llamada();
    ctx.google.arrastrar(a.ev, MIERCOLES, 45, 5_000);
    await ctx.vuelta();
    expect(await horaDe(a.id)).toBe(MARTES_10);
    // La devuelve a su sitio: nadie se entera.
    ctx.google.arrastrar(a.ev, MARTES, 45, 0);
    await ctx.pasan(1.2);
    await ctx.vuelta();
    await ctx.pasan(5);
    await ctx.vuelta();
    expect(ctx.buzon.enviados).toEqual([]);
    // Si la deja, sale pasado el minuto.
    await ctx.pasan(3);
    ctx.google.arrastrar(a.ev, MIERCOLES, 45, 5_000);
    await ctx.vuelta();
    expect(ctx.buzon.enviados).toEqual([]);
    await ctx.pasan(1.2);
    await ctx.vuelta();
    expect(await horaDe(a.id)).toBe(MIERCOLES_10);
    expect(ctx.buzon.enviados).toHaveLength(1);
  });

  it("encima de otra llamada manda su calendario: se quedan las dos a esa hora", async () => {
    const a = await llamada(1, MARTES_10);
    const b = await llamada(2, MIERCOLES_10);
    ctx.google.arrastrar(b.ev, MARTES);
    await ctx.vuelta();
    expect(await horaDe(a.id)).toBe(MARTES_10);
    expect(await horaDe(b.id)).toBe(MARTES_10);
    expect(ctx.buzon.enviados.map((e) => e.para)).toEqual(["cliente2@correo.com"]);
    // Y si después una de las dos personas se cambia de hora, puede.
    const c = (await ctx.deps.base.leer({ token: b.token }))!;
    expect((await reservar(ctx.deps, { ...persona(2, MIERCOLES_10), clave_envio: "cambio" }, c)).ok).toBe(true);
    expect(await ctx.fila(b.id)).toMatchObject({ estado: "cancelada", cancelada_por: "cambio_de_hora" });
    expect(await horaDe(a.id)).toBe(MARTES_10);
  });

  it("cambiar solo su duración ocupa más o menos sitio y no avisa a nadie", async () => {
    const a = await llamada();
    expect(await ofrece("2026-12-08T10:00:00.000Z")).toBe(true);
    ctx.google.arrastrar(a.ev, MARTES, 90);
    await ctx.vuelta();
    expect(new Date((await ctx.fila(a.id))["fin"] as string).toISOString()).toBe("2026-12-08T10:30:00.000Z");
    expect(await ofrece("2026-12-08T10:00:00.000Z")).toBe(false);
    expect(ctx.buzon.enviados).toEqual([]);
  });

  it("hacia el pasado o a «todo el día» no la mueve", async () => {
    const a = await llamada();
    ctx.google.arrastrar(a.ev, MARTES - 48 * HORA);
    await ctx.vuelta();
    expect(await horaDe(a.id)).toBe(MARTES_10);
    const cambios = ctx.google.cambios.bind(ctx.google);
    ctx.google.cambios = async (c, d) => (await cambios(c, d)).map((t) => ({ ...t, inicio: null, fin: null }));
    await ctx.pasan(3);
    await ctx.vuelta();
    expect(await horaDe(a.id)).toBe(MARTES_10);
    expect(ctx.buzon.enviados).toEqual([]);
  });

  it("si mientras tanto la persona la cambió desde su enlace, vale lo de la persona", async () => {
    const a = await llamada();
    // Google todavía enseña lo de antes: la llamada vieja, movida a otra hora.
    const viejo = await ctx.deps.base.calendariosPorLeer();
    expect(viejo[0]!.reservas).toHaveLength(1);
    const c = (await ctx.deps.base.leer({ token: a.token }))!;
    expect((await reservar(ctx.deps, { ...persona(1, "2026-12-10T09:00:00.000Z"), clave_envio: "cambio" }, c)).ok).toBe(true);
    expect(await ctx.deps.base.cambiarSi(a.id, { inicio: MIERCOLES_10, fin: "2026-12-09T09:45:00.000Z" }, { si_estado: "reservada", si_inicio: MARTES_10, si_evento: a.ev, forzar: true })).toBe(false);
    const viva = (await ctx.deps.base.leer({ token: a.token }))!;
    expect(new Date(viva.reserva.inicio).toISOString()).toBe("2026-12-10T09:00:00.000Z");
  });
});

describe("borrar una llamada en Google Calendar", () => {
  it("la cancela aquí, avisa a quien reservó y libera la hora", async () => {
    const a = await llamada();
    ctx.google.tirar(a.ev);
    const v = await ctx.vuelta();
    expect(v.calendarios).toMatchObject({ canceladas: 1 });
    expect(await ctx.fila(a.id)).toMatchObject({ estado: "cancelada", cancelada_por: "equipo", google_evento_id: null });
    expect(ctx.buzon.enviados.map((e) => [e.para, e.asunto])).toEqual([["cliente1@correo.com", "Tu llamada del martes 8 de diciembre está cancelada"]]);
    expect(await ofrece(MARTES_10)).toBe(true);
    // Nada más sale de esa llamada.
    await ctx.pasan(26 * 60);
    await ctx.vuelta();
    expect(ctx.buzon.enviados).toHaveLength(1);
  });

  it("si la borra y lo deshace en el momento, no pasa nada", async () => {
    const a = await llamada();
    const evento = ctx.google.eventos.get(a.ev)!;
    ctx.google.tirar(a.ev, 5_000);
    await ctx.vuelta();
    expect(await ctx.fila(a.id)).toMatchObject({ estado: "reservada" });
    ctx.google.eventos.set(a.ev, evento);
    ctx.google.arrastrar(a.ev, MARTES, 45, 0);
    await ctx.pasan(3);
    await ctx.vuelta();
    expect(await ctx.fila(a.id)).toMatchObject({ estado: "reservada", google_evento_id: a.ev });
    expect(ctx.buzon.enviados).toEqual([]);
  });

  it("pasarla a otro calendario suyo no la cancela, y ahí se sigue leyendo", async () => {
    const a = await llamada();
    ctx.google.pasarA(a.ev, "persona2@ejemplo.com");
    await ctx.vuelta();
    expect(await ctx.fila(a.id)).toMatchObject({ estado: "reservada", google_calendario: "persona2@ejemplo.com", google_evento_id: a.ev });
    expect(ctx.buzon.enviados).toEqual([]);
    await ctx.pasan(10);
    ctx.google.arrastrar(a.ev, MIERCOLES);
    await ctx.vuelta();
    expect(await horaDe(a.id)).toBe(MIERCOLES_10);
  });

  it("si desaparecen muchas de golpe no cancela ninguna y lo dice; al deshacerlo, el aviso se va", async () => {
    const h = await horasLibres(ctx.deps, "llamada");
    if (!h.ok) throw new Error(h.motivo);
    const horas = h.dias.slice(1).flatMap((d) => d.huecos).filter((_, i) => i % 3 === 0).slice(0, 11);
    const suyas: string[] = [];
    for (const [i, x] of horas.entries()) suyas.push((await ctx.hacer(i, x)).reserva.id);
    await ctx.vuelta();
    await ctx.pasan(10);
    ctx.buzon.enviados.length = 0;
    const eventos = [...ctx.google.eventos.values()];
    for (const e of eventos) ctx.google.tirar(e.id);
    await ctx.vuelta();
    for (const id of suyas) expect(await ctx.fila(id)).toMatchObject({ estado: "reservada" });
    expect(ctx.buzon.enviados).toEqual([]);
    const s = await ctx.deps.base.salud();
    expect(s.problemas).toEqual([expect.objectContaining({ que: "calendario", texto: expect.stringMatching(/^Han desaparecido 11 llamadas a la vez/) })]);
    for (const e of eventos) {
      ctx.google.eventos.set(e.id, e);
      ctx.google.arrastrar(e.id, e.inicio.getTime(), 45, 0);
    }
    await ctx.pasan(3);
    await ctx.vuelta();
    expect(await ctx.fallos()).toEqual([]);
    expect(ctx.buzon.enviados).toEqual([]);
  });
});

describe("lo demás que se lee de Google Calendar", () => {
  it("la respuesta a la invitación se guarda y la ve el panel", async () => {
    const a = await llamada();
    ctx.google.contestar(a.ev, "declined");
    expect((await ctx.vuelta()).calendarios).toMatchObject({ contestadas: 1 });
    await ctx.rpc("agenda_equipo_guardar", { email: "admin@ejemplo.com", rol: "admin" });
    const panel = servidorPanel(ctx.deps, { quienEs: async () => "admin@ejemplo.com", forma: null });
    const r = (await (await panel(new Request(`${BASE}/agenda-panel`, { method: "POST", body: JSON.stringify({ accion: "reservas" }) }))).json()) as { reservas: { respuesta_google: string }[] };
    expect(r.reservas.map((x) => x.respuesta_google)).toEqual(["declined"]);
    // Que diga que no puede no cancela nada: puede que lo hablen.
    expect(await ctx.fila(a.id)).toMatchObject({ estado: "reservada" });
    await ctx.pasan(3);
    ctx.google.contestar(a.ev, "accepted");
    await ctx.vuelta();
    expect(await ctx.fila(a.id)).toMatchObject({ respuesta_google: "accepted" });
  });

  it("una cita nueva suya avisa a las páginas abiertas y quita esa hora en la siguiente lectura", async () => {
    await llamada(1, MIERCOLES_10);
    expect(await ofrece(MARTES_10)).toBe(true);
    await ctx.pg.query("delete from agenda_pulso");
    ctx.google.apuntarCita(YO, MARTES, 45);
    await ctx.vuelta();
    expect((await ctx.pg.query<{ tabla: string }>("select tabla from agenda_pulso")).rows).toEqual([{ tabla: "agenda_reservas" }]);
    // Lo guardado de Google ya no vale en ningún servidor: la hora desaparece sin esperar a que caduque.
    expect(await ofrece(MARTES_10)).toBe(false);
  });

  it("lee cada dos minutos si hay llamadas y cada media hora si no, y no pierde lo que pasó mientras estaba parada", async () => {
    await ctx.vuelta();
    expect(ctx.google.llamadas.cambios).toBe(1);
    await ctx.pasan(10);
    await ctx.vuelta();
    expect(ctx.google.llamadas.cambios).toBe(1);
    await ctx.pasan(21);
    await ctx.vuelta();
    expect(ctx.google.llamadas.cambios).toBe(2);
    const a = await ctx.hacer(1, MARTES_10);
    const ev = (await ctx.fila(a.reserva.id))["google_evento_id"] as string;
    await ctx.pasan(3);
    await ctx.vuelta();
    expect(ctx.google.llamadas.cambios).toBe(3);
    // Google falla cuatro horas; entre medias, ella mueve la llamada.
    ctx.google.fallar = "todo";
    ctx.google.arrastrar(ev, MIERCOLES, 45, 0);
    for (let i = 0; i < 8; i++) {
      await ctx.pasan(30);
      await ctx.vuelta();
    }
    expect(await ctx.fallos()).toEqual(["google"]);
    expect(await horaDe(a.reserva.id)).toBe(MARTES_10);
    ctx.google.fallar = false;
    await ctx.pasan(3);
    await ctx.vuelta();
    expect(await horaDe(a.reserva.id)).toBe(MIERCOLES_10);
    expect(await ctx.fallos()).toEqual([]);
  });

  it("un fallo con una llamada no impide las demás, y esa se vuelve a mirar", async () => {
    const a = await llamada(1, MARTES_10);
    const b = await llamada(2, MIERCOLES_10);
    ctx.google.arrastrar(a.ev, MARTES + 2 * HORA);
    ctx.google.arrastrar(b.ev, MIERCOLES + 2 * HORA);
    const de = ctx.google.inicioEvento.bind(ctx.google);
    let falla = true;
    ctx.google.inicioEvento = async (c, id) => {
      if (falla && id === a.ev) throw new ErrorGoogle("Google no contesta (prueba)", 503);
      return de(c, id);
    };
    await ctx.vuelta();
    expect(await horaDe(a.id)).toBe(MARTES_10);
    expect(await horaDe(b.id)).toBe("2026-12-09T11:00:00.000Z");
    falla = false;
    await ctx.pasan(1.2);
    await ctx.vuelta();
    expect(await horaDe(a.id)).toBe("2026-12-08T11:00:00.000Z");
    expect(ctx.buzon.enviados).toHaveLength(2);
  });
});
