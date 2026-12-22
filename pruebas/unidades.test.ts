// Los cálculos puros: zonas horarias y cambios de hora, franjas que cruzan la medianoche, la rejilla, el .ics, las
// respuestas del formulario y la caché. Sin base de datos.
import { describe, expect, it } from "vitest";
import { CacheAgenda, TopeMinuto } from "../supabase/functions/_compartido/cache.ts";
import { enlacesCalendario, textoIcs } from "../supabase/functions/_compartido/calendario.ts";
import { type Horario, libresPorHora, porDias, tramosDe } from "../supabase/functions/_compartido/disponibilidad.ts";
import { aUtc, conSuArticulo, fechaLocal, horaLocal, minutosDe } from "../supabase/functions/_compartido/tiempo.ts";
import { correoValido, numeroValido, prefijoValido, validarRespuestas } from "../supabase/functions/_compartido/validar.ts";

describe("la hora como se escribe en cada país", () => {
  it("en España, de 0 a 24; en Latinoamérica, con am y pm", () => {
    // Las 17:30 UTC de un día de diciembre.
    const tarde = "2026-12-08T17:30:00Z";
    expect(horaLocal(tarde, "Europe/Madrid")).toBe("18:30");
    expect(horaLocal(tarde, "Atlantic/Canary")).toBe("17:30");
    expect(horaLocal(tarde, "America/Bogota")).toBe("12:30 pm");
    expect(horaLocal(tarde, "America/Mexico_City")).toBe("11:30 am");
    expect(horaLocal("2026-12-08T18:00:00Z", "America/Bogota")).toBe("1 pm");
    expect(horaLocal("2026-12-08T17:00:00Z", "America/Bogota")).toBe("12 pm");
    expect(horaLocal("2026-12-08T05:00:00Z", "America/Bogota")).toBe("12 am");
    expect(horaLocal("2026-12-08T05:15:00Z", "America/Bogota")).toBe("12:15 am");
  });

  it("«a las 1 pm» sale como «a la 1 pm», y las demás horas se quedan igual", () => {
    expect(conSuArticulo("Mañana a las 1 pm tienes tu llamada")).toBe("Mañana a la 1 pm tienes tu llamada");
    expect(conSuArticulo("el martes a las 1:30 pm")).toBe("el martes a la 1:30 pm");
    expect(conSuArticulo("a las 11 am, a las 12 pm y a las 13:00")).toBe("a las 11 am, a las 12 pm y a las 13:00");
  });
});

describe("zonas y cambios de hora", () => {
  it("las 10:00 de Madrid son las 09:00 UTC en invierno y las 08:00 en verano", () => {
    expect(aUtc(2026, 12, 8, 10, 0, "Europe/Madrid").toISOString()).toBe("2026-12-08T09:00:00.000Z");
    expect(aUtc(2026, 7, 8, 10, 0, "Europe/Madrid").toISOString()).toBe("2026-07-08T08:00:00.000Z");
  });

  it("el día que se adelanta el reloj, las 02:30 (que no existen) pasan a las 03:30", () => {
    expect(aUtc(2026, 3, 29, 2, 30, "Europe/Madrid").toISOString()).toBe("2026-03-29T01:30:00.000Z");
    expect(aUtc(2026, 3, 29, 3, 30, "Europe/Madrid").toISOString()).toBe("2026-03-29T01:30:00.000Z");
  });

  it("una semana con cambio de hora mantiene las 10:00 locales todos los días", () => {
    const h: Horario = { closer_id: "a", zona: "Europe/Madrid", semana: [1, 2, 3, 4, 5, 6, 7].map((dia) => ({ dia, franjas: [{ desde: "10:00", hasta: "11:00" }] })), fechas: [] };
    const t = tramosDe(h, Date.parse("2026-03-27T00:00:00Z"), Date.parse("2026-03-31T00:00:00Z"));
    expect(t.map((x) => new Date(x.inicio).toISOString())).toEqual(["2026-03-27T09:00:00.000Z", "2026-03-28T09:00:00.000Z", "2026-03-29T08:00:00.000Z", "2026-03-30T08:00:00.000Z"]);
  });

  it("el día de la semana y la fecha salen en la zona de cada uno", () => {
    // Lunes 7 de diciembre a las 02:00 UTC: en Madrid ya es lunes; en Ciudad de México todavía es domingo 6.
    expect(fechaLocal(new Date("2026-12-07T02:00:00Z"), "Europe/Madrid")).toMatchObject({ clave: "2026-12-07", semana: 1 });
    expect(fechaLocal(new Date("2026-12-07T02:00:00Z"), "America/Mexico_City")).toMatchObject({ clave: "2026-12-06", semana: 7 });
  });

  it("«24:00» vale como fin del día y lo demás mal escrito no", () => {
    expect(minutosDe("24:00")).toBe(1440);
    expect(minutosDe("9:30")).toBe(570);
    expect(minutosDe("25:00")).toBeNull();
    expect(minutosDe("10:60")).toBeNull();
    expect(minutosDe("diez")).toBeNull();
  });
});

describe("las horas que se ofrecen", () => {
  const reglas = { id: "ev", zona: "Europe/Madrid", minutos: 60, intervalo: 30, antelacion_minutos: 0, dias_vista: 3, margen_antes: 0, margen_despues: 0 };
  const AHORA = new Date("2026-12-07T00:00:00Z");

  it("una franja de 18:00 a 21:00 en Caracas sale de 23:00 a 02:00 en la rejilla de Madrid, cruzando la medianoche", () => {
    const caracas: Horario = { closer_id: "c", zona: "America/Caracas", semana: [{ dia: 1, franjas: [{ desde: "18:00", hasta: "21:00" }] }], fechas: [] };
    const libres = libresPorHora(reglas, AHORA, [caracas], new Map(), []);
    const horas = [...libres.keys()];
    // Lunes 18:00-21:00 en Caracas (UTC-4) = 22:00-01:00 UTC = 23:00-02:00 en Madrid. Llamadas de 60 min cada 30.
    expect(horas[0]).toBe("2026-12-07T22:00:00.000Z");
    expect(horas.at(-1)).toBe("2026-12-08T00:00:00.000Z");
    expect(horas).toHaveLength(5);
    const dias = porDias(libres, "Europe/Madrid");
    expect(dias.map((d) => d.dia)).toEqual(["2026-12-07", "2026-12-08"]);
  });

  it("tres personas libres a la misma hora dan una sola hora, con las tres detrás", () => {
    const h = (id: string): Horario => ({ closer_id: id, zona: "Europe/Madrid", semana: [{ dia: 1, franjas: [{ desde: "10:00", hasta: "11:00" }] }], fechas: [] });
    const libres = libresPorHora(reglas, AHORA, [h("a"), h("b"), h("c")], new Map(), []);
    expect([...libres.keys()]).toEqual(["2026-12-07T09:00:00.000Z"]);
    expect(libres.get("2026-12-07T09:00:00.000Z")!.sort()).toEqual(["a", "b", "c"]);
  });

  it("una fecha sin franjas quita ese día; una fecha con franjas cambia sus horas", () => {
    const h: Horario = {
      closer_id: "a",
      zona: "Europe/Madrid",
      semana: [1, 2].map((dia) => ({ dia, franjas: [{ desde: "10:00", hasta: "11:00" }] })),
      fechas: [
        { fecha: "2026-12-07", franjas: [] },
        { fecha: "2026-12-08", franjas: [{ desde: "16:00", hasta: "17:00" }] },
      ],
    };
    expect([...libresPorHora(reglas, AHORA, [h], new Map(), []).keys()]).toEqual(["2026-12-08T15:00:00.000Z"]);
  });

  it("los márgenes de una reserva bloquean las horas de alrededor", () => {
    const h: Horario = { closer_id: "a", zona: "Europe/Madrid", semana: [{ dia: 1, franjas: [{ desde: "09:00", hasta: "13:00" }] }], fechas: [] };
    const reserva = { inicio: "2026-12-07T09:00:00.000Z", fin: "2026-12-07T10:00:00.000Z", closer_id: "a", evento_id: "ev", margen_antes: 0, margen_despues: 30 };
    const horas = [...libresPorHora(reglas, AHORA, [h], new Map(), [reserva]).keys()];
    // 10:00-11:00 Madrid está reservada y 11:00-11:30 es su margen: la primera libre después es a las 11:30.
    expect(horas).not.toContain("2026-12-07T09:30:00.000Z");
    expect(horas).not.toContain("2026-12-07T10:00:00.000Z");
    expect(horas).toContain("2026-12-07T10:30:00.000Z");
    expect(horas).toContain("2026-12-07T08:00:00.000Z");
  });
});

describe("el .ics y los enlaces de calendario", () => {
  it("escapa comas, puntos y coma y saltos de línea, y dobla las líneas largas", () => {
    const t = textoIcs({ uid: "u1", dominio: "ejemplo.com", titulo: "Llamada, con Ana; diagnóstico", inicio: new Date("2026-12-08T09:00:00Z"), fin: new Date("2026-12-08T09:45:00Z"), detalles: "Línea 1\nLínea 2 ".repeat(10) });
    expect(t).toContain("SUMMARY:Llamada\\, con Ana\\; diagnóstico");
    expect(t.split("\r\n").every((l) => new TextEncoder().encode(l).length <= 75)).toBe(true);
    expect(t).toContain("DTSTART:20261208T090000Z");
    expect(t).toContain("TRIGGER:-PT15M");
  });

  it("los enlaces de Google y de Outlook llevan la hora en UTC", () => {
    const e = enlacesCalendario({ titulo: "Llamada", inicio: "2026-12-08T09:00:00Z", fin: "2026-12-08T09:45:00Z", detalles: "x", lugar: null });
    expect(e.google).toContain("dates=20261208T090000Z%2F20261208T094500Z");
    expect(e.outlook).toContain("startdt=2026-12-08T09%3A00%3A00.000Z");
  });
});

describe("el formulario", () => {
  const preguntas = [
    { id: "reto", texto: "¿Qué quieres resolver?", tipo: "larga" as const, opciones: [], otro: false, obligatoria: true },
    { id: "inversion", texto: "¿Cuánto puedes invertir?", tipo: "una" as const, opciones: ["Menos de 1.000 €", "Más de 1.000 €"], otro: false, obligatoria: true },
    { id: "como", texto: "¿Cómo nos conociste?", tipo: "varias" as const, opciones: ["Instagram", "YouTube"], otro: true, obligatoria: false },
  ];

  it("solo acepta las opciones que existen, u «Otro: …» si la pregunta lo admite", () => {
    const r = validarRespuestas(preguntas, { reto: "  Vender más  ", inversion: "Un millón", como: ["Instagram", "TikTok", "Otro: un amigo"], extra: "x" });
    expect(r.errores).toEqual({ inversion: "Elige una opción." });
    expect(r.respuestas).toEqual({ reto: "Vender más", como: ["Instagram", "Otro: un amigo"] });
  });

  it("las obligatorias sin responder dan su error", () => {
    expect(Object.keys(validarRespuestas(preguntas, {}).errores).sort()).toEqual(["inversion", "reto"]);
  });

  it("correo, prefijo y número", () => {
    expect(correoValido("ana.lopez+agenda@correo.es")).toBe(true);
    expect(correoValido("ana@correo")).toBe(false);
    expect(correoValido("ana lopez@correo.es")).toBe(false);
    expect(prefijoValido("+34")).toBe(true);
    expect(prefijoValido("34")).toBe(false);
    expect(numeroValido("600 11 22 33")).toBe(true);
    expect(numeroValido("(55) 1234-5678")).toBe(true);
    expect(numeroValido("12345")).toBe(false);
    expect(numeroValido("600abc")).toBe(false);
  });
});

describe("la caché y los topes", () => {
  it("cien peticiones a la vez esperan a una sola consulta, y si Google falla vale lo último bueno", async () => {
    let reloj = 0;
    const cache = new CacheAgenda(() => reloj);
    let n = 0;
    const buscar = async () => {
      n += 1;
      return n;
    };
    const r = await Promise.all(Array.from({ length: 100 }, () => cache.pedir("k", 1000, 10_000, buscar)));
    expect(new Set(r)).toEqual(new Set([1]));
    expect(cache.consultas).toBe(1);
    reloj = 2000;
    const viejo = await cache.pedir("k", 1000, 10_000, async () => {
      throw new Error("Google no contesta");
    });
    expect(viejo).toBe(1);
    reloj = 20_000;
    await expect(cache.pedir("k", 1000, 10_000, async () => Promise.reject(new Error("sigue caído")))).rejects.toThrow("sigue caído");
  });

  it("el tope por minuto corta a quien se pasa y se renueva al minuto", () => {
    let reloj = 0;
    const tope = new TopeMinuto(3, () => reloj);
    expect([1, 2, 3, 4].map(() => tope.cabe("ip"))).toEqual([true, true, true, false]);
    expect(tope.cabe("otra-ip")).toBe(true);
    reloj = 60_000;
    expect(tope.cabe("ip")).toBe(true);
  });
});
