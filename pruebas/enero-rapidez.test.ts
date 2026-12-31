// Que la persona espere poco aunque Google vaya lento o llegue a su tope por minuto: cuántas veces se le pregunta y cuánto se le espera.
import { beforeEach, describe, expect, it } from "vitest";
import { cancelar, horasLibres, PLAZO, reservar } from "../supabase/functions/_compartido/reservar.ts";
import { persona } from "./ayuda.ts";
import { LUNES_16, MARTES_10, MIERCOLES_10, preparar } from "./enero.ts";

type Todo = Awaited<ReturnType<typeof preparar>>;
let t: Todo;
const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Google tarda `ms` en decir lo ocupado. */
const tarda = (ms: number) => {
  const antes = t.google.ocupado.bind(t.google);
  t.google.ocupado = async (...a) => {
    await espera(ms);
    return antes(...a);
  };
};
const libres = async () => {
  const h = await horasLibres(t.deps, "llamada");
  if (!h.ok) throw new Error(h.motivo);
  return new Set(h.dias.flatMap((d) => d.huecos));
};
/** Las horas de lunes a viernes de esa semana, de media en media hora sin pisarse: 45 minutos cada una. */
const HORAS = [7, 8, 9, 10, 11].flatMap((dia) => ["08:00", "09:00", "10:00", "11:00", "12:00", "15:00", "16:00", "17:00", "18:00"].map((h) => `2026-12-${String(dia).padStart(2, "0")}T${h}:00.000Z`));

describe("Lo que se le pregunta a Google cuando reserva mucha gente", () => {
  beforeEach(async () => {
    t = await preparar({ personas: 2 });
  });

  it("cuarenta personas miran las horas y reservan a la vez: una pregunta, no ochenta", async () => {
    tarda(30);
    const vistas = await Promise.all(Array.from({ length: 40 }, () => libres()));
    expect(vistas.every((v) => v.size > 40)).toBe(true);
    const hechas = await Promise.all(HORAS.slice(5, 45).map((h, i) => reservar(t.deps, persona(i, h))));
    expect(hechas.filter((r) => r.ok).length).toBe(40);
    expect(t.google.llamadas.ocupado).toBe(1);
    expect(t.google.llamadas.lista).toBe(1);
  });

  it("pasados diez segundos se vuelve a mirar: una cita recién puesta en Google no se pisa", async () => {
    expect((await libres()).has(MARTES_10)).toBe(true);
    t.google.apuntarCita("persona1@ejemplo.com", Date.parse(MARTES_10), 45);
    t.google.apuntarCita("persona2@ejemplo.com", Date.parse(MARTES_10), 45);
    await t.pasan(0.25);
    expect(await reservar(t.deps, persona(1, MARTES_10))).toMatchObject({ ok: false, motivo: "ocupada" });
    expect(t.google.llamadas.ocupado).toBe(2);
    // Y lo que se acaba de leer al reservar vale para quien mira las horas.
    expect((await libres()).has(MARTES_10)).toBe(false);
    expect(t.google.llamadas.ocupado).toBe(2);
  });

  it("al cancelar, la hora sale libre enseguida aunque lo de Google se leyera hace un segundo", async () => {
    const solo = await preparar({ personas: 1 });
    t = solo;
    const r = await solo.hacer(1, MARTES_10);
    // Lo leído después de reservar ya trae la llamada como ocupada.
    await solo.pasan(1);
    expect((await libres()).has(MARTES_10)).toBe(false);
    const c = await solo.deps.base.leer({ id: r.reserva.id });
    expect(await cancelar(solo.deps, c!, "persona")).toEqual({ ok: true });
    expect((await libres()).has(MARTES_10)).toBe(true);
    expect(await reservar(solo.deps, persona(2, MARTES_10))).toMatchObject({ ok: true });
  });

  it("cambiar de hora a una que se pisa con la suya de antes se puede, con lo guardado y sin preguntar otra vez", async () => {
    const solo = await preparar({ personas: 1 });
    t = solo;
    const r = await solo.hacer(1, MARTES_10);
    await solo.pasan(1);
    await libres();
    const antes = solo.google.llamadas.ocupado;
    const media = new Date(Date.parse(MARTES_10) + 30 * 60_000).toISOString();
    const c = await solo.deps.base.leer({ id: r.reserva.id });
    expect(await reservar(solo.deps, { ...persona(1, media), clave_envio: "cambio-1" }, c)).toMatchObject({ ok: true });
    expect(solo.google.llamadas.ocupado).toBe(antes);
  });
});

describe("Lo que se espera a Google", () => {
  beforeEach(async () => {
    t = await preparar({ personas: 1 });
  });

  it("si tarda y se sabe lo de hace un rato, la página enseña las horas con eso; lo nuevo vale para la siguiente visita", async () => {
    await libres();
    t.google.apuntarCita("persona1@ejemplo.com", Date.parse(MARTES_10), 45);
    await t.pasan(1);
    tarda(2_500);
    const desde = Date.now();
    expect((await libres()).has(MARTES_10)).toBe(true);
    expect(Date.now() - desde).toBeLessThan(2_400);
    expect(t.deps.registro.some((l) => /hace un rato/.test(l))).toBe(true);
    await espera(1_500);
    expect((await libres()).has(MARTES_10)).toBe(false);
  });

  it("si tarda y no se sabe nada de antes, se le espera", async () => {
    t.google.apuntarCita("persona1@ejemplo.com", Date.parse(MIERCOLES_10), 45);
    tarda(1_900);
    const h = await libres();
    expect(h.has(MIERCOLES_10)).toBe(false);
    expect(h.has(LUNES_16)).toBe(true);
  });

  it("al reservar y al cancelar, a Google se le pone un tope de espera, y al cancelar es de tres segundos", async () => {
    const topes: number[] = [];
    (t.google as { conPlazo?: (ms: number) => unknown }).conPlazo = (ms: number) => (topes.push(ms), t.google);
    const r = await t.hacer(1, MARTES_10);
    expect(Math.max(...topes)).toBeLessThanOrEqual(6_000);
    topes.length = 0;
    await cancelar(t.deps, (await t.deps.base.leer({ id: r.reserva.id }))!, "persona");
    expect(topes).toEqual([PLAZO.borrar]);
    expect(PLAZO.borrar).toBe(3_000);
  });
});
