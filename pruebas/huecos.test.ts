// Las horas que salen del Google Calendar de cada persona: solo se reserva dentro de los eventos que se llaman «Hueco libre» y
// están marcados como «Libre». Todo con un Google de mentira, salvo lo que se le pide a Google, que se mira con un fetch falso.
import { beforeEach, describe, expect, it } from "vitest";
import { googleCalendar, type Transporte } from "../supabase/functions/_compartido/google.ts";
import { abreHueco, avisosDeHuecos, type EventoHueco, parecidoAlHueco, unirTramos } from "../supabase/functions/_compartido/huecos.ts";
import { horasLibres, reservar } from "../supabase/functions/_compartido/reservar.ts";
import { servidorPanel, servidorPublico } from "../supabase/functions/_compartido/servidor.ts";
import { AHORA, baseDePrueba, type Cita, depsDePrueba, GoogleDeMentira, persona, sembrar } from "./ayuda.ts";

const ANA = "persona1@ejemplo.com";
const CLOSER = "persona2@ejemplo.com";
const ms = (iso: string) => Date.parse(iso);
/** Un Hueco libre «Libre» en el calendario de Ana, salvo que se diga otra cosa. */
const hueco = (inicio: string, fin: string, extra: Partial<Cita> = {}): Cita => ({ calendario: ANA, titulo: "Hueco libre", inicio: ms(inicio), fin: ms(fin), libre: true, ...extra });

let ctx: Awaited<ReturnType<typeof preparar>>;
async function preparar(opciones: NonNullable<Parameters<typeof sembrar>[1]> = {}) {
  const { pg, rpc } = await baseDePrueba();
  const s = await sembrar(rpc, { huecos_por: "calendario", ...opciones, evento: { minutos: 45, intervalo: 60, ...opciones.evento } });
  const google = new GoogleDeMentira(["negocio@ejemplo.com", ANA, CLOSER]);
  const deps = depsDePrueba(rpc, google, AHORA);
  const horas = async () => {
    const h = await horasLibres(deps, "llamada", { sinCache: true });
    if (!h.ok) throw new Error(h.motivo);
    return h.dias.flatMap((d) => d.huecos);
  };
  return { pg, rpc, google, deps, horas, ...s };
}

describe("el nombre del evento", () => {
  it("no distingue mayúsculas, tildes, espacios ni signos", () => {
    for (const t of ["Hueco libre", "hueco libre", "HUECO LIBRE", " Hueco libre ", "Huéco líbre", "Hueco libre 💜", "Hueco  libre", "Huecolibre"]) {
      expect(parecidoAlHueco(t, "Hueco libre"), t).toBe("igual");
    }
  });
  it("uno casi igual se avisa y uno distinto se ignora", () => {
    for (const t of ["Hueco libre tarde", "Hueco libr", "Hueco libra", "Llamadas Hueco libre"]) expect(parecidoAlHueco(t, "Hueco libre"), t).toBe("parecido");
    for (const t of ["Calendar", "Dentista", "", null, undefined, "Llamada con Marta"]) expect(parecidoAlHueco(t, "Hueco libre"), String(t)).toBeNull();
  });
  it("con otro nombre en los ajustes, el de serie ya no vale", () => {
    expect(parecidoAlHueco("Hueco libre", "Llamadas")).toBeNull();
    expect(parecidoAlHueco("llamadas", "Llamadas")).toBe("igual");
  });
});

describe("unir huecos", () => {
  it("junta los que se tocan o se pisan y deja aparte los demás", () => {
    expect(unirTramos([{ inicio: 10, fin: 20 }, { inicio: 0, fin: 10 }, { inicio: 15, fin: 17 }, { inicio: 30, fin: 40 }])).toEqual([
      { inicio: 0, fin: 20 },
      { inicio: 30, fin: 40 },
    ]);
  });
});

describe("las horas salen de los eventos Hueco libre", () => {
  beforeEach(async () => {
    ctx = await preparar();
  });

  it("sin ningún evento así no hay ninguna hora, aunque tenga el horario del panel lleno", async () => {
    expect(await ctx.horas()).toEqual([]);
    ctx.google.citas.push(hueco("2026-12-08T09:00:00Z", "2026-12-08T12:00:00Z", { titulo: "Trabajo" }));
    expect(await ctx.horas()).toEqual([]);
  });

  it("uno «Libre» da las horas que caben enteras, desde que empieza", async () => {
    // Martes de 16:15 a 18:15 de Madrid, llamadas de 45 minutos, una cada hora.
    ctx.google.citas.push(hueco("2026-12-08T15:15:00Z", "2026-12-08T17:15:00Z"));
    expect(await ctx.horas()).toEqual(["2026-12-08T15:15:00.000Z", "2026-12-08T16:15:00.000Z"]);
  });

  it("uno «Ocupado» no abre ninguna hora", async () => {
    ctx.google.citas.push(hueco("2026-12-08T15:00:00Z", "2026-12-08T18:00:00Z", { libre: false }));
    expect(await ctx.horas()).toEqual([]);
  });

  it("dentro del hueco se resta lo ocupado de ese calendario", async () => {
    ctx.google.citas.push(hueco("2026-12-08T15:00:00Z", "2026-12-08T18:00:00Z"), { calendario: ANA, titulo: "Dentista", inicio: ms("2026-12-08T16:10:00Z"), fin: ms("2026-12-08T16:30:00Z") });
    expect(await ctx.horas()).toEqual(["2026-12-08T15:00:00.000Z", "2026-12-08T17:00:00.000Z"]);
  });

  it("los que se repiten abren hueco cada día, dentro de los días que se ofrecen", async () => {
    for (let i = 0; i < 30; i++) ctx.google.citas.push(hueco(new Date(ms("2026-12-08T16:00:00Z") + i * 86_400_000).toISOString(), new Date(ms("2026-12-08T17:00:00Z") + i * 86_400_000).toISOString()));
    const h = await ctx.horas();
    expect(h[0]).toBe("2026-12-08T16:00:00.000Z");
    // Catorce días desde el lunes 7: del martes 8 al domingo 20 o lunes 21.
    expect(h.length).toBeGreaterThanOrEqual(13);
    expect(h.length).toBeLessThanOrEqual(14);
  });

  it("uno de todo el día no abre hueco", async () => {
    ctx.google.citas.push(hueco("2026-12-08T00:00:00Z", "2026-12-09T00:00:00Z", { todo_el_dia: true }));
    expect(await ctx.horas()).toEqual([]);
  });

  it("uno que cruza la medianoche abre horas a los dos lados, también la que la pisa", async () => {
    // De 22:30 del martes a 1:30 del miércoles, en Madrid.
    ctx.google.citas.push(hueco("2026-12-08T21:30:00Z", "2026-12-09T00:30:00Z"));
    const h = await horasLibres(ctx.deps, "llamada", { sinCache: true });
    expect(h.ok && h.dias).toEqual([
      { dia: "2026-12-08", huecos: ["2026-12-08T21:30:00.000Z", "2026-12-08T22:30:00.000Z"] },
      { dia: "2026-12-09", huecos: ["2026-12-08T23:30:00.000Z"] },
    ]);
  });

  it("dos pegados valen como uno: cabe una llamada entre los dos", async () => {
    ctx.google.citas.push(hueco("2026-12-08T15:00:00Z", "2026-12-08T15:30:00Z"), hueco("2026-12-08T15:30:00Z", "2026-12-08T16:00:00Z"));
    expect(await ctx.horas()).toEqual(["2026-12-08T15:00:00.000Z"]);
  });

  it("dos que se pisan no repiten horas ni las inventan", async () => {
    ctx.google.citas.push(hueco("2026-12-08T15:00:00Z", "2026-12-08T17:00:00Z"), hueco("2026-12-08T15:00:00Z", "2026-12-08T18:00:00Z"));
    expect(await ctx.horas()).toEqual(["2026-12-08T15:00:00.000Z", "2026-12-08T16:00:00.000Z", "2026-12-08T17:00:00.000Z"]);
  });

  it("uno más corto que la llamada no ofrece nada", async () => {
    ctx.google.citas.push(hueco("2026-12-08T15:00:00Z", "2026-12-08T15:40:00Z"));
    expect(await ctx.horas()).toEqual([]);
  });

  it("uno que ya ha empezado respeta la antelación y sigue su ritmo", async () => {
    // Son las 8:00 de Madrid y hacen falta 2 horas: de un hueco de 7:30 a 13:00, la primera es a las 10:30.
    ctx.google.citas.push(hueco("2026-12-07T06:30:00Z", "2026-12-07T12:00:00Z"));
    expect(await ctx.horas()).toEqual(["2026-12-07T09:30:00.000Z", "2026-12-07T10:30:00.000Z"]);
  });

  it("uno a una hora rara empieza en los 5 minutos siguientes", async () => {
    ctx.google.citas.push(hueco("2026-12-08T15:02:00Z", "2026-12-08T16:00:00Z"));
    expect(await ctx.horas()).toEqual(["2026-12-08T15:05:00.000Z"]);
  });

  it("suma los huecos de Ana y de su closer, y la misma hora sale una vez", async () => {
    ctx.google.citas.push(hueco("2026-12-08T15:00:00Z", "2026-12-08T16:00:00Z"), hueco("2026-12-08T15:00:00Z", "2026-12-08T17:00:00Z", { calendario: CLOSER }));
    expect(await ctx.horas()).toEqual(["2026-12-08T15:00:00.000Z", "2026-12-08T16:00:00.000Z"]);
    const r = await reservar(ctx.deps, persona(1, "2026-12-08T16:00:00.000Z"));
    expect(r.ok && r.closer?.calendario).toBe(CLOSER);
  });

  it("en el cambio de hora de marzo, un hueco de 1:00 a 4:00 dura dos horas", async () => {
    const marzo = await preparar({ evento: { dias_vista: 120 } });
    // El 28 de marzo de 2027 a las 2:00 pasan a ser las 3:00: de 1:00 (00:00Z) a 4:00 (02:00Z).
    marzo.google.citas.push(hueco("2027-03-28T00:00:00Z", "2027-03-28T02:00:00Z"));
    expect(await marzo.horas()).toEqual(["2027-03-28T00:00:00.000Z", "2027-03-28T01:00:00.000Z"]);
  });

  it("quien no tiene calendario no recibe llamadas", async () => {
    await ctx.rpc("agenda_closer_guardar", { closer: { id: ctx.personas[0], calendario: null } });
    ctx.google.citas.push(hueco("2026-12-08T15:00:00Z", "2026-12-08T16:00:00Z", { calendario: CLOSER }));
    expect(await ctx.horas()).toEqual(["2026-12-08T15:00:00.000Z"]);
    const r = await reservar(ctx.deps, persona(1, "2026-12-08T15:00:00.000Z"));
    expect(r.ok && r.closer?.calendario).toBe(CLOSER);
  });
});

describe("confirmar mira otra vez el calendario", () => {
  const CINCO = "2026-12-08T16:00:00.000Z";
  beforeEach(async () => {
    ctx = await preparar();
    ctx.google.citas.push(hueco("2026-12-08T16:00:00Z", "2026-12-08T18:00:00Z"));
    // La página ya está abierta, con sus horas guardadas.
    expect((await horasLibres(ctx.deps, "llamada")).ok).toBe(true);
  });

  it("reserva dentro del hueco y la llamada deja esa hora ocupada", async () => {
    const r = await reservar(ctx.deps, persona(1, CINCO));
    expect(r.ok && r.reserva.asignacion).toBe("asignada");
    expect([...ctx.google.eventos.values()]).toHaveLength(1);
    expect(await ctx.horas()).toEqual(["2026-12-08T17:00:00.000Z"]);
  });

  it("si borró el evento con la página abierta, no se confirma", async () => {
    ctx.google.citas = [];
    expect(await reservar(ctx.deps, persona(1, CINCO))).toMatchObject({ ok: false, motivo: "ocupada" });
    expect(ctx.google.llamadas.crear).toBe(0);
  });

  it("si lo pasó a «Ocupado», no se confirma", async () => {
    ctx.google.citas[0]!.libre = false;
    expect(await reservar(ctx.deps, persona(1, CINCO))).toMatchObject({ ok: false, motivo: "ocupada" });
  });

  it("si lo movió y la hora ya no cabe, no; si todavía cabe, sí", async () => {
    ctx.google.citas = [hueco("2026-12-08T16:20:00Z", "2026-12-08T18:00:00Z")];
    expect(await reservar(ctx.deps, persona(1, CINCO))).toMatchObject({ ok: false, motivo: "ocupada" });
    ctx.google.citas = [hueco("2026-12-08T15:50:00Z", "2026-12-08T17:00:00Z")];
    expect((await reservar(ctx.deps, persona(1, CINCO))).ok).toBe(true);
  });

  it("si otra agenda metió una llamada a esa hora un segundo antes, no se pisa", async () => {
    ctx.google.citas.push({ calendario: ANA, titulo: "Llamada de otra app", inicio: ms(CINCO), fin: ms(CINCO) + 30 * 60_000 });
    expect(await reservar(ctx.deps, persona(1, CINCO))).toMatchObject({ ok: false, motivo: "ocupada" });
  });

  it("dos personas a la vez a la misma hora: una entra y la otra elige otra", async () => {
    const r = await Promise.all([reservar(ctx.deps, persona(1, CINCO)), reservar(ctx.deps, persona(2, CINCO))]);
    expect(r.filter((x) => x.ok)).toHaveLength(1);
    expect(r.find((x) => !x.ok)).toMatchObject({ motivo: "ocupada" });
    expect([...ctx.google.eventos.values()]).toHaveLength(1);
  });

  it("no deja reservar fuera del hueco aunque la hora venga escrita a mano", async () => {
    for (const t of ["2026-12-08T15:30:00.000Z", "2026-12-08T17:30:00.000Z", "2026-12-08T10:00:00.000Z", "2026-12-08T16:02:00.000Z"]) {
      expect(await reservar(ctx.deps, persona(1, t)), t).toMatchObject({ ok: false, motivo: "ocupada" });
    }
  });

  it("cambiar de hora también pide un hueco abierto", async () => {
    const r = await reservar(ctx.deps, persona(1, CINCO));
    if (!r.ok) throw new Error(r.motivo);
    const suya = await ctx.deps.base.leer({ token: r.token });
    expect(await reservar(ctx.deps, { ...persona(1, "2026-12-09T16:00:00.000Z"), clave_envio: "cambio-0" }, suya)).toMatchObject({ ok: false, motivo: "ocupada" });
    expect((await reservar(ctx.deps, { ...persona(1, "2026-12-08T17:00:00.000Z"), clave_envio: "cambio-1" }, suya)).ok).toBe(true);
  });
});

describe("si Google no contesta", () => {
  beforeEach(async () => {
    ctx = await preparar();
    ctx.google.citas.push(hueco("2026-12-08T16:00:00Z", "2026-12-08T18:00:00Z"), hueco("2026-12-08T16:00:00Z", "2026-12-08T17:00:00Z", { calendario: CLOSER }));
  });

  it("no se ofrece ni se confirma ninguna hora, y se dice que es un fallo", async () => {
    ctx.google.fallar = "todo";
    expect(await horasLibres(ctx.deps, "llamada")).toMatchObject({ ok: false, motivo: "sin_calendario" });
    expect(await reservar(ctx.deps, persona(1, "2026-12-08T16:00:00.000Z"))).toEqual({ ok: false, motivo: "sin_calendario" });
    const n = await ctx.pg.query<{ n: number }>("select count(*)::int as n from agenda_reservas");
    expect(n.rows[0]!.n).toBe(0);
  });

  it("por la web contesta 503, para que la página ofrezca volver a intentarlo", async () => {
    ctx.google.fallar = "todo";
    const web = servidorPublico(ctx.deps);
    const h = await web(new Request("https://x.co/functions/v1/agenda/horas?evento=llamada", { headers: { "x-forwarded-for": "1.1.1.1" } }));
    expect(h.status).toBe(503);
    const r = await web(new Request("https://x.co/functions/v1/agenda/reservar", { method: "POST", headers: { "x-forwarded-for": "1.1.1.1" }, body: JSON.stringify({ ...persona(1, "2026-12-08T16:00:00.000Z"), evento: "llamada" }) }));
    expect(r.status).toBe(503);
  });

  it("sin Google conectado tampoco hay horas", async () => {
    expect(await horasLibres({ ...ctx.deps, google: null }, "llamada")).toMatchObject({ ok: false, motivo: "sin_calendario" });
  });

  it("si solo falla el calendario de una, se ofrecen las horas de la otra", async () => {
    ctx.google.fallarHuecos.set(ANA, { error: "sin permiso", pasajero: false });
    expect(await ctx.horas()).toEqual(["2026-12-08T16:00:00.000Z"]);
    const r = await reservar(ctx.deps, persona(1, "2026-12-08T16:00:00.000Z"));
    expect(r.ok && r.closer?.calendario).toBe(CLOSER);
  });

  it("un corte corto no borra las horas: vale lo leído hace menos de 2 minutos", async () => {
    let ahora = AHORA.getTime();
    const { CacheAgenda } = await import("../supabase/functions/_compartido/cache.ts");
    const deps = { ...ctx.deps, cache: new CacheAgenda(() => ahora) };
    expect((await horasLibres(deps, "llamada")).ok).toBe(true);
    ctx.google.fallar = "todo";
    ahora += 90_000;
    const h = await horasLibres(deps, "llamada");
    expect(h.ok && h.dias.length).toBe(1);
    ahora += 60_000;
    expect(await horasLibres(deps, "llamada")).toMatchObject({ ok: false, motivo: "sin_calendario" });
  });

  it("si falla al crear el evento, la reserva queda guardada y pendiente de persona", async () => {
    ctx.google.fallar = "crear";
    const r = await reservar(ctx.deps, persona(1, "2026-12-08T16:00:00.000Z"));
    expect(r.ok && r.reserva.asignacion).toBe("sin_closer");
  });
});

describe("los avisos del panel", () => {
  const ev = (inicio: string, fin: string, extra: Partial<EventoHueco> = {}): EventoHueco => ({ inicio: ms(inicio), fin: ms(fin), titulo: "Hueco libre", nombre: "igual", libre: true, todo_el_dia: false, ...extra });

  it("dice qué evento no abre hueco y cómo se arregla", () => {
    const avisos = avisosDeHuecos(
      [
        ev("2026-12-08T15:00:00Z", "2026-12-08T18:00:00Z", { libre: false }),
        ev("2026-12-09T15:00:00Z", "2026-12-09T18:00:00Z", { libre: false }),
        ev("2026-12-10T00:00:00Z", "2026-12-11T00:00:00Z", { todo_el_dia: true }),
        ev("2026-12-11T15:00:00Z", "2026-12-11T15:20:00Z"),
        ev("2026-12-12T15:00:00Z", "2026-12-12T18:00:00Z", { titulo: "Kalendar", nombre: "parecido" }),
        ev("2026-12-13T15:00:00Z", "2026-12-13T18:00:00Z"),
        ev("2026-12-01T15:00:00Z", "2026-12-01T18:00:00Z", { libre: false }),
      ],
      "Hueco libre",
      45,
      AHORA.getTime(),
    );
    expect(avisos.map((a) => [a.tipo, a.veces])).toEqual([["ocupado", 2], ["todo_el_dia", 1], ["corto", 1], ["nombre", 1]]);
    expect(avisos[0]!.texto).toContain("cambia «Ocupado» por «Libre»");
  });

  it("dos huecos cortos pegados en los que cabe la llamada no avisan", () => {
    expect(avisosDeHuecos([ev("2026-12-08T15:00:00Z", "2026-12-08T15:30:00Z"), ev("2026-12-08T15:30:00Z", "2026-12-08T16:00:00Z")], "Hueco libre", 45, AHORA.getTime())).toEqual([]);
  });

  it("solo abre hueco el que cumple las tres condiciones", () => {
    expect(abreHueco(ev("2026-12-08T15:00:00Z", "2026-12-08T16:00:00Z"))).toBe(true);
    for (const extra of [{ libre: false }, { todo_el_dia: true }, { nombre: "parecido" as const }]) expect(abreHueco(ev("2026-12-08T15:00:00Z", "2026-12-08T16:00:00Z", extra))).toBe(false);
  });

  it("el panel enseña los huecos de cada una y sus avisos; una closer solo ve los suyos", async () => {
    const c = await preparar();
    await c.rpc("agenda_equipo_guardar", { email: "admin@ejemplo.com", rol: "admin" });
    await c.rpc("agenda_equipo_guardar", { email: CLOSER, rol: "closer" });
    c.google.citas.push(hueco("2026-12-08T15:00:00Z", "2026-12-08T17:00:00Z"), hueco("2026-12-09T15:00:00Z", "2026-12-09T17:00:00Z", { calendario: CLOSER, libre: false }));
    const panel = servidorPanel(c.deps, { quienEs: async (req) => req.headers.get("x-correo"), forma: "oauth" });
    const pedir = async (correo: string, cuerpo: unknown) =>
      (await (await panel(new Request("https://x.co/functions/v1/agenda-panel", { method: "POST", headers: { "x-correo": correo, "x-forwarded-for": "1.1.1.1" }, body: JSON.stringify(cuerpo) }))).json()) as {
        ok: boolean;
        nombre_hueco: string;
        dias: number;
        personas: { calendario: string; ok: boolean; total_huecos: number; huecos: unknown[]; avisos: { tipo: string }[] }[];
        calendarios: unknown[];
      };
    const todo = await pedir("admin@ejemplo.com", { accion: "calendarios" });
    expect(todo).toMatchObject({ ok: true, nombre_hueco: "Hueco libre", dias: 14 });
    expect(todo.personas).toHaveLength(2);
    expect(todo.personas[0]).toMatchObject({ calendario: ANA, ok: true, total_huecos: 1, avisos: [], huecos: [{ inicio: "2026-12-08T15:00:00.000Z", fin: "2026-12-08T17:00:00.000Z" }] });
    expect(todo.personas[1]).toMatchObject({ calendario: CLOSER, ok: true, total_huecos: 0 });
    expect(todo.personas[1]!.avisos.map((a) => a.tipo)).toEqual(["ocupado"]);
    const suyo = await pedir(CLOSER, { accion: "calendarios" });
    expect(suyo.personas.map((p) => p.calendario)).toEqual([CLOSER]);
    expect(suyo.calendarios).toEqual([]);
  });

  it("con las horas del panel, enseña sus franjas y qué hay ocupado dentro de ellas", async () => {
    const c = await preparar({ huecos_por: "horario" });
    await c.rpc("agenda_equipo_guardar", { email: "admin@ejemplo.com", rol: "admin" });
    c.google.citas.push({ calendario: ANA, titulo: "Dentista", inicio: ms("2026-12-08T10:00:00Z"), fin: ms("2026-12-08T11:00:00Z") });
    const panel = servidorPanel(c.deps, { quienEs: async () => "admin@ejemplo.com", forma: "oauth" });
    const r = (await (await panel(new Request("https://x.co/functions/v1/agenda-panel", { method: "POST", body: JSON.stringify({ accion: "calendarios" }) }))).json()) as {
      nombre_hueco: string | null;
      personas: { total_huecos: number; avisos: unknown[]; ocupado_en_huecos: { inicio: string; fin: string }[] }[];
    };
    expect(r.nombre_hueco).toBeNull();
    expect(r.personas[0]!.total_huecos).toBeGreaterThan(0);
    expect(r.personas[0]!.avisos).toEqual([]);
    expect(r.personas[0]!.ocupado_en_huecos).toEqual([{ inicio: "2026-12-08T10:00:00.000Z", fin: "2026-12-08T11:00:00.000Z" }]);
  });

  it("un hueco en el que no cabe la llamada no se cuenta: sale con su aviso", async () => {
    const c = await preparar();
    await c.rpc("agenda_equipo_guardar", { email: "admin@ejemplo.com", rol: "admin" });
    c.google.citas.push(hueco("2026-12-08T15:00:00Z", "2026-12-08T17:00:00Z"), hueco("2026-12-09T15:00:00Z", "2026-12-09T15:10:00Z"));
    const panel = servidorPanel(c.deps, { quienEs: async () => "admin@ejemplo.com", forma: "oauth" });
    const r = (await (await panel(new Request("https://x.co/functions/v1/agenda-panel", { method: "POST", body: JSON.stringify({ accion: "calendarios" }) }))).json()) as {
      personas: { total_huecos: number; avisos: { tipo: string }[] }[];
    };
    expect(r.personas[0]!.total_huecos).toBe(1);
    expect(r.personas[0]!.avisos.map((a) => a.tipo)).toEqual(["corto"]);
  });

  it("cambiar el nombre en los ajustes cambia qué eventos abren hueco, sin esperar", async () => {
    const c = await preparar();
    await c.rpc("agenda_equipo_guardar", { email: "admin@ejemplo.com", rol: "admin" });
    c.google.citas.push(hueco("2026-12-08T15:00:00Z", "2026-12-08T16:00:00Z", { titulo: "Llamadas" }));
    const dias = async () => {
      const h = await horasLibres(c.deps, "llamada");
      return h.ok ? h.dias.length : -1;
    };
    expect(await dias()).toBe(0);
    const panel = servidorPanel(c.deps, { quienEs: async () => "admin@ejemplo.com", forma: null });
    const guardar = async (nombre_hueco: string) => (await (await panel(new Request("https://x.co/functions/v1/agenda-panel", { method: "POST", body: JSON.stringify({ accion: "ajustes_guardar", ajustes: { nombre_hueco } }) }))).json()) as { ok: boolean; error?: string };
    expect(await guardar("!!")).toMatchObject({ ok: false });
    expect(await guardar("llamadas")).toMatchObject({ ok: true });
    expect(await dias()).toBe(1);
  });
});

describe("lo que se le pide a Google", () => {
  const transporte: Transporte = { nombre: "oauth", base: "https://g.co", cabeceras: async () => ({}) };
  const con = (contestar: (url: string, init?: RequestInit) => { estado?: number; cuerpo: unknown }) => {
    const pedidos: { url: string; init: RequestInit | undefined }[] = [];
    const g = googleCalendar(transporte, async (u, init) => {
      pedidos.push({ url: String(u), init });
      const r = contestar(String(u), init);
      return new Response(JSON.stringify(r.cuerpo), { status: r.estado ?? 200, headers: { "Content-Type": "application/json" } });
    });
    return { g, pedidos };
  };
  const desde = new Date("2026-12-07T00:00:00Z");
  const hasta = new Date("2026-12-21T00:00:00Z");

  it("lee los eventos desplegados, en todas sus páginas, y entiende «Libre», «Ocupado» y todo el día", async () => {
    const { g, pedidos } = con((url) =>
      url.includes("pageToken=dos")
        ? { cuerpo: { items: [{ summary: "Hueco libre", start: { date: "2026-12-10" }, end: { date: "2026-12-11" }, transparency: "transparent" }] } }
        : {
            cuerpo: {
              nextPageToken: "dos",
              items: [
                { summary: "Hueco libre", transparency: "transparent", start: { dateTime: "2026-12-08T16:00:00+01:00" }, end: { dateTime: "2026-12-08T18:00:00+01:00" } },
                { summary: "hueco libre", start: { dateTime: "2026-12-09T16:00:00+01:00" }, end: { dateTime: "2026-12-09T18:00:00+01:00" } },
                { summary: "Hueco libre", status: "cancelled", transparency: "transparent", start: { dateTime: "2026-12-09T10:00:00+01:00" }, end: { dateTime: "2026-12-09T11:00:00+01:00" } },
                { summary: "Cita privada", start: { dateTime: "2026-12-09T12:00:00+01:00" }, end: { dateTime: "2026-12-09T13:00:00+01:00" } },
              ],
            },
          },
    );
    const r = (await g.huecos([ANA], desde, hasta, "Hueco libre")).get(ANA)!;
    expect(r.error).toBeNull();
    expect(r.eventos.map((e) => [e.titulo, e.libre, e.todo_el_dia])).toEqual([
      ["Hueco libre", true, false],
      ["hueco libre", false, false],
      ["Hueco libre", true, true],
    ]);
    expect(r.eventos[0]!.inicio).toBe(ms("2026-12-08T15:00:00Z"));
    expect(pedidos).toHaveLength(2);
    expect(pedidos[0]!.url).toContain("singleEvents=true");
  });

  it("un calendario sin permiso vuelve con su error y no tumba a los demás", async () => {
    const { g } = con((url) => (url.includes("persona2") ? { estado: 404, cuerpo: { error: { message: "Not Found" } } } : { cuerpo: { items: [] } }));
    const r = await g.huecos([ANA, CLOSER], desde, hasta, "Hueco libre");
    expect(r.get(ANA)).toMatchObject({ error: null });
    expect(r.get(CLOSER)).toMatchObject({ eventos: [], pasajero: false });
    expect(r.get(CLOSER)!.error).toBeTruthy();
  });

  it("escribe la llamada como «Ocupado»", async () => {
    const { g, pedidos } = con(() => ({ cuerpo: { id: "x", hangoutLink: "https://meet.google.com/aaa-bbbb-ccc" } }));
    await g.crearEvento(ANA, {
      titulo: "Llamada", descripcion: "", inicio: new Date("2026-12-08T16:00:00Z"), fin: new Date("2026-12-08T16:45:00Z"), zona: "Europe/Madrid", invitado: null, meet: true,
      peticion: "11111111-2222-3333-4444-555555555555",
    } as Parameters<typeof g.crearEvento>[1]);
    expect(JSON.parse(String(pedidos[0]!.init!.body))).toMatchObject({ transparency: "opaque" });
  });
});
