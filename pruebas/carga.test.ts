// Muchas reservas a la vez. PGlite ejecuta las consultas de una en una, así que estas pruebas comprueban la lógica que
// reparte la carga (reintentar con la siguiente persona, la clave de envío, los sitios que quedan). La garantía de la
// base en Postgres, con transacciones en paralelo, la dan el índice único (closer_id, inicio) y el candado del
// disparador agenda_sin_solape, que se prueban al final con inserciones directas (docs/11-escala-y-concurrencia.md).
import { describe, expect, it } from "vitest";
import { horasLibres, reservar } from "../supabase/functions/_compartido/reservar.ts";
import { baseDePrueba, depsDePrueba, GoogleDeMentira, persona, sembrar } from "./ayuda.ts";

const AHORA = new Date("2026-12-07T07:00:00Z");
const MARTES_10 = "2026-12-08T09:00:00.000Z";

async function preparar(personas: number) {
  const { pg, rpc } = await baseDePrueba();
  const s = await sembrar(rpc, { personas, evento: { una_por_persona: false } });
  const google = new GoogleDeMentira(Array.from({ length: personas }, (_, i) => `persona${i + 1}@ejemplo.com`));
  const deps = depsDePrueba(rpc, google, AHORA);
  const solapes = async () =>
    (
      await pg.query<{ n: number }>(
        `select count(*)::int as n from agenda_reservas a join agenda_reservas b
           on a.closer_id = b.closer_id and a.id < b.id and a.estado = 'reservada' and b.estado = 'reservada'
          and a.inicio < b.fin and b.inicio < a.fin`,
      )
    ).rows[0]!.n;
  const vivas = async () => (await pg.query<{ n: number }>("select count(*)::int as n from agenda_reservas where estado = 'reservada'")).rows[0]!.n;
  return { pg, rpc, google, deps, solapes, vivas, ...s };
}

describe("muchas reservas a la vez", () => {
  it("50 personas piden la misma hora con 3 en el equipo: entran 3, una por persona del equipo, y las otras 47 ven «ocupada»", async () => {
    const c = await preparar(3);
    const r = await Promise.all(Array.from({ length: 50 }, (_, i) => reservar(c.deps, persona(i + 1, MARTES_10))));
    const buenas = r.filter((x) => x.ok);
    expect(buenas).toHaveLength(3);
    expect(r.filter((x) => !x.ok && x.motivo === "ocupada")).toHaveLength(47);
    expect(new Set(buenas.map((x) => x.ok && x.reserva.closer_id)).size).toBe(3);
    expect(c.google.eventos.size).toBe(3);
    expect(await c.solapes()).toBe(0);
    expect(await c.vivas()).toBe(3);
  });

  it("200 personas reparten sus reservas por toda la semana: ninguna persona del equipo acaba con dos llamadas que se pisan", async () => {
    const c = await preparar(2);
    const h = await horasLibres(c.deps, "llamada");
    if (!h.ok) throw new Error("sin horas");
    const huecos = h.dias.flatMap((d) => d.huecos);
    const r = await Promise.all(Array.from({ length: 200 }, (_, i) => reservar(c.deps, persona(i + 1, huecos[i % huecos.length]!))));
    const buenas = r.filter((x) => x.ok);
    // Ningún error: lo que no entra es «ocupada», nunca un fallo.
    expect(r.every((x) => x.ok || x.motivo === "ocupada")).toBe(true);
    expect(buenas.length).toBeGreaterThan(40);
    expect(await c.solapes()).toBe(0);
    expect(await c.vivas()).toBe(buenas.length);
    // Cada reserva confirmada tiene su evento en el calendario de su persona.
    expect(c.google.eventos.size).toBe(buenas.length);
    // Después, la página ya no ofrece ninguna hora llena.
    const despues = await horasLibres(c.deps, "llamada", { sinCache: true });
    if (!despues.ok) throw new Error("sin horas");
    const libres = new Set(despues.dias.flatMap((d) => d.huecos));
    const llenas = huecos.filter((x) => !libres.has(x));
    const r2 = await Promise.all(llenas.slice(0, 20).map((x, i) => reservar(c.deps, persona(1000 + i, x))));
    expect(r2.every((x) => !x.ok && x.motivo === "ocupada")).toBe(true);
  });

  it("el mismo envío 20 veces a la vez (doble clic, la red que reintenta) da una sola reserva y un solo evento", async () => {
    const c = await preparar(2);
    const r = await Promise.all(Array.from({ length: 20 }, () => reservar(c.deps, persona(1, MARTES_10))));
    expect(r.every((x) => x.ok)).toBe(true);
    expect(new Set(r.map((x) => x.ok && x.reserva.id)).size).toBe(1);
    expect(await c.vivas()).toBe(1);
    expect(c.google.eventos.size).toBe(1);
  });

  it("la base rechaza por sí sola dos llamadas que se pisan de la misma persona, aunque lleguen por otro camino", async () => {
    const c = await preparar(1);
    const fila = (inicio: string, n: number) => ({
      evento_id: c.evento.id,
      closer_id: c.personas[0],
      inicio,
      fin: new Date(Date.parse(inicio) + 45 * 60_000).toISOString(),
      nombre: `Cliente ${n}`,
      email: `cliente${n}@correo.com`,
      gestion_token: `token-de-prueba-numero-${n}-xxxxxxxx`,
      asignacion: "asignada",
    });
    expect(await c.rpc("agenda_reserva_insertar", fila(MARTES_10, 1))).toMatchObject({ ok: true });
    // Misma hora exacta: el índice único.
    expect(await c.rpc("agenda_reserva_insertar", fila(MARTES_10, 2))).toMatchObject({ ok: false, repetida: true });
    // Media hora después, se pisa 15 minutos: el disparador.
    expect(await c.rpc("agenda_reserva_insertar", fila("2026-12-08T09:30:00.000Z", 3))).toMatchObject({ ok: false, repetida: true });
    // Justo al acabar: cabe.
    expect(await c.rpc("agenda_reserva_insertar", fila("2026-12-08T09:45:00.000Z", 4))).toMatchObject({ ok: true });
    // Con margen después de 15 minutos en la primera, la de las 09:45 ya no habría cabido.
    await c.pg.query("update agenda_reservas set estado = 'cancelada' where nombre = 'Cliente 4'");
    await c.pg.query("update agenda_reservas set margen_despues = 15 where nombre = 'Cliente 1'");
    expect(await c.rpc("agenda_reserva_insertar", fila("2026-12-08T09:45:00.000Z", 5))).toMatchObject({ ok: false, repetida: true });
  });

  it("cada cambio deja un solo latido en el pulso, sin datos personales", async () => {
    const c = await preparar(2);
    await c.pg.query("delete from agenda_pulso");
    await reservar(c.deps, persona(1, MARTES_10));
    const filas = (await c.pg.query<Record<string, unknown>>("select * from agenda_pulso")).rows;
    expect(filas.length).toBeGreaterThan(0);
    expect(Object.keys(filas[0]!).sort()).toEqual(["cuando", "id", "tabla", "tx"]);
    expect(JSON.stringify(filas)).not.toContain("cliente1");
  });
});
