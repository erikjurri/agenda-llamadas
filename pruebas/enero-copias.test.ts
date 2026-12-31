// Supabase enciende muchas copias del servidor cuando llega gente de golpe, y cada una dura un par de minutos y empieza sin memoria. Lo que una
// lee de Google vale para todas: se pregunta poco, una hora que se libera sale enseguida y, si Google falla, se sabe qué estaba ocupado.
import { beforeEach, describe, expect, it } from "vitest";
import { CacheAgenda, VIDA_CACHE } from "../supabase/functions/_compartido/cache.ts";
import { SEGUNDOS_VUELTA } from "../supabase/functions/_compartido/cola.ts";
import { cancelar, type Deps, horasLibres, PLAZO, reservar } from "../supabase/functions/_compartido/reservar.ts";
import { persona } from "./ayuda.ts";
import { JUEVES_10, MARTES_10, MIERCOLES_10, preparar } from "./enero.ts";

type Todo = Awaited<ReturnType<typeof preparar>>;
let t: Todo;
const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Otra copia del servidor: la misma base y el mismo Google, y nada en la memoria. */
const copia = (): Deps => ({ ...t.deps, cache: new CacheAgenda(() => t.reloj().getTime()) });
const libres = async (deps: Deps) => {
  const h = await horasLibres(deps, "llamada");
  if (!h.ok) throw new Error(h.motivo);
  // Lo que se lee de Google se deja en la base después de contestar.
  await espera(60);
  return new Set(h.dias.flatMap((d) => d.huecos));
};
const leidos = async () => (await t.pg.query<{ que: string; clave: string; en: Date }>("select que, clave, en from agenda_google_leido order by que")).rows;

describe("lo que lee una copia del servidor vale para todas", () => {
  beforeEach(async () => {
    t = await preparar({ personas: 1 });
  });

  it("treinta copias recién encendidas enseñan las horas con una sola pregunta a Google, y una cita suya sale ocupada en todas", async () => {
    t.google.apuntarCita("persona1@ejemplo.com", Date.parse(MARTES_10), 45);
    expect((await libres(copia())).has(MARTES_10)).toBe(false);
    const vistas = await Promise.all(Array.from({ length: 30 }, () => libres(copia())));
    expect(vistas.every((v) => !v.has(MARTES_10) && v.has(MIERCOLES_10))).toBe(true);
    expect(t.google.llamadas).toMatchObject({ ocupado: 1, lista: 1 });
    // Y reservar en otra copia, igual.
    expect(await reservar(copia(), persona(1, MARTES_10))).toMatchObject({ ok: false, motivo: "ocupada" });
    expect(await reservar(copia(), persona(1, MIERCOLES_10))).toMatchObject({ ok: true });
    expect(t.google.llamadas.ocupado).toBe(1);
  });

  it("cuando caduca, pregunta una entre todas y las demás enseñan lo que ya sabían", async () => {
    await libres(copia());
    await t.pasan(1);
    await Promise.all(Array.from({ length: 30 }, () => libres(copia())));
    expect(t.google.llamadas.ocupado).toBe(2);
    // Lo que ha leído esa vale ya para la siguiente.
    await libres(copia());
    expect(t.google.llamadas.ocupado).toBe(2);
  });

  it("si la que tenía que preguntar se apaga a mitad, a los tres segundos pregunta otra", async () => {
    await libres(copia());
    await t.pasan(1);
    const seApaga = copia();
    seApaga.google = { ...t.google, ocupado: () => new Promise(() => {}), lista: () => t.google.lista() } as unknown as Deps["google"];
    void horasLibres(seApaga, "llamada").catch(() => undefined);
    await espera(80);
    await libres(copia());
    expect(t.google.llamadas.ocupado).toBe(1);
    await t.pasan(0.1);
    await libres(copia());
    expect(t.google.llamadas.ocupado).toBe(2);
  });

  it("la hora que se libera en una copia sale en la primera visita de cualquier otra", async () => {
    const r = await t.hacer(1, MARTES_10);
    await t.pasan(1);
    // Lo leído ahora trae la llamada como ocupada.
    expect((await libres(copia())).has(MARTES_10)).toBe(false);
    const c = await t.deps.base.leer({ id: r.reserva.id });
    expect(await cancelar(copia(), c!, "persona")).toEqual({ ok: true });
    expect((await libres(copia())).has(MARTES_10)).toBe(true);
    expect(await reservar(copia(), persona(2, MARTES_10))).toMatchObject({ ok: true });
  });

  it("con Google caído, una copia recién encendida no ofrece ni reserva encima de una cita que ya se sabía, aunque sea de hace horas", async () => {
    t.google.apuntarCita("persona1@ejemplo.com", Date.parse(MIERCOLES_10), 45);
    await libres(copia());
    t.google.fallar = "todo";
    await t.pasan(5 * 60);
    const h = await libres(copia());
    expect(h.has(MIERCOLES_10)).toBe(false);
    expect(h.has(JUEVES_10)).toBe(true);
    expect(await reservar(copia(), persona(1, MIERCOLES_10))).toMatchObject({ ok: false, motivo: "ocupada" });
    // La que sí se puede queda guardada y espera a que Google vuelva.
    expect(await reservar(copia(), persona(1, JUEVES_10))).toMatchObject({ ok: true, closer: null, reserva: { asignacion: "sin_closer" } });
  });

  it("con Google caído más de un día ya no se sabe nada, y se reparte por el horario", async () => {
    t.google.apuntarCita("persona1@ejemplo.com", Date.parse(JUEVES_10), 45);
    await libres(copia());
    t.google.fallar = "todo";
    await t.pasan(25 * 60);
    expect((await libres(copia())).has(JUEVES_10)).toBe(true);
  });

  it("una lectura que llega tarde no pisa otra más nueva, y ninguna queda con hora de mañana", async () => {
    const lee = (en: Date, datos: unknown) => t.deps.base.guardarLeido({ que: "lista", clave: "lista", en: en.toISOString(), datos });
    const ahora = t.reloj().getTime();
    await lee(new Date(ahora - 1_000), ["nueva"]);
    await lee(new Date(ahora - 5_000), ["vieja"]);
    const datos = async () => (await t.pg.query<{ datos: string[]; en: Date }>("select datos, en from agenda_google_leido where que = 'lista'")).rows[0]!;
    expect((await datos()).datos).toEqual(["nueva"]);
    await lee(new Date(ahora + 24 * 3_600_000), ["adelantada"]);
    expect((await datos()).datos).toEqual(["adelantada"]);
    expect((await datos()).en.getTime()).toBeLessThanOrEqual(t.reloj().getTime() + 1_000);
  });

  it("si la base no deja guardarlo, la página enseña las horas igual y queda apuntado en el registro", async () => {
    t.deps.base.guardarLeido = async () => Promise.reject(new Error("sin sitio"));
    expect((await libres(copia())).has(MARTES_10)).toBe(true);
    expect(t.deps.registro.some((l) => /no se pudo dejar en la base/.test(l))).toBe(true);
  });

  it("nada de esto llega a la página: ni los correos de los calendarios ni las citas", async () => {
    t.google.apuntarCita("persona1@ejemplo.com", Date.parse(MARTES_10), 45);
    await libres(copia());
    const h = await horasLibres(copia(), "llamada");
    expect(JSON.stringify(h)).not.toMatch(/ejemplo\.com|leido|Dentista|tramos/);
  });
});

describe("la cola lee lo ocupado aunque no entre nadie", () => {
  beforeEach(async () => {
    t = await preparar({ personas: 1 });
  });

  it("en su vuelta, una vez cada diez minutos; con visitas ya lo leen ellas", async () => {
    await t.vuelta();
    await espera(60);
    expect((await leidos()).map((l) => l.que)).toEqual(expect.arrayContaining(["lista"]));
    const n = t.google.llamadas.ocupado;
    expect(n).toBe(1);
    await t.pasan(3);
    await t.vuelta();
    expect(t.google.llamadas.ocupado).toBe(n);
    await t.pasan(31);
    await t.vuelta();
    await espera(60);
    expect(t.google.llamadas.ocupado).toBe(n + 1);
    // Una visita hace un momento: no hace falta.
    await t.pasan(9);
    await libres(copia());
    const con = t.google.llamadas.ocupado;
    await t.pasan(25);
    await libres(copia());
    await t.vuelta();
    expect(t.google.llamadas.ocupado).toBe(con + 1);
  });

  it("con Google caído no le espera, y al volver lo lee", async () => {
    t.google.fallar = "todo";
    await t.vuelta();
    expect(await leidos()).toEqual([]);
    t.google.fallar = false;
    await t.pasan(31);
    await t.vuelta();
    await espera(60);
    expect((await leidos()).length).toBe(2);
  });

  it("con un evento apagado, o si las horas salen de los huecos del calendario, no se lee", async () => {
    expect(await t.deps.base.porLeer()).toEqual(["llamada"]);
    await t.pg.query("update agenda_ajustes set huecos_por = 'calendario'");
    expect(await t.deps.base.porLeer()).toEqual([]);
    await t.pg.query("update agenda_ajustes set huecos_por = 'horario'");
    await t.pg.query("update agenda_eventos set activo = false");
    expect(await t.deps.base.porLeer()).toEqual([]);
  });

  it("una vuelta cabe en lo que le queda de vida a la copia que la recibe más tarde", () => {
    // Plan gratis de Supabase: 150 segundos por copia, y deja de recibir peticiones a la mitad.
    expect(SEGUNDOS_VUELTA * 1000 + PLAZO.cola).toBeLessThan(75_000);
  });
});

describe("la memoria de cada copia", () => {
  const nuevo = (reloj = { ahora: 1_000_000 }) => ({ reloj, cache: new CacheAgenda(() => reloj.ahora) });
  const vale = <T,>(valor: T) => async () => valor;
  const falla = async (): Promise<never> => Promise.reject(new Error("Google no contesta"));

  it("lo de otra copia no tapa lo que esta ha leído después", async () => {
    const { reloj, cache } = nuevo();
    await cache.leer("k", { vida: 1_000, caido: 10_000 }, vale("mío"));
    cache.sembrar("k", "de otra", reloj.ahora - 500);
    expect((await cache.leer("k", { vida: 1_000, caido: 10_000 }, falla)).valor).toBe("mío");
    cache.sembrar("k", "más nuevo", reloj.ahora + 1);
    expect((await cache.leer("k", { vida: 1_000, caido: 10_000 }, falla)).valor).toBe("más nuevo");
    cache.sembrar("k", "sin hora", NaN);
    expect((await cache.leer("k", { vida: 1_000, caido: 10_000 }, falla)).valor).toBe("más nuevo");
  });

  it("caducado, pregunta si le toca o si no se puede saber a quién le toca; si no, vale lo que tiene", async () => {
    const { reloj, cache } = nuevo();
    let n = 0;
    const buscar = async () => ++n;
    const como = (meToca: () => Promise<boolean>) => ({ vida: 1_000, siPreguntaOtro: 60_000, caido: 60_000, meToca });
    expect((await cache.leer("k", como(vale(true)), buscar)).valor).toBe(1);
    reloj.ahora += 2_000;
    expect((await cache.leer("k", como(vale(false)), buscar)).valor).toBe(1);
    expect((await cache.leer("k", como(vale(true)), buscar)).valor).toBe(2);
    reloj.ahora += 2_000;
    expect((await cache.leer("k", como(falla), buscar)).valor).toBe(3);
    reloj.ahora += 61_000;
    // Demasiado viejo para fiarse: pregunta aunque le toque a otra.
    expect((await cache.leer("k", como(vale(false)), buscar)).valor).toBe(4);
  });

  it("si Google falla, vale lo de otra versión de la base solo si están los mismos calendarios", async () => {
    const { cache } = nuevo();
    const como = { vida: 1_000, prefijo: "ocupado|e:", caido: 10_000, sirve: (m: Map<string, number>) => m.has("a") };
    await cache.leer("ocupado|e:1|a", como, vale(new Map([["a", 1]])));
    expect(await cache.leer("ocupado|e:2|a", como, falla)).toMatchObject({ valor: new Map([["a", 1]]), de_antes: "Google no contesta" });
    await expect(cache.leer("ocupado|e:2|a,b", { ...como, sirve: (m: Map<string, number>) => m.has("b") }, falla)).rejects.toThrow("Google no contesta");
    await expect(cache.leer("ocupado|otro:2|a", { ...como, prefijo: "ocupado|otro:" }, falla)).rejects.toThrow("Google no contesta");
  });

  it("los tiempos: lo de la página dura más que lo de reservar, y lo de Google caído, un día", () => {
    expect(VIDA_CACHE.ocupadoAlReservar).toBeLessThan(VIDA_CACHE.ocupado);
    expect(VIDA_CACHE.ocupado).toBeLessThan(VIDA_CACHE.ocupadoViejo);
    expect(VIDA_CACHE.caido).toBe(24 * 60 * 60_000);
  });
});
