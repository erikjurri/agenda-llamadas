// Las tres funciones de borde, sin nada de Deno ni de Supabase: reciben un Request y devuelven un Response. Las usan
// supabase/functions/*/index.ts (en Supabase o Lovable Cloud) y scripts/local.ts (en tu ordenador, con PGlite).
//
//   agenda         la página pública: horas, reservar, gestionar (ver, cambiar, cancelar) y el .ics
//   agenda-panel   el panel del equipo: eventos, personas, horarios, reservas, correos y ajustes (con sesión)
//   agenda-correos la cola de correos: la llama pg_cron cada minuto
import type { ReservaConContexto } from "./base.ts";
import { textoIcs } from "./calendario.ts";
import { TopeMinuto } from "./cache.ts";

import { type Cartero, componer, correosDeSuceso, type NombrePlantilla, NOMBRES_PLANTILLAS, sigueValiendo, variablesDe } from "./correos.ts";
import {
  cancelar,
  comprobarCalendarios,
  type Confirmada,
  type Deps,
  encolarCloser,
  enlacesDe,
  type EntradaReserva,
  horasLibres,
  nombreDeHueco,
  ponerAlDiaEvento,
  programarCorreos,
  reservar,
  terminarPendientes,
  vistaGestion,
} from "./reservar.ts";
import { origenPermitido } from "./entorno.ts";
import { MINUTO, zonaValida } from "./tiempo.ts";
import type { Ajustes, Closer } from "./tipos.ts";
import { claveCorrecta, esClaveGestion, esSlug, esUuid, origenDe } from "./validar.ts";

// ───────────────────────── Respuestas ─────────────────────────

export type OpcionesHttp = {
  /** Qué webs pueden llamar a las funciones (AGENDA_ORIGENES, separadas por comas; admite `https://*.dominio.com`). Vacío: cualquiera. */
  origenes?: string[];
};

export function cabecerasCors(req: Request, o: OpcionesHttp): Record<string, string> {
  const origen = req.headers.get("origin") ?? "";
  const lista = o.origenes ?? [];
  // Sin lista, cualquiera. Con lista, solo la web que llama si está en ella; si no, se devuelve el primer origen fijo
  // (sin comodines) para que el navegador la rechace, o ninguno si todos llevan comodín.
  const permitido = !lista.length ? "*" : origenPermitido(origen, lista) ? origen : (lista.find((x) => !x.includes("*")) ?? null);
  return {
    ...(permitido ? { "Access-Control-Allow-Origin": permitido } : {}),
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-agenda-clave",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

export const json = (req: Request, o: OpcionesHttp, cuerpo: unknown, estado = 200, extra: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(cuerpo), {
    status: estado,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...cabecerasCors(req, o), ...extra },
  });

/** La ruta después del nombre de la función: /functions/v1/agenda/horas → /horas. */
export function rutaDe(req: Request, funcion: string): string {
  const p = new URL(req.url).pathname.replace(/\/+$/, "");
  const i = p.indexOf(`/${funcion}`);
  const resto = i >= 0 ? p.slice(i + funcion.length + 1) : p;
  return resto || "/";
}

/** La IP de quien pide, para los topes. Detrás de Supabase llega en x-forwarded-for. */
export function ipDe(req: Request): string {
  const f = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return f || req.headers.get("cf-connecting-ip") || req.headers.get("x-real-ip") || "sin-ip";
}

export async function cuerpoDe(req: Request): Promise<Record<string, unknown>> {
  try {
    const t = await req.text();
    if (t.length > 20_000) return {};
    const v = JSON.parse(t || "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export const texto = (v: unknown, max = 500): string => (typeof v === "string" ? v.slice(0, max) : "");

/** Las horas siempre igual hacia fuera: 2026-12-08T09:00:00.000Z (Postgres las da como 2026-12-08T09:00:00+00:00). */
export const iso = (t: string): string => new Date(t).toISOString();

/** Lo que vuelve a la página al confirmar: lo justo para pintar la confirmación, sin nada interno. */
export function respuestaConfirmada(c: Confirmada) {
  const r = c.reserva;
  const enlace = r.meet_url ?? c.closer?.enlace_propio ?? (c.evento.ubicacion === "enlace" ? c.evento.ubicacion_detalle || null : null);
  return {
    ok: true as const,
    reserva: { inicio: iso(r.inicio), fin: iso(r.fin), zona: r.zona, nombre: r.nombre, email: r.email, telefono: r.telefono },
    closer: c.closer ? { nombre: c.closer.nombre, foto_url: c.closer.foto_url } : null,
    enlace_videollamada: enlace,
    token: c.token,
    redirigir_url: c.evento.redirigir_url,
  };
}

// ───────────────────────── agenda: la página pública ─────────────────────────

export type OpcionesPublica = OpcionesHttp & {
  /** Cuántas veces por minuto puede pedir horas una misma conexión. */
  topeHoras?: number;
  /** Cuántas reservas por minuto puede intentar una misma conexión. */
  topeReservas?: number;
  /** Cuántas reservas por hora puede hacer un mismo correo (cuenta en la base, vale para todos los servidores). */
  topeCorreoHora?: number;
};

export function servidorPublico(deps: Deps, o: OpcionesPublica = {}): (req: Request) => Promise<Response> {
  const topeHoras = new TopeMinuto(o.topeHoras ?? 90);
  const topeReservas = new TopeMinuto(o.topeReservas ?? 10);
  const topeCorreo = o.topeCorreoHora ?? 8;

  async function leerPorToken(t: unknown): Promise<ReservaConContexto | null> {
    return esClaveGestion(t) ? await deps.base.leer({ token: t }) : null;
  }

  async function intentar(req: Request, entrada: EntradaReserva, cambiar: ReservaConContexto | null): Promise<Response> {
    if (!topeReservas.cabe(ipDe(req))) return json(req, o, { ok: false, motivo: "demasiadas" }, 429, { "Retry-After": "60" });
    // El tope por correo cuenta cuando el correo ya está validado: un envío con un campo mal escrito, que no reserva nada,
    // no gasta ninguno de los intentos de la hora.
    const r = await reservar(deps, entrada, cambiar, {
      alValidar: async (email) => (await deps.base.contador(`reservar:${email}`, 3600)) <= topeCorreo,
    });
    if (r.ok) return json(req, o, respuestaConfirmada(r));
    // `por: "correo"`: el tope es del correo (una hora), no de los intentos seguidos desde la misma conexión (un minuto).
    if (r.motivo === "demasiadas") return json(req, o, { ok: false, motivo: "demasiadas", por: "correo" }, 429, { "Retry-After": "3600" });
    const estado = r.motivo === "no_existe" ? 404 : r.motivo === "datos" ? 422 : r.motivo === "ocupada" || r.motivo === "cerrado" || r.motivo === "no_se_puede_cambiar" || r.motivo === "otra_reserva" ? 409 : r.motivo === "sin_calendario" ? 503 : 500;
    return json(req, o, { ok: false, motivo: r.motivo, errores: r.errores ?? null }, estado);
  }

  return async (req) => {
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cabecerasCors(req, o) });
    const ruta = rutaDe(req, "agenda");
    const url = new URL(req.url);
    try {
      if (req.method === "GET" && ruta === "/horas") {
        if (!topeHoras.cabe(ipDe(req))) return json(req, o, { ok: false, motivo: "demasiadas" }, 429, { "Retry-After": "30" });
        const slug = url.searchParams.get("evento");
        if (!esSlug(slug)) return json(req, o, { ok: false, motivo: "no_existe" }, 404);
        const h = await horasLibres(deps, slug);
        return json(req, o, h, h.ok ? 200 : h.motivo === "no_existe" ? 404 : h.motivo === "sin_calendario" ? 503 : 200);
      }

      if (req.method === "POST" && ruta === "/reservar") {
        const b = await cuerpoDe(req);
        // El campo trampa: invisible para las personas, los robots lo rellenan.
        if (texto(b["web_site"])) return json(req, o, { ok: false, motivo: "error" }, 400);
        if (!esSlug(b["evento"])) return json(req, o, { ok: false, motivo: "no_existe" }, 404);
        return await intentar(req, entradaDe(b), null);
      }

      if (req.method === "GET" && ruta === "/gestionar") {
        const c = await leerPorToken(url.searchParams.get("r"));
        if (!c) return json(req, o, { ok: false, motivo: "no_existe" }, 404);
        return json(req, o, { ok: true, ...vistaGestion(c, deps.ahora()), slug: c.evento.slug });
      }

      if (req.method === "POST" && ruta === "/cambiar") {
        const b = await cuerpoDe(req);
        const c = await leerPorToken(b["r"]);
        if (!c) return json(req, o, { ok: false, motivo: "no_existe" }, 404);
        const r = c.reserva;
        const [prefijo, ...resto] = (r.telefono ?? "").split(" ");
        return await intentar(
          req,
          {
            slug: c.evento.slug,
            inicio: texto(b["inicio"], 40),
            nombre: r.nombre,
            email: r.email,
            prefijo: prefijo ?? null,
            numero: resto.join(" ") || null,
            zona: texto(b["zona"], 60) || r.zona,
            respuestas: r.respuestas,
            clave_envio: texto(b["clave_envio"], 80) || null,
            es_prueba: r.es_prueba,
            origen: r.origen,
          },
          c,
        );
      }

      if (req.method === "POST" && ruta === "/cancelar") {
        const b = await cuerpoDe(req);
        const c = await leerPorToken(b["r"]);
        if (!c) return json(req, o, { ok: false, motivo: "no_existe" }, 404);
        const r = await cancelar(deps, c, "persona", texto(b["motivo"]));
        return json(req, o, r, r.ok ? 200 : 409);
      }

      if (req.method === "GET" && ruta === "/ics") {
        const c = await leerPorToken(url.searchParams.get("r"));
        if (!c) return new Response("No existe", { status: 404, headers: cabecerasCors(req, o) });
        return new Response(icsDe(c, deps), {
          status: 200,
          headers: {
            "Content-Type": "text/calendar; charset=utf-8",
            "Content-Disposition": `attachment; filename="llamada.ics"`,
            "Cache-Control": "no-store",
            ...cabecerasCors(req, o),
          },
        });
      }

      return json(req, o, { ok: false, motivo: "no_existe" }, 404);
    } catch (e) {
      deps.log("[agenda] error en la función pública", { ruta, e: e instanceof Error ? e.message : String(e) });
      return json(req, o, { ok: false, motivo: "error" }, 500);
    }
  };
}

/** El cuerpo del formulario, como lo pide reservar(). */
export function entradaDe(b: Record<string, unknown>): EntradaReserva {
  return {
    slug: texto(b["evento"], 60),
    inicio: texto(b["inicio"], 40),
    nombre: texto(b["nombre"], 200),
    email: texto(b["email"], 300),
    prefijo: texto(b["prefijo"], 6) || null,
    numero: texto(b["numero"], 30) || null,
    zona: texto(b["zona"], 60) || null,
    respuestas: b["respuestas"],
    clave_envio: texto(b["clave_envio"], 80) || null,
    // Una reserva con un correo como ana+prueba@gmail.com es de prueba: sale en el panel con «Con las de prueba» y no
    // suma en las cifras. Los correos y el evento de Google salen igual, para probar el recorrido entero. La base marca
    // también como de prueba la que se hace con el correo de alguien del equipo.
    es_prueba: /\+prueba@/i.test(texto(b["email"], 300)),
    origen: origenDe(b["origen"]),
  };
}

/** El .ics de una reserva (cancelada: el .ics que la quita del calendario). */
export function icsDe(c: ReservaConContexto, deps: Pick<Deps, "funciones" | "web">): string {
  const r = c.reserva;
  const v = variablesDe({ reserva: r, evento: c.evento, closer: c.closer, ajustes: c.ajustes, enlaces: enlacesDe(deps, c.ajustes) });
  let dominio = "agenda";
  try {
    dominio = new URL(c.ajustes.web || deps.web || "https://agenda.local").hostname;
  } catch {
    /* se queda «agenda» */
  }
  return textoIcs({
    uid: r.id,
    dominio,
    titulo: `${c.evento.nombre}${v["con_closer"]}`,
    inicio: new Date(r.inicio),
    fin: new Date(r.fin),
    detalles: [v["enlace_videollamada"] ? `Videollamada: ${v["enlace_videollamada"]}` : "", `Cambiar o cancelar: ${v["enlace_gestion"]}`].filter(Boolean).join("\n"),
    lugar: v["enlace_videollamada"] || (c.evento.ubicacion === "presencial" ? c.evento.ubicacion_detalle : null),
    cancelada: r.estado === "cancelada",
  });
}

// ───────────────────────── agenda-panel: el panel del equipo ─────────────────────────

export type Rol = { rol: "admin" | "closer"; closer_id: string | null };

export type OpcionesPanel = OpcionesHttp & {
  /**
   * Quién pide, sacado de su sesión (Supabase Auth): su correo, o su correo con el id de su usuario. Con el id, la base
   * comprueba también que la cuenta es la que se ató a ese correo al darlo de alta, y no otra creada con el mismo.
   * null: sin sesión.
   */
  quienEs: (req: Request) => Promise<string | { email: string; usuario_id: string } | null>;
  /**
   * Prepara la cuenta de una persona nueva del equipo y devuelve su id de usuario, para atarlo a su correo en
   * agenda_equipo. Sin esto, el alta del equipo se ata al usuario que ya exista con ese correo (si hay).
   */
  vincular?: (email: string) => Promise<string | null>;
  forma: "oauth" | "lovable" | null;
};

/** Lo que puede hacer quien atiende llamadas sin ser admin: ver y marcar las suyas, y comprobar sus propios huecos. */
const SOLO_CLOSER = new Set(["todo", "mis_horas", "reservas", "reserva_resultado", "calendarios"]);

export function servidorPanel(deps: Deps, o: OpcionesPanel): (req: Request) => Promise<Response> {
  const rpc = deps.base.rpc;
  const reservaDe = async (id: unknown) => (esUuid(id) ? await deps.base.leer({ id }) : null);

  return async (req) => {
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cabecerasCors(req, o) });
    if (req.method !== "POST") return json(req, o, { ok: false, error: "Usa POST." }, 405);
    const quien = await o.quienEs(req).catch(() => null);
    if (!quien) return json(req, o, { ok: false, error: "Entra con tu cuenta." }, 401);
    const email = typeof quien === "string" ? quien : quien.email;
    const rol = (await rpc("agenda_rol", { email, ...(typeof quien === "string" ? {} : { usuario_id: quien.usuario_id }) })) as Rol | null;
    if (!rol) return json(req, o, { ok: false, error: "Tu cuenta no está en el equipo de la agenda. Pide a una persona admin que te añada." }, 403);
    const b = await cuerpoDe(req);
    const accion = texto(b["accion"], 40);
    if (rol.rol === "closer" && !SOLO_CLOSER.has(accion)) return json(req, o, { ok: false, error: "Eso solo lo puede hacer una persona admin." }, 403);
    const ok = (cuerpo: unknown) => json(req, o, cuerpo);
    try {
      switch (accion) {
        case "todo": {
          const todo = (await rpc("agenda_panel", { closer_id: rol.closer_id, solo_mias: rol.rol === "closer" })) as Record<string, unknown>;
          if (rol.rol === "closer") {
            const closers = (todo["closers"] as { id: string }[]).filter((c) => c.id === rol.closer_id);
            return ok({ ok: true, rol, ...todo, closers, equipo: [] });
          }
          return ok({ ok: true, rol, ...todo });
        }
        case "evento_guardar": {
          const zonaMala = zonaMalaDe((b["evento"] as { zona?: unknown } | null | undefined)?.zona);
          if (zonaMala) return ok({ ok: false, error: zonaMala });
          deps.cache?.olvidar("ocupado|");
          return ok(await rpc("agenda_evento_guardar", { evento: b["evento"], ...(Array.isArray(b["closers"]) ? { closers: b["closers"] } : {}) }));
        }
        case "evento_borrar":
          return ok(await rpc("agenda_evento_borrar", { id: b["id"] }));
        case "evento_duplicar":
          return ok(await rpc("agenda_evento_duplicar", { id: b["id"] }));
        case "closer_guardar": {
          const zonaMala = zonaMalaDe((b["closer"] as { zona?: unknown } | null | undefined)?.zona);
          if (zonaMala) return ok({ ok: false, error: zonaMala });
          deps.cache?.olvidar("");
          return ok(await rpc("agenda_closer_guardar", { closer: b["closer"], horario: b["horario"] ?? {}, ...(Array.isArray(b["eventos"]) ? { eventos: b["eventos"] } : {}) }));
        }
        case "closer_borrar":
          return ok(await rpc("agenda_closer_borrar", { id: b["id"] }));
        case "mis_horas": {
          if (!rol.closer_id) return ok({ ok: false, error: "Tu correo no coincide con el de ninguna persona del equipo." });
          const zonaMala = zonaMalaDe(b["zona"]);
          if (zonaMala) return ok({ ok: false, error: zonaMala });
          return ok(await rpc("agenda_mis_horas_guardar", { closer_id: rol.closer_id, horario: b["horario"] ?? {}, zona: b["zona"] ?? null }));
        }
        case "equipo_guardar": {
          const quitar = b["quitar"] === true;
          // Al dar de alta, la cuenta de esa persona se ata a su correo: solo su usuario entra con él.
          const usuario = !quitar && o.vincular && typeof b["email"] === "string" ? await o.vincular(b["email"].trim().toLowerCase()).catch(() => null) : null;
          return ok(await rpc("agenda_equipo_guardar", { email: b["email"], rol: b["rol"], quitar, ...(usuario ? { usuario_id: usuario } : {}) }));
        }
        case "ajustes_guardar":
          // Si cambia el nombre del evento que abre hueco, lo guardado de Google ya no vale.
          deps.cache?.olvidar("ocupado|");
          return ok(await rpc("agenda_ajustes_guardar", b["ajustes"] ?? {}));
        case "reservas":
          return ok({
            ok: true,
            reservas: await rpc("agenda_panel_reservas", {
              filtro: b["filtro"],
              evento_id: b["evento_id"],
              busca: texto(b["busca"], 100),
              pruebas: b["pruebas"] === true,
              closer_id: rol.rol === "closer" ? rol.closer_id : b["closer_id"],
              // Una persona del equipo solo ve sus llamadas; si su cuenta no tiene ficha, no ve ninguna.
              solo_mias: rol.rol === "closer",
            }),
          });
        case "reserva_asignar": {
          const c = await reservaDe(b["id"]);
          if (!c) return ok({ ok: false, error: "Esa reserva ya no existe." });
          const nuevo = b["closer_id"] === null ? null : esUuid(b["closer_id"]) ? b["closer_id"] : undefined;
          if (nuevo === undefined) return ok({ ok: false, error: "Elige a una persona del equipo." });
          const antes = c.reserva.asignacion === "asignada" ? c.closer : null;
          const cambio = (await rpc("agenda_reserva_actualizar", { id: c.reserva.id, si_estado: "reservada", campos: { closer_id: nuevo, asignacion: "asignando" } })) as { ok: boolean; repetida?: boolean };
          if (!cambio.ok) return ok({ ok: false, error: cambio.repetida ? "Esa persona ya tiene una llamada que se pisa con esta." : "La reserva ya no está activa." });
          deps.cache?.olvidar("ocupado|");
          const ahora = (await deps.base.leer({ id: c.reserva.id }))!;
          const hecho = await ponerAlDiaEvento(deps, ahora);
          const final = (await deps.base.leer({ id: c.reserva.id }))!;
          const marca = marcaDeCambio(deps, antes?.id ?? "nadie");
          if (final.reserva.asignacion === "asignada" && final.closer && final.closer.id !== antes?.id) {
            await encolarCloser(deps, "aviso_closer", final.reserva.id, final.closer, final.reserva.inicio, marca);
          }
          if (antes && antes.id !== final.closer?.id) await encolarCloser(deps, "cancelacion_closer", final.reserva.id, antes, final.reserva.inicio, marca, "Se la ha pasado a otra persona del equipo.");
          return ok({ ok: hecho.hecho !== "error", resultado: hecho, error: hecho.error ?? null });
        }
        case "reserva_cambiar_hora": {
          const c = await reservaDe(b["id"]);
          if (!c) return ok({ ok: false, error: "Esa reserva ya no existe." });
          const inicio = new Date(texto(b["inicio"], 40));
          if (Number.isNaN(inicio.getTime())) return ok({ ok: false, error: "Esa hora no es válida." });
          const fin = new Date(inicio.getTime() + c.evento.minutos * MINUTO);
          // «asignando» hasta que su evento esté a la hora nueva: si Google falla al moverlo, la cola lo vuelve a intentar.
          const cambio = (await rpc("agenda_reserva_actualizar", { id: c.reserva.id, si_estado: "reservada", campos: { inicio: inicio.toISOString(), fin: fin.toISOString(), asignacion: "asignando" } })) as { ok: boolean; repetida?: boolean };
          if (!cambio.ok) return ok({ ok: false, error: cambio.repetida ? "Esa persona ya tiene una llamada que se pisa con esa hora." : "La reserva ya no está activa." });
          deps.cache?.olvidar("ocupado|");
          const ahora = (await deps.base.leer({ id: c.reserva.id }))!;
          const hecho = await ponerAlDiaEvento(deps, ahora);
          const final = (await deps.base.leer({ id: c.reserva.id }))!;
          const marca = marcaDeCambio(deps, String(Date.parse(c.reserva.inicio)));
          if (Date.parse(c.reserva.inicio) !== inicio.getTime()) {
            // Los correos de la hora de antes ya no salen (sigueValiendo mira la hora); se programan los de la nueva.
            await programarCorreos(deps, "cambiada", final.reserva, final.closer, { antes: c.reserva, marca });
          } else if (c.reserva.asignacion !== "asignada" && final.reserva.asignacion === "asignada" && final.closer) {
            // La misma hora: no hay cambio que avisar, salvo a su persona si hasta ahora la llamada no estaba en su calendario.
            await encolarCloser(deps, "aviso_closer", final.reserva.id, final.closer, final.reserva.inicio, marca);
          }
          return ok({ ok: hecho.hecho !== "error", resultado: hecho, error: hecho.error ?? null });
        }
        case "reserva_cancelar": {
          const c = await reservaDe(b["id"]);
          if (!c) return ok({ ok: false, error: "Esa reserva ya no existe." });
          return ok(await cancelar(deps, c, "equipo", texto(b["motivo"])));
        }
        case "reserva_resultado": {
          const c = await reservaDe(b["id"]);
          if (!c) return ok({ ok: false, error: "Esa reserva ya no existe." });
          if (rol.rol === "closer" && (!rol.closer_id || c.reserva.closer_id !== rol.closer_id)) return ok({ ok: false, error: "Esa llamada no es tuya." });
          // Desde un panel abierto hace rato: la llamada puede haberse cancelado o movido, y «No vino» manda un correo.
          if (c.reserva.estado !== "reservada") return ok({ ok: false, error: "Esa llamada está cancelada: no hay nada que apuntar." });
          if (b["resultado"] === "no_vino" && Date.parse(c.reserva.inicio) > deps.ahora().getTime()) return ok({ ok: false, error: "Esa llamada todavía no ha empezado." });
          const resultado = b["resultado"] === "asistio" || b["resultado"] === "no_vino" ? b["resultado"] : null;
          await deps.base.actualizar(c.reserva.id, { resultado });
          if (resultado === "no_vino") {
            const fila = correosDeSuceso("no_vino", c.reserva, deps.ahora())[0]!;
            await deps.base.encolar([{ ...fila, datos: { inicio_programado: c.reserva.inicio } }]);
          }
          return ok({ ok: true });
        }
        case "calendarios": {
          const todo = (await rpc("agenda_panel", {})) as {
            closers: Closer[];
            eventos: { activo: boolean; minutos: number; dias_vista: number; closers: string[] }[];
            ajustes: Ajustes;
          };
          // Quien solo atiende llamadas ve su calendario y sus huecos, no los de las demás ni los de la cuenta conectada.
          const personas = rol.rol === "closer" ? todo.closers.filter((c) => c.id === rol.closer_id) : todo.closers;
          const r = await comprobarCalendarios(deps.google, o.forma, personas, deps.ahora(), {
            nombreHueco: nombreDeHueco(todo.ajustes),
            eventos: todo.eventos,
            calendariosEquipo: todo.closers.map((c) => c.calendario).filter((c): c is string => !!c),
          });
          // Quien comprueba acaba de tocar su calendario: la página tiene que enseñarlo ya, sin esperar a que caduque lo guardado.
          deps.cache?.olvidar("ocupado|");
          return ok({ ok: true, ...r, ...(rol.rol === "closer" ? { calendarios: [] } : {}) });
        }
        case "olvidar":
          return ok(await rpc("agenda_olvidar", { email: texto(b["email"], 254) }));
        default:
          return json(req, o, { ok: false, error: `No conozco la acción «${accion}».` }, 400);
      }
    } catch (e) {
      deps.log("[agenda] error en el panel", { accion, e: e instanceof Error ? e.message : String(e) });
      return json(req, o, { ok: false, error: "Algo ha fallado al guardar. Vuelve a intentarlo; si se repite, mira el registro de la función agenda-panel." }, 500);
    }
  };
}

/**
 * Lo que distingue un cambio del panel de los anteriores de la misma reserva: cómo estaba antes y el minuto. Así volver a una
 * hora o a una persona que ya tuvo avisa otra vez, y un doble clic avisa una sola.
 */
const marcaDeCambio = (deps: Pick<Deps, "ahora">, antes: string): string => `${antes}-${Math.floor(deps.ahora().getTime() / MINUTO)}`;

/** El aviso para el panel si la zona horaria no existe; null si vale (o no viene: la base pone la suya). */
function zonaMalaDe(zona: unknown): string | null {
  if (zona === undefined || zona === null || zona === "") return null;
  return typeof zona === "string" && zonaValida(zona) ? null : "Esa zona horaria no existe. Elige una de la lista, por ejemplo Europe/Madrid.";
}

// ───────────────────────── agenda-correos: la cola ─────────────────────────

export type OpcionesCorreos = OpcionesHttp & {
  /** La clave de AGENDA_CRON_CLAVE, para quien la puso a mano. Vacía, vale solo la que creó la base (supabase/cron.sql). */
  clave: string;
  cartero: Cartero | null;
  /** Cuántos correos salen en cada vuelta. */
  lote?: number;
  /** Cómo está conectado Google Calendar, para la comprobación de calendarios con la clave de la cola. */
  forma?: "oauth" | "lovable" | null;
};

export type InformeCorreos = { tomados: number; enviados: number; saltados: number; errores: number };

/** Envía los correos que ya tocan. Devuelve cuántos ha mandado, cuántos ya no valían y cuántos fallaron. */
export async function enviarCorreos(deps: Deps, cartero: Cartero, lote = 50): Promise<InformeCorreos> {
  const informe: InformeCorreos = { tomados: 0, enviados: 0, saltados: 0, errores: 0 };
  const tomados = await deps.base.tomarCorreos(lote);
  informe.tomados = tomados.length;
  const ahora = deps.ahora();
  for (const t of tomados) {
    // Un correo que falla (una zona mala, un dato raro) se apunta con su error y no frena al resto de la cola.
    try {
      const c = t.contexto;
      const plantilla = t.plantilla as NombrePlantilla;
      if (!c || !NOMBRES_PLANTILLAS.includes(plantilla)) {
        await deps.base.resultadoCorreo(t.id, "saltado", "La reserva ya no existe");
        informe.saltados += 1;
        continue;
      }
      const datos = t.datos as { inicio_programado?: string | null; closer_programado?: string | null; motivo?: string | null; closer_id?: string | null; antes?: string | null };
      if (!sigueValiendo(plantilla, c.reserva, { ...datos, otra_futura: t.otra_futura }, ahora)) {
        await deps.base.resultadoCorreo(t.id, "saltado", "La reserva cambió: este correo ya no vale");
        informe.saltados += 1;
        continue;
      }
      // A la persona del equipo: la que dice el correo (al pasar una llamada a otra, la de antes recibe su aviso).
      let closer = c.closer;
      if (t.para === "closer" && datos.closer_id && datos.closer_id !== c.closer?.id) {
        closer = (await deps.base.rpc("agenda_closer", { id: datos.closer_id })) as Closer | null;
      }
      const para = t.para === "closer" ? closer?.email : c.reserva.email;
      if (!para || para.endsWith("@invalid")) {
        await deps.base.resultadoCorreo(t.id, "saltado", "Sin correo al que mandarlo");
        informe.saltados += 1;
        continue;
      }
      // Una zona guardada que no existe (a mano en la base) no puede impedir el correo: se usa la del evento.
      const zonaEvento = zonaValida(c.evento.zona) ? c.evento.zona : "Europe/Madrid";
      const sana = (z: string | null | undefined) => (zonaValida(z) ? z : null);
      const evento = { ...c.evento, zona: zonaEvento };
      const reserva = { ...c.reserva, zona: sana(c.reserva.zona) };
      const aQuien = t.para === "closer" ? closer : c.closer;
      const v = variablesDe({
        reserva,
        evento,
        closer: aQuien ? { ...aQuien, zona: sana(aQuien.zona) ?? zonaEvento } : aQuien,
        ajustes: c.ajustes,
        enlaces: enlacesDe(deps, c.ajustes),
        motivo: datos.motivo ?? null,
        antes: datos.antes ?? null,
      });
      if (t.para === "closer" && closer) v["closer"] = closer.nombre;
      const correo = componer(plantilla, v, c.evento.correos, c.evento.color);
      if (!correo) {
        await deps.base.resultadoCorreo(t.id, "saltado", "Plantilla apagada en este evento");
        informe.saltados += 1;
        continue;
      }
      try {
        await cartero.enviar({
          para,
          nombre: t.para === "closer" ? closer?.nombre : c.reserva.nombre,
          asunto: correo.asunto,
          texto: correo.texto,
          html: correo.html,
          responderA: t.para === "persona" ? c.ajustes.responder_a : null,
          clave: t.clave,
        });
        await deps.base.resultadoCorreo(t.id, "enviado");
        informe.enviados += 1;
      } catch (e) {
        const motivo = e instanceof Error ? e.message : String(e);
        // Un 4xx que no sea un tope (correo mal escrito, remitente sin verificar) no se arregla reintentando.
        const reintentar = !/\b(400|401|403|404|422)\b/.test(motivo);
        await deps.base.resultadoCorreo(t.id, "error", motivo, reintentar);
        deps.log("[agenda] no se pudo enviar un correo", { correo: t.id, plantilla, motivo });
        informe.errores += 1;
      }
    } catch (e) {
      const motivo = e instanceof Error ? e.message : String(e);
      await deps.base.resultadoCorreo(t.id, "error", motivo, true).catch(() => undefined);
      deps.log("[agenda] no se pudo preparar un correo", { correo: t.id, plantilla: t.plantilla, motivo });
      informe.errores += 1;
    }
  }
  return informe;
}

/** La clave de la cabecera x-agenda-clave: la del secreto, si hay, o la que la propia base creó para pg_cron. */
async function claveDeLaCola(deps: Deps, recibida: string, secreta: string): Promise<boolean> {
  if (!recibida || recibida.length > 200) return false;
  if (claveCorrecta(recibida, secreta)) return true;
  return ((await deps.base.rpc("agenda_cola_clave", { clave: recibida })) as { ok?: boolean } | null)?.ok === true;
}

export function servidorCorreos(deps: Deps, o: OpcionesCorreos): (req: Request) => Promise<Response> {
  return async (req) => {
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cabecerasCors(req, o) });
    try {
      if (!(await claveDeLaCola(deps, req.headers.get("x-agenda-clave") ?? "", o.clave))) return json(req, o, { ok: false, error: "Clave incorrecta" }, 401);
      // La misma comprobación de calendarios que ve el panel, para revisar los huecos sin entrar con la sesión de nadie.
      if (rutaDe(req, "agenda-correos") === "/calendarios") {
        const todo = (await deps.base.rpc("agenda_panel", {})) as {
          closers: Closer[];
          eventos: { activo: boolean; minutos: number; dias_vista: number; closers: string[] }[];
          ajustes: Ajustes;
        };
        const r = await comprobarCalendarios(deps.google, o.forma ?? null, todo.closers, deps.ahora(), {
          nombreHueco: nombreDeHueco(todo.ajustes),
          eventos: todo.eventos,
          calendariosEquipo: todo.closers.map((c) => c.calendario).filter((c): c is string => !!c),
        });
        deps.cache?.olvidar("ocupado|");
        // Y las horas que da la página de cada evento activo, sin lo guardado, para ver si los huecos llegan a la página.
        const slugs = (todo.eventos as { slug?: string; activo: boolean }[]).filter((e) => e.activo && e.slug).map((e) => e.slug!);
        const horas = await Promise.all(
          slugs.map(async (slug) => {
            const h = await horasLibres(deps, slug, { sinCache: true });
            return h.ok ? { slug, ok: true, dias: h.dias.length, primera: h.dias[0] ?? null } : { slug, ok: false, motivo: h.motivo };
          }),
        );
        // Los eventos que caen dentro de cada hueco tapado, para ver cuál lo ocupa.
        const dentro = await Promise.all(
          r.personas
            .filter((p) => p.calendario && p.ocupado_en_huecos.length && deps.google?.eventosEntre)
            .map(async (p) => {
              const t = p.ocupado_en_huecos.slice(0, 3);
              const eventos = await Promise.all(t.map((x) => deps.google!.eventosEntre!(p.calendario, new Date(x.inicio), new Date(x.fin)).catch((e: unknown) => [{ error: e instanceof Error ? e.message : String(e) }])));
              return { closer_id: p.closer_id, eventos: eventos.flat() };
            }),
        );
        return json(req, o, { ok: true, ...r, horas, dentro });
      }
      // A la vez: la falta de proveedor de correo no para lo que se quedó a medias en Google.
      const [informe, pendientes] = await Promise.all([
        o.cartero ? enviarCorreos(deps, o.cartero, o.lote ?? 50) : null,
        terminarPendientes(deps).catch((e) => {
          deps.log("[agenda] error al terminar lo que quedó a medias", e instanceof Error ? e.message : String(e));
          return null;
        }),
      ]);
      if (deps.azar() < 0.05) await deps.base.rpc("agenda_limpiar", {});
      if (!informe) return json(req, o, { ok: false, error: "Sin proveedor de correo: pon CORREO_PROVEEDOR y su clave (docs/05-correos.md).", pendientes }, 503);
      return json(req, o, { ok: true, ...informe, pendientes });
    } catch (e) {
      deps.log("[agenda] error en la cola de correos", e instanceof Error ? e.message : String(e));
      return json(req, o, { ok: false, error: "Error en la cola" }, 500);
    }
  };
}
