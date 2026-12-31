// Lo que pasa cuando Google falla o el servidor se corta a mitad: ningún evento se queda suelto ocupando un hueco, ninguna
// reserva se queda sin terminar y nadie recibe dos veces el mismo aviso. También, el mismo envío que llega dos veces.
import { beforeEach, describe, expect, it } from "vitest";
import { carteroConsola } from "../supabase/functions/_compartido/correos.ts";
import { cancelar, reservar, terminarPendientes } from "../supabase/functions/_compartido/reservar.ts";
import { servidorCorreos, servidorPanel } from "../supabase/functions/_compartido/servidor.ts";
import { AHORA, baseDePrueba, depsDePrueba, GoogleDeMentira, persona, sembrar } from "./ayuda.ts";

const MARTES_10 = "2026-12-08T09:00:00.000Z";
const MIERCOLES_10 = "2026-12-09T09:00:00.000Z";
const JUEVES_10 = "2026-12-10T09:00:00.000Z";
const BASE = "https://prueba.supabase.co/functions/v1";

type Fila = { id: string; estado: string; asignacion: string; closer_id: string | null; inicio: Date; google_evento_id: string | null; google_calendario: string | null; meet_url: string | null };

let ctx: Awaited<ReturnType<typeof preparar>>;
async function preparar() {
  const { pg, rpc } = await baseDePrueba();
  const s = await sembrar(rpc);
  await rpc("agenda_equipo_guardar", { email: "admin@ejemplo.com", rol: "admin" });
  const google = new GoogleDeMentira(["persona1@ejemplo.com", "persona2@ejemplo.com"]);
  // El reloj del servidor, que la prueba adelanta cuando hace falta.
  const reloj = { ahora: AHORA };
  const deps = depsDePrueba(rpc, google, AHORA, { ahora: () => reloj.ahora });
  const panel = servidorPanel(deps, { quienEs: async (req) => req.headers.get("x-correo"), forma: null });
  const cola = servidorCorreos(deps, { clave: "clave-larga-de-prueba", cartero: carteroConsola(() => {}) });

  const enPanel = async (accion: string, datos: Record<string, unknown>) => {
    const r = await panel(
      new Request(`${BASE}/agenda-panel`, { method: "POST", headers: { "Content-Type": "application/json", "x-correo": "admin@ejemplo.com" }, body: JSON.stringify({ accion, ...datos }) }),
    );
    return (await r.json()) as { ok: boolean; error?: string | null };
  };
  const fila = async (id: string) => (await pg.query<Fila>("select * from agenda_reservas where id = $1", [id])).rows[0]!;
  const correos = async (plantilla?: string) =>
    (await pg.query<{ plantilla: string; para: string; clave: string; reserva_id: string; datos: { closer_id?: string; inicio_programado?: string } }>("select * from agenda_correos order by creado_en")).rows.filter(
      (c) => !plantilla || c.plantilla === plantilla,
    );
  const porBorrar = async () => (await pg.query<{ evento_google: string; intentos: number }>("select evento_google, intentos from agenda_eventos_por_borrar")).rows;
  /** Como si hubieran pasado esos minutos sin que nadie toque la reserva ni los eventos por borrar. */
  const pasan = async (minutos: number) => {
    await pg.exec(`
      set session_replication_role = replica;
      update agenda_reservas set actualizada_en = actualizada_en - interval '${minutos} minutes', cancelada_en = cancelada_en - interval '${minutos} minutes';
      update agenda_eventos_por_borrar set proximo = proximo - interval '${minutos} minutes';
      set session_replication_role = default;`);
  };
  /** Deja una reserva como si el servidor se hubiera cortado antes de guardar su evento y de programar sus correos. */
  const cortar = async (id: string) => {
    await pg.query("delete from agenda_correos where reserva_id = $1", [id]);
    await pg.query("update agenda_reservas set asignacion = 'asignando', google_evento_id = null, google_calendario = null, meet_url = null where id = $1", [id]);
  };
  const hacer = async (i: number, inicio: string, mas: { clave_envio?: string; token?: string } = {}) => {
    const antes = mas.token ? await deps.base.leer({ token: mas.token }) : null;
    const r = await reservar(deps, { ...persona(i, inicio), ...(mas.clave_envio ? { clave_envio: mas.clave_envio } : {}) }, antes);
    if (!r.ok) throw new Error(`no reservó: ${r.motivo}`);
    return r;
  };
  return { pg, rpc, google, deps, reloj, cola, enPanel, fila, correos, porBorrar, pasan, cortar, hacer, ...s };
}

beforeEach(async () => {
  ctx = await preparar();
});

describe("un evento que Google no deja borrar", () => {
  it("al cancelar, se apunta, la cola insiste cada diez minutos y al final lo borra", async () => {
    const a = await ctx.hacer(1, MARTES_10);
    ctx.google.fallar = "borrar";
    expect(await cancelar(ctx.deps, (await ctx.deps.base.leer({ token: a.token }))!, "persona")).toEqual({ ok: true });
    expect(ctx.google.eventos.size).toBe(1);
    expect((await ctx.fila(a.reserva.id)).google_evento_id).toBeNull();
    // Google sigue fallando: queda apuntado para más tarde y no se prueba otra vez hasta entonces.
    expect(await terminarPendientes(ctx.deps)).toMatchObject({ eventos_borrados: 0, eventos_por_borrar: 1 });
    expect(await terminarPendientes(ctx.deps)).toMatchObject({ eventos_borrados: 0, eventos_por_borrar: 0 });
    ctx.google.fallar = false;
    await ctx.pasan(11);
    expect(await terminarPendientes(ctx.deps)).toMatchObject({ eventos_borrados: 1, eventos_por_borrar: 0 });
    expect(ctx.google.eventos.size).toBe(0);
    expect(await ctx.porBorrar()).toEqual([]);
  });

  it("al cambiar de hora con otra persona, se borra el de antes y el nuevo se queda", async () => {
    const a = await ctx.hacer(1, MARTES_10);
    const suya = (await ctx.fila(a.reserva.id)).google_calendario!;
    ctx.google.ocupadoExtra.set(suya, [{ inicio: Date.parse(MIERCOLES_10), fin: Date.parse(MIERCOLES_10) + 45 * 60_000 }]);
    ctx.google.fallar = "borrar";
    const b = await ctx.hacer(1, MIERCOLES_10, { token: a.token, clave_envio: "cambio-1" });
    expect(ctx.google.eventos.size).toBe(2);
    expect(await ctx.porBorrar()).toHaveLength(1);
    ctx.google.fallar = false;
    expect(await terminarPendientes(ctx.deps)).toMatchObject({ eventos_borrados: 1 });
    expect([...ctx.google.eventos.keys()]).toEqual([(await ctx.fila(b.reserva.id)).google_evento_id]);
  });

  it("al reservar otra vez con el mismo correo, se borra el de la primera", async () => {
    const a = await ctx.hacer(1, MARTES_10);
    ctx.google.fallar = "borrar";
    const b = await ctx.hacer(1, MIERCOLES_10, { clave_envio: "otro-envio" });
    expect(await ctx.fila(a.reserva.id)).toMatchObject({ estado: "cancelada", google_evento_id: null });
    expect(ctx.google.eventos.size).toBe(2);
    ctx.google.fallar = false;
    await terminarPendientes(ctx.deps);
    expect([...ctx.google.eventos.keys()]).toEqual([(await ctx.fila(b.reserva.id)).google_evento_id]);
  });

  it("al pasar la llamada a otra persona en el panel, se borra del calendario de la primera", async () => {
    const a = await ctx.hacer(1, MARTES_10);
    const antes = await ctx.fila(a.reserva.id);
    const otra = ctx.personas.find((p) => p !== antes.closer_id)!;
    ctx.google.fallar = "borrar";
    expect((await ctx.enPanel("reserva_asignar", { id: a.reserva.id, closer_id: otra })).ok).toBe(true);
    const despues = await ctx.fila(a.reserva.id);
    expect(despues).toMatchObject({ closer_id: otra, asignacion: "asignada" });
    expect(despues.google_evento_id).not.toBe(antes.google_evento_id);
    expect(ctx.google.eventos.size).toBe(2);
    ctx.google.fallar = false;
    await terminarPendientes(ctx.deps);
    expect([...ctx.google.eventos.keys()]).toEqual([despues.google_evento_id]);
  });

  it("el servidor se corta justo después de cancelar: la cola recoge el evento de la reserva", async () => {
    const a = await ctx.hacer(1, MARTES_10);
    await ctx.rpc("agenda_reserva_actualizar", { id: a.reserva.id, campos: { estado: "cancelada", cancelada_por: "persona" } });
    // Antes de dos minutos puede que el propio servidor lo esté borrando: no se toca.
    await terminarPendientes(ctx.deps);
    expect(ctx.google.eventos.size).toBe(1);
    await ctx.pasan(3);
    expect(await terminarPendientes(ctx.deps)).toMatchObject({ eventos_borrados: 1 });
    expect(ctx.google.eventos.size).toBe(0);
    expect((await ctx.fila(a.reserva.id)).google_evento_id).toBeNull();
  });

  it("el evento que se movió con el cambio de hora es de la llamada nueva: nunca se borra", async () => {
    const a = await ctx.hacer(1, MARTES_10);
    const evento = (await ctx.fila(a.reserva.id)).google_evento_id;
    const calendario = (await ctx.fila(a.reserva.id)).google_calendario;
    // Solo puede la misma persona, así que su evento se mueve.
    const otro = ctx.google.calendarios.map((c) => c.id).find((c) => c !== calendario)!;
    ctx.google.ocupadoExtra.set(otro, [{ inicio: Date.parse(MIERCOLES_10), fin: Date.parse(MIERCOLES_10) + 45 * 60_000 }]);
    // Sin nada guardado de Google, para que vea esa cita en el momento.
    delete ctx.deps.cache;
    const b = await ctx.hacer(1, MIERCOLES_10, { token: a.token, clave_envio: "cambio-1" });
    expect((await ctx.fila(b.reserva.id)).google_evento_id).toBe(evento);
    // El servidor se cortó antes de quitárselo a la reserva de antes.
    await ctx.pg.query("update agenda_reservas set google_evento_id = $2, google_calendario = $3 where id = $1", [a.reserva.id, evento, calendario]);
    await ctx.pasan(3);
    expect(await terminarPendientes(ctx.deps)).toMatchObject({ eventos_borrados: 0, eventos_por_borrar: 0 });
    expect([...ctx.google.eventos.keys()]).toEqual([evento]);
    expect(await ctx.porBorrar()).toEqual([]);
  });

  it("si el evento se creó y lo que falla es guardarlo, no se queda en el calendario", async () => {
    const guardar = ctx.deps.base.actualizar.bind(ctx.deps.base);
    ctx.deps.base.actualizar = async (id, campos) => {
      if (campos.google_evento_id) throw new Error("la base no contesta (prueba)");
      return guardar(id, campos);
    };
    const a = await ctx.hacer(1, MARTES_10);
    expect(ctx.google.llamadas.crear).toBe(1);
    expect(ctx.google.eventos.size).toBe(0);
    expect(await ctx.fila(a.reserva.id)).toMatchObject({ estado: "reservada", asignacion: "sin_closer", google_evento_id: null });
  });
});

describe("una reserva que el servidor dejó a medias", () => {
  it("cortada antes de crear su evento: la cola lo crea y manda los correos, una sola vez", async () => {
    const a = await ctx.hacer(1, MARTES_10);
    const deverdad = (await ctx.correos()).map((c) => c.clave).sort();
    await ctx.cortar(a.reserva.id);
    ctx.google.eventos.clear();
    // Antes de cinco minutos puede que el servidor todavía esté con ella.
    expect(await terminarPendientes(ctx.deps)).toMatchObject({ reservas_retomadas: 0 });
    await ctx.pasan(6);
    expect(await terminarPendientes(ctx.deps)).toMatchObject({ reservas_retomadas: 1 });
    expect(await ctx.fila(a.reserva.id)).toMatchObject({ asignacion: "asignada" });
    expect(ctx.google.eventos.size).toBe(1);
    expect((await ctx.correos()).map((c) => c.clave).sort()).toEqual(deverdad);
    await ctx.pasan(6);
    expect(await terminarPendientes(ctx.deps)).toMatchObject({ reservas_retomadas: 0 });
    expect((await ctx.correos()).length).toBe(deverdad.length);
  });

  it("cortada después de crear su evento: se queda con ese y no crea otro", async () => {
    const a = await ctx.hacer(1, MARTES_10);
    const evento = (await ctx.fila(a.reserva.id)).google_evento_id;
    await ctx.cortar(a.reserva.id);
    await ctx.pasan(6);
    await terminarPendientes(ctx.deps);
    expect([...ctx.google.eventos.keys()]).toEqual([evento]);
    expect(await ctx.fila(a.reserva.id)).toMatchObject({ asignacion: "asignada", google_evento_id: evento });
  });

  it("con su evento y sin correos: la persona recibe la confirmación una vez", async () => {
    const a = await ctx.hacer(1, MARTES_10);
    await ctx.pg.query("delete from agenda_correos");
    await ctx.pasan(6);
    await terminarPendientes(ctx.deps);
    await ctx.pasan(6);
    await terminarPendientes(ctx.deps);
    expect(await ctx.correos("confirmacion")).toHaveLength(1);
    expect(await ctx.correos("aviso_closer")).toHaveLength(1);
    expect(ctx.google.llamadas.crear).toBe(1);
    expect((await ctx.fila(a.reserva.id)).asignacion).toBe("asignada");
  });

  it("si era una segunda reserva del mismo correo, también se cancela la primera", async () => {
    const a = await ctx.hacer(1, MARTES_10);
    await ctx.rpc("agenda_evento_guardar", { evento: { id: ctx.evento.id, una_por_persona: false } });
    const b = await ctx.hacer(1, MIERCOLES_10, { clave_envio: "otro-envio" });
    await ctx.rpc("agenda_evento_guardar", { evento: { id: ctx.evento.id, una_por_persona: true } });
    await ctx.cortar(b.reserva.id);
    await ctx.pasan(6);
    await terminarPendientes(ctx.deps);
    expect((await ctx.fila(a.reserva.id)).estado).toBe("cancelada");
    expect((await ctx.fila(b.reserva.id)).estado).toBe("reservada");
    expect(ctx.google.eventos.size).toBe(1);
  });

  it("un cambio de hora cortado manda el correo del cambio, no otra confirmación", async () => {
    const a = await ctx.hacer(1, MARTES_10);
    const b = await ctx.hacer(1, MIERCOLES_10, { token: a.token, clave_envio: "cambio-1" });
    await ctx.pg.query("delete from agenda_correos where reserva_id = $1", [b.reserva.id]);
    await ctx.pasan(6);
    await terminarPendientes(ctx.deps);
    const suyos = (await ctx.correos()).filter((c) => c.reserva_id === b.reserva.id).map((c) => c.plantilla);
    expect(suyos).toContain("cambio");
    expect(suyos).not.toContain("confirmacion");
  });

  it("con Google todavía caído, la reserva espera y se termina cuando vuelve", async () => {
    const a = await ctx.hacer(1, MARTES_10);
    await ctx.cortar(a.reserva.id);
    ctx.google.eventos.clear();
    ctx.google.fallar = "todo";
    await ctx.pasan(6);
    await terminarPendientes(ctx.deps);
    // Quien reservó recibe su confirmación aunque Google falle, y el panel la enseña para asignarla.
    expect(await ctx.fila(a.reserva.id)).toMatchObject({ estado: "reservada", asignacion: "sin_closer" });
    expect(await ctx.correos("confirmacion")).toHaveLength(1);
  });

  it("la cola que llama pg_cron también lo hace y lo dice en su respuesta", async () => {
    const a = await ctx.hacer(1, MARTES_10);
    await ctx.cortar(a.reserva.id);
    await ctx.pasan(6);
    const r = await ctx.cola(new Request(`${BASE}/agenda-correos`, { method: "POST", headers: { "x-agenda-clave": "clave-larga-de-prueba" } }));
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ok: true, pendientes: { eventos_borrados: 0, eventos_por_borrar: 0, reservas_retomadas: 1 } });
  });
});

describe("los avisos de los cambios hechos en el panel", () => {
  const minutos = (n: number) => {
    ctx.reloj.ahora = new Date(AHORA.getTime() + n * 60_000);
  };

  it("volver a una hora que ya tuvo avisa otra vez a la persona y a quien la atiende", async () => {
    const a = await ctx.hacer(1, MARTES_10);
    expect((await ctx.enPanel("reserva_cambiar_hora", { id: a.reserva.id, inicio: MIERCOLES_10 })).ok).toBe(true);
    minutos(5);
    expect((await ctx.enPanel("reserva_cambiar_hora", { id: a.reserva.id, inicio: MARTES_10 })).ok).toBe(true);
    minutos(10);
    expect((await ctx.enPanel("reserva_cambiar_hora", { id: a.reserva.id, inicio: MIERCOLES_10 })).ok).toBe(true);
    expect(await ctx.correos("cambio")).toHaveLength(3);
    expect(ctx.google.eventos.size).toBe(1);
    expect([...ctx.google.eventos.values()][0]!.inicio.toISOString()).toBe(MIERCOLES_10);
  });

  it("poner la misma hora no avisa a nadie", async () => {
    const a = await ctx.hacer(1, MARTES_10);
    const antes = (await ctx.correos()).length;
    expect((await ctx.enPanel("reserva_cambiar_hora", { id: a.reserva.id, inicio: MARTES_10 })).ok).toBe(true);
    expect((await ctx.correos()).length).toBe(antes);
    expect((await ctx.fila(a.reserva.id)).asignacion).toBe("asignada");
  });

  it("pasarla a otra persona y devolvérsela a la primera avisa las dos veces; un doble clic, una", async () => {
    const a = await ctx.hacer(1, MARTES_10);
    const primera = (await ctx.fila(a.reserva.id)).closer_id!;
    const otra = ctx.personas.find((p) => p !== primera)!;
    const avisos = async (quien: string) => (await ctx.correos("aviso_closer")).filter((c) => c.datos.closer_id === quien).length;
    await ctx.enPanel("reserva_asignar", { id: a.reserva.id, closer_id: otra });
    await ctx.enPanel("reserva_asignar", { id: a.reserva.id, closer_id: otra });
    expect(await avisos(otra)).toBe(1);
    minutos(5);
    await ctx.enPanel("reserva_asignar", { id: a.reserva.id, closer_id: primera });
    expect(await avisos(primera)).toBe(1);
    minutos(10);
    await ctx.enPanel("reserva_asignar", { id: a.reserva.id, closer_id: otra });
    expect(await avisos(otra)).toBe(2);
    expect(ctx.google.eventos.size).toBe(1);
  });

  it("si Google falla al cambiar la hora, los avisos salen igual, uno a cada lado, y la cola mueve el evento después", async () => {
    const a = await ctx.hacer(1, MARTES_10);
    ctx.google.fallar = "todo";
    expect((await ctx.enPanel("reserva_cambiar_hora", { id: a.reserva.id, inicio: JUEVES_10 })).ok).toBe(false);
    expect(await ctx.correos("cambio")).toHaveLength(1);
    expect([...ctx.google.eventos.values()][0]!.inicio.toISOString()).toBe(MARTES_10);
    ctx.google.fallar = false;
    await ctx.pasan(6);
    expect(await terminarPendientes(ctx.deps)).toMatchObject({ reservas_retomadas: 1 });
    expect([...ctx.google.eventos.values()].map((e) => e.inicio.toISOString())).toEqual([JUEVES_10]);
    expect((await ctx.fila(a.reserva.id)).asignacion).toBe("asignada");
    const deEsaHora = (await ctx.correos()).filter((c) => new Date(c.datos.inicio_programado ?? 0).toISOString() === JUEVES_10);
    expect(deEsaHora.map((c) => c.plantilla).filter((p) => !p.startsWith("recordatorio")).sort()).toEqual(["cambio", "cambio_closer"]);
  });
});

describe("el mismo envío que llega dos veces", () => {
  it("con la llamada viva, la confirma otra vez sin crear nada", async () => {
    const a = await ctx.hacer(1, MARTES_10);
    const b = await ctx.hacer(1, MARTES_10);
    expect(b.reserva.id).toBe(a.reserva.id);
    expect(ctx.google.llamadas.crear).toBe(1);
  });

  it("si ya la cambió de hora, confirma la que vale ahora", async () => {
    const a = await ctx.hacer(1, MARTES_10);
    const b = await ctx.hacer(1, MIERCOLES_10, { token: a.token, clave_envio: "cambio-1" });
    const otra = await ctx.hacer(1, MARTES_10);
    expect(otra.reserva.id).toBe(b.reserva.id);
    expect(otra.reserva.inicio).toBe(b.reserva.inicio);
  });

  it("si reservó otra por su cuenta, dice que la que vale es esa", async () => {
    await ctx.hacer(1, MARTES_10);
    await ctx.hacer(1, MIERCOLES_10, { clave_envio: "otro-envio" });
    expect(await reservar(ctx.deps, persona(1, MARTES_10))).toMatchObject({ ok: false, motivo: "otra_reserva" });
  });

  it("si la canceló, no confirma una llamada que ya no existe", async () => {
    const a = await ctx.hacer(1, MARTES_10);
    await cancelar(ctx.deps, (await ctx.deps.base.leer({ token: a.token }))!, "persona");
    expect(await reservar(ctx.deps, persona(1, MARTES_10))).toMatchObject({ ok: false, motivo: "ocupada" });
  });
});

describe("«Vino» y «No vino» desde un panel abierto hace rato", () => {
  beforeEach(async () => {
    ctx = await preparar();
  });
  const noVinoEnCola = async () => (await ctx.pg.query<{ n: number }>("select count(*)::int as n from public.agenda_correos where plantilla = 'no_vino'")).rows[0]!.n;
  const reservarMartes = async () => {
    const r = await reservar(ctx.deps, persona(7, MARTES_10));
    if (!r.ok) throw new Error(r.motivo);
    return (await ctx.pg.query<{ id: string }>("select id from public.agenda_reservas")).rows[0]!.id;
  };

  it("no se apunta antes de la hora ni en una llamada cancelada, y no se manda el correo", async () => {
    const id = await reservarMartes();
    expect(await ctx.enPanel("reserva_resultado", { id, resultado: "no_vino" })).toMatchObject({ ok: false });
    await ctx.enPanel("reserva_cancelar", { id, motivo: "" });
    ctx.reloj.ahora = new Date("2026-12-08T11:00:00.000Z");
    expect(await ctx.enPanel("reserva_resultado", { id, resultado: "no_vino" })).toMatchObject({ ok: false });
    expect(await noVinoEnCola()).toBe(0);
  });

  it("pasada la hora de una llamada en pie, sí se apunta y el correo entra en la cola", async () => {
    const id = await reservarMartes();
    ctx.reloj.ahora = new Date("2026-12-08T11:00:00.000Z");
    expect(await ctx.enPanel("reserva_resultado", { id, resultado: "no_vino" })).toMatchObject({ ok: true });
    expect(await noVinoEnCola()).toBe(1);
  });
});
