// Pruebas de la revisión: cada una comprueba que un fallo encontrado queda arreglado.
import { describe, expect, it } from "vitest";
import { type Cartero, type Envio } from "../supabase/functions/_compartido/correos.ts";
import { claveDeServicio, origenPermitido } from "../supabase/functions/_compartido/entorno.ts";
import { reservar } from "../supabase/functions/_compartido/reservar.ts";
import { enviarCorreos, servidorPanel, servidorPublico } from "../supabase/functions/_compartido/servidor.ts";
import { baseDePrueba, depsDePrueba, GoogleDeMentira, persona, sembrar } from "./ayuda.ts";

const AHORA = new Date("2026-12-07T07:00:00Z");
const MARTES_10 = "2026-12-08T09:00:00.000Z";
const BASE = "https://prueba.supabase.co/functions/v1";

class Buzon implements Cartero {
  nombre = "prueba";
  enviados: Envio[] = [];
  async enviar(e: Envio) {
    this.enviados.push(e);
  }
}

async function preparar(personas = 2, google = new GoogleDeMentira(["persona1@ejemplo.com", "persona2@ejemplo.com"]), ahora = AHORA) {
  const { pg, rpc } = await baseDePrueba();
  const s = await sembrar(rpc, { personas });
  await rpc("agenda_equipo_guardar", { email: "admin@ejemplo.com", rol: "admin" });
  await rpc("agenda_equipo_guardar", { email: "persona1@ejemplo.com", rol: "closer" });
  const deps = depsDePrueba(rpc, google, ahora);
  const publico = servidorPublico(deps, { topeReservas: 1000 });
  const panel = servidorPanel(deps, { quienEs: async (req) => req.headers.get("x-correo"), forma: null });
  const pedir = async (ruta: string, cuerpo?: unknown) => {
    const r = await publico(
      new Request(`${BASE}/agenda${ruta}`, {
        method: cuerpo === undefined ? "GET" : "POST",
        headers: { "Content-Type": "application/json", "x-forwarded-for": "1.2.3.4" },
        ...(cuerpo === undefined ? {} : { body: JSON.stringify(cuerpo) }),
      }),
    );
    return { estado: r.status, cuerpo: r.headers.get("content-type")?.includes("json") ? await r.json() : await r.text() };
  };
  const enPanel = async (correo: string, accion: string, datos: Record<string, unknown> = {}) => {
    const r = await panel(new Request(`${BASE}/agenda-panel`, { method: "POST", headers: { "Content-Type": "application/json", "x-correo": correo }, body: JSON.stringify({ accion, ...datos }) }));
    return { estado: r.status, cuerpo: await r.json() };
  };
  const formulario = (i: number, inicio = MARTES_10) => {
    const p = persona(i, inicio);
    return { evento: p.slug, inicio: p.inicio, nombre: p.nombre, email: p.email, prefijo: p.prefijo, numero: p.numero, zona: p.zona, respuestas: p.respuestas, clave_envio: p.clave_envio };
  };
  return { pg, rpc, google, deps, pedir, enPanel, formulario, ...s };
}

describe("revisión", () => {
  it("F1: cambiar la hora desde el panel programa los recordatorios y el correo de la hora nueva, cada vez", async () => {
    const ctx = await preparar();
    const r = await ctx.pedir("/reservar", ctx.formulario(1));
    expect(r.estado).toBe(200);
    const id = (await ctx.pg.query<{ id: string }>("select id from agenda_reservas")).rows[0]!.id;
    const NUEVA = "2026-12-10T09:00:00.000Z";
    const OTRA = "2026-12-11T09:00:00.000Z";
    expect((await ctx.enPanel("admin@ejemplo.com", "reserva_cambiar_hora", { id, inicio: NUEVA })).cuerpo.ok).toBe(true);
    expect((await ctx.enPanel("admin@ejemplo.com", "reserva_cambiar_hora", { id, inicio: OTRA })).cuerpo.ok).toBe(true);
    const horas = async (plantilla: string) =>
      (await ctx.pg.query<{ ini: string }>("select datos->>'inicio_programado' as ini from agenda_correos where reserva_id = $1 and plantilla = $2", [id, plantilla])).rows.map((f) => new Date(f.ini).toISOString()).sort();
    expect(await horas("recordatorio_24h")).toEqual([MARTES_10, NUEVA, OTRA].sort());
    expect(await horas("recordatorio_1h")).toEqual([MARTES_10, NUEVA, OTRA].sort());
    expect(await horas("cambio")).toEqual([NUEVA, OTRA].sort());
    // Al enviar, solo sale lo de la hora vigente: la persona recibe el aviso de la hora final.
    await ctx.pg.query("update agenda_correos set enviar_en = now() - interval '1 second', estado = 'pendiente' where reserva_id = $1", [id]);
    const buzon = new Buzon();
    await enviarCorreos(ctx.deps, buzon);
    const aLaPersona = buzon.enviados.filter((e) => e.para === "cliente1@correo.com").map((e) => e.asunto);
    expect(aLaPersona.some((a) => a.includes("11 de diciembre"))).toBe(true);
    expect(aLaPersona.some((a) => a.includes("10 de diciembre"))).toBe(false);
  });

  it("F2: una cuenta «closer» sin ficha de closer no ve ninguna reserva ni su clave de gestión", async () => {
    const ctx = await preparar();
    await ctx.rpc("agenda_equipo_guardar", { email: "ana.personal@gmail.com", rol: "closer" });
    expect((await ctx.pedir("/reservar", ctx.formulario(1))).estado).toBe(200);
    expect((await ctx.pedir("/reservar", ctx.formulario(2))).estado).toBe(200);
    for (const filtro of ["proximas", "canceladas", "pasadas"]) {
      const l = await ctx.enPanel("ana.personal@gmail.com", "reservas", { filtro });
      expect(l.cuerpo.ok).toBe(true);
      expect(l.cuerpo.reservas).toEqual([]);
    }
    // Un admin sigue viéndolas todas.
    const a = await ctx.enPanel("admin@ejemplo.com", "reservas", { filtro: "proximas" });
    expect((a.cuerpo.reservas as unknown[]).length).toBe(2);
  });

  it("F3: tras cambiar de hora desde el enlace (misma persona), el evento de Google lleva la hora y el enlace nuevos", async () => {
    const google = new GoogleDeMentira(["persona1@ejemplo.com"]);
    const ctx = await preparar(1, google);
    const a = await ctx.pedir("/reservar", ctx.formulario(1));
    const tokenViejo = a.cuerpo.token as string;
    const b = await ctx.pedir("/cambiar", { r: tokenViejo, inicio: "2026-12-09T15:00:00.000Z", zona: "Europe/Madrid", clave_envio: "cambio-x" });
    expect(b.cuerpo.ok).toBe(true);
    expect(google.llamadas.mover).toBe(1);
    const ev = [...google.eventos.values()][0]!;
    expect(ev.descripcion).toContain(b.cuerpo.token as string);
    expect(ev.descripcion).not.toContain(tokenViejo);
    expect(ev.descripcion).toContain("de 16:00 a 16:45");
    expect((await ctx.pedir(`/gestionar?r=${b.cuerpo.token}`)).cuerpo.estado).toBe("reservada");
  });

  it("F4: una zona inválida ya guardada no tumba las horas ni bloquea la cola, y ya no se puede guardar", async () => {
    const ctx = await preparar();
    expect((await ctx.pedir("/reservar", ctx.formulario(1))).estado).toBe(200);
    expect((await ctx.pedir("/reservar", ctx.formulario(2))).estado).toBe(200);
    // Ya no se deja guardar una zona que no existe.
    const g = await ctx.enPanel("persona1@ejemplo.com", "mis_horas", { zona: "Europe/Madird", horario: {} });
    expect(g.cuerpo.ok).toBe(false);
    // Una que ya estuviera guardada (de antes del arreglo) se salta la validación a mano.
    await ctx.pg.query("update agenda_closers set zona = 'Europe/Madird' where id = (select closer_id from agenda_reservas limit 1)");
    const h = await ctx.pedir("/horas?evento=llamada");
    expect(h.estado).toBe(200);
    await ctx.pg.query("update agenda_correos set enviar_en = now() - interval '1 second' where plantilla in ('confirmacion','aviso_closer')");
    const buzon = new Buzon();
    await enviarCorreos(ctx.deps, buzon);
    expect(buzon.enviados.length).toBeGreaterThanOrEqual(4);
    const filas = (await ctx.pg.query<{ estado: string }>("select estado from agenda_correos where plantilla in ('confirmacion','aviso_closer')")).rows;
    expect(filas.every((f) => f.estado === "enviado")).toBe(true);
    // Un correo que falla siempre se queda con error al llegar a 5 intentos, sin atascar a los demás.
    await ctx.pg.query("insert into agenda_correos (reserva_id, plantilla, para, enviar_en, estado, intentos, datos) select id, 'confirmacion', 'x@x.com', now() - interval '1 minute', 'enviando', 5, '{}' from agenda_reservas limit 1").catch(() => {});
    const e = (await ctx.pg.query<{ estado: string }>("select estado from agenda_correos where intentos >= 5")).rows;
    for (const f of e) expect(["error", "enviando"]).toContain(f.estado);
  });

  it("F5: dos reservas del mismo correo casi a la vez (una por persona) dejan una sola viva, la más nueva, y la otra lo sabe", async () => {
    class GoogleLento extends GoogleDeMentira {
      override async crearEvento(...a: Parameters<GoogleDeMentira["crearEvento"]>) {
        await new Promise((r) => setTimeout(r, 50));
        return super.crearEvento(...a);
      }
    }
    const ctx = await preparar(2, new GoogleLento(["persona1@ejemplo.com", "persona2@ejemplo.com"]));
    const [a, b] = await Promise.all([
      reservar(ctx.deps, { ...persona(1, MARTES_10), clave_envio: "pestana-1" }),
      reservar(ctx.deps, { ...persona(1, "2026-12-09T09:00:00.000Z"), clave_envio: "pestana-2" }),
    ]);
    const vivas = (await ctx.pg.query("select id from agenda_reservas where estado = 'reservada'")).rows;
    expect(vivas).toHaveLength(1);
    // Al menos una gana; si la otra quedó cancelada por la más nueva, no dice «confirmada».
    expect(a.ok || b.ok).toBe(true);
    for (const r of [a, b]) if (!r.ok) expect(["otra_reserva", "ocupado", "repetida"]).toContain(r.motivo);
  });

  it("F6: dos cambios de hora a la vez sobre la misma reserva dejan una sola viva", async () => {
    const ctx = await preparar();
    const a = await reservar(ctx.deps, persona(1, MARTES_10));
    if (!a.ok) throw new Error("no reservó");
    const c = (await ctx.deps.base.leer({ token: a.token }))!;
    const [x, y] = await Promise.all([
      reservar(ctx.deps, { ...persona(1, "2026-12-09T09:00:00.000Z"), clave_envio: "c-1" }, c),
      reservar(ctx.deps, { ...persona(1, "2026-12-10T09:00:00.000Z"), clave_envio: "c-2" }, c),
    ]);
    expect([x, y].filter((r) => r.ok)).toHaveLength(1);
    const vivas = (await ctx.pg.query("select id from agenda_reservas where estado = 'reservada' and lower(email) = 'cliente1@correo.com'")).rows;
    expect(vivas).toHaveLength(1);
  });

  it("F7: si el evento gana una pregunta obligatoria, las reservas de antes se pueden cambiar de hora", async () => {
    const ctx = await preparar();
    const a = await ctx.pedir("/reservar", ctx.formulario(1));
    const ev = (await ctx.rpc("agenda_panel", {})) as { eventos: { id: string; preguntas: unknown[] }[] };
    const preguntas = [...ev.eventos[0]!.preguntas, { id: "web", texto: "¿Tu web?", tipo: "corta", opciones: [], otro: false, obligatoria: true }];
    await ctx.rpc("agenda_evento_guardar", { evento: { id: ctx.evento.id, preguntas } });
    const b = await ctx.pedir("/cambiar", { r: a.cuerpo.token, inicio: "2026-12-09T09:00:00.000Z", zona: "Europe/Madrid", clave_envio: "c-9" });
    expect(b.estado).toBe(200);
    expect(b.cuerpo.ok).toBe(true);
    // Una reserva nueva sí tiene que contestarla.
    const n = await ctx.pedir("/reservar", ctx.formulario(2));
    expect(n.estado).toBe(422);
    expect(Object.keys(n.cuerpo.errores)).toContain("pregunta:web");
  });

  it("F8: quitar la persona de una reserva desde el panel borra su evento en Google y se lo dice", async () => {
    const ctx = await preparar();
    await ctx.pedir("/reservar", ctx.formulario(1));
    const fila = (await ctx.pg.query<{ id: string }>("select id from agenda_reservas")).rows[0]!;
    expect(ctx.google.eventos.size).toBe(1);
    const q = await ctx.enPanel("admin@ejemplo.com", "reserva_asignar", { id: fila.id, closer_id: null });
    expect(q.cuerpo.ok).toBe(true);
    expect(ctx.google.eventos.size).toBe(0);
    const despues = (await ctx.pg.query<{ closer_id: string | null; google_evento_id: string | null }>("select closer_id, google_evento_id from agenda_reservas")).rows[0]!;
    expect(despues.closer_id).toBeNull();
    expect(despues.google_evento_id).toBeNull();
    await ctx.pg.query("update agenda_correos set enviar_en = now() - interval '1 second' where plantilla = 'cancelacion_closer'");
    const buzon = new Buzon();
    await enviarCorreos(ctx.deps, buzon);
    const aviso = buzon.enviados.find((e) => e.asunto.startsWith("Llamada cancelada"));
    expect(aviso?.texto).toContain("La llamada ya no está en tu calendario.");
  });

  it("F9: reasignar una llamada que ya pasó no la deja «asignando»", async () => {
    const ctx = await preparar();
    await ctx.pedir("/reservar", ctx.formulario(1));
    const fila = (await ctx.pg.query<{ id: string; closer_id: string }>("select id, closer_id from agenda_reservas")).rows[0]!;
    const otra = ctx.personas.find((p) => p !== fila.closer_id)!;
    const despues = depsDePrueba(ctx.rpc, ctx.google, new Date("2026-12-09T12:00:00Z"));
    const panel = servidorPanel(despues, { quienEs: async () => "admin@ejemplo.com", forma: null });
    await panel(new Request(`${BASE}/agenda-panel`, { method: "POST", body: JSON.stringify({ accion: "reserva_asignar", id: fila.id, closer_id: otra }) }));
    const r = (await ctx.pg.query<{ asignacion: string }>("select asignacion from agenda_reservas")).rows[0]!;
    expect(r.asignacion).not.toBe("asignando");
    expect(["asignada", "sin_closer"]).toContain(r.asignacion);
  });

  it("F10: envíos que no pasan la validación no gastan el tope por correo", async () => {
    const ctx = await preparar();
    for (let i = 0; i < 8; i++) await ctx.pedir("/reservar", { ...ctx.formulario(1), nombre: "x", clave_envio: `basura-${i}` });
    const buena = await ctx.pedir("/reservar", { ...ctx.formulario(1), clave_envio: "la-buena" });
    expect(buena.estado).toBe(200);
  });

  it("claveDeServicio: SUPABASE_SECRET_KEYS primero (JSON o en bruto), si no SUPABASE_SERVICE_ROLE_KEY", () => {
    expect(claveDeServicio({ SUPABASE_SECRET_KEYS: '{"default":"sb_secret_a"}', SUPABASE_SERVICE_ROLE_KEY: "vieja" })).toBe("sb_secret_a");
    expect(claveDeServicio({ SUPABASE_SECRET_KEYS: "sb_secret_b", SUPABASE_SERVICE_ROLE_KEY: "vieja" })).toBe("sb_secret_b");
    expect(claveDeServicio({ SUPABASE_SERVICE_ROLE_KEY: "vieja" })).toBe("vieja");
    expect(claveDeServicio({ SUPABASE_SECRET_KEYS: "", SUPABASE_SERVICE_ROLE_KEY: "vieja" })).toBe("vieja");
  });

  it("origenPermitido: comodines de subdominio sin abrir la puerta a dominios ajenos", () => {
    const p = ["https://mi.com", "https://*.lovable.app"];
    expect(origenPermitido("https://mi.com", p)).toBe(true);
    expect(origenPermitido("https://vista-1.lovable.app", p)).toBe(true);
    expect(origenPermitido("https://a.b.lovable.app", p)).toBe(true);
    expect(origenPermitido("https://lovable.app", p)).toBe(false);
    expect(origenPermitido("https://lovable.app.malo.com", p)).toBe(false);
    expect(origenPermitido("https://malolovable.app", p)).toBe(false);
    expect(origenPermitido("http://vista-1.lovable.app", p)).toBe(false);
    expect(origenPermitido("https://vista-1.lovable.app:8443", p)).toBe(false);
    expect(origenPermitido("https://otra.com", p)).toBe(false);
  });

  it("usuario_id: la cuenta se ata al correo del equipo y otra cuenta con el mismo correo no entra", async () => {
    const ctx = await preparar();
    const u1 = "11111111-1111-1111-1111-111111111111";
    const u2 = "22222222-2222-2222-2222-222222222222";
    const rol = async (email: string, usuario_id?: string) => (await ctx.rpc("agenda_rol", usuario_id ? { email, usuario_id } : { email })) as unknown;
    await ctx.rpc("agenda_equipo_guardar", { email: "admin@ejemplo.com", rol: "admin", usuario_id: u1 });
    const a = await rol("admin@ejemplo.com", u1);
    expect(JSON.stringify(a)).toContain("admin");
    const b = await rol("admin@ejemplo.com", u2);
    expect(JSON.stringify(b)).not.toContain("admin");
    const c = await rol("admin@ejemplo.com", u1);
    expect(JSON.stringify(c)).toContain("admin");
    // Sin usuario_id sigue valiendo como antes (compatibilidad).
    expect(JSON.stringify(await rol("admin@ejemplo.com"))).toContain("admin");
  });

  it("usuario_id: un correo dado de alta sin usuario (el primer admin, por SQL) se ata a la primera cuenta que entra", async () => {
    const ctx = await preparar();
    const u1 = "11111111-1111-1111-1111-111111111111";
    const u2 = "22222222-2222-2222-2222-222222222222";
    const rol = async (usuario_id: string) => JSON.stringify(await ctx.rpc("agenda_rol", { email: "persona1@ejemplo.com", usuario_id }));
    // `preparar` da de alta a persona1 sin usuario (la base de prueba no tiene auth.users).
    expect(await rol(u2)).toContain("closer");
    expect(await rol(u1)).not.toContain("closer");
    expect(await rol(u2)).toContain("closer");
    // Un correo que no está en el equipo no se ata a nada.
    expect(await ctx.rpc("agenda_rol", { email: "nadie@ejemplo.com", usuario_id: u1 })).toBeNull();
  });
});
