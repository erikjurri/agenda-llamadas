// Reservar, cambiar de hora y cancelar: qué horas se ofrecen y a quién le toca cada reserva. La base y Google llegan como
// dependencias, así todo se prueba con dobles (pruebas/reservar.test.ts) y con 50 reservas a la vez (pruebas/carga.test.ts).
//
// El recorrido de una reserva:
//   1. Sin Google: quién puede a esa hora por su horario, sus reservas y su máximo del día.
//   2. Solo a esos se les mira Google en ese momento (sin lo guardado), con los márgenes del evento.
//   3. Se elige a una persona libre (al azar o la que menos llamadas tiene) y se guarda la reserva con ella. La base no
//      deja dos llamadas de la misma persona que se pisen: si otra reserva se la acaba de quedar, se prueba con la siguiente.
//   4. Se crea el evento en su Google Calendar, con Google Meet y la invitación. Si Google falla, la reserva se queda,
//      marcada «sin_closer», y alguien la asigna desde el panel.
//   5. Se programan los correos.
import type { BaseAgenda, ReservaConContexto } from "./base.ts";
import { lineaTuLlamada } from "./calendario.ts";
import { CacheAgenda, VIDA_CACHE } from "./cache.ts";
import { correosDeSuceso, enlaceGestion, type Enlaces, rellenar, type Suceso } from "./correos.ts";
import {
  type Horario,
  libresPorHora,
  ordenDeReparto,
  porDias,
  type DiaLibre,
  type ReservaViva,
  reservasPorPersona,
  type Tramo,
} from "./disponibilidad.ts";
import { calendariosQueMiran, type EntradaLista, type GoogleCalendar, puedeCrearEventos } from "./google.ts";
import { DIA, HORA, MAX_DIAS_VISTA, MINUTO, zonaValida } from "./tiempo.ts";
import { type Ajustes, type Closer, type CloserConHorario, type DatosAgenda, type Evento, eventoPublico, type EventoPublico, type Reserva } from "./tipos.ts";
import { correoValido, LIMITES, limpiarTexto, lineasRespuestas, numeroValido, prefijoValido, telefonoCompleto, validarRespuestas, claveSecreta } from "./validar.ts";

export type Deps = {
  base: BaseAgenda;
  /** null: sin Google. La agenda funciona solo con los horarios y las reservas, y no se crean eventos ni Meet. */
  google: GoogleCalendar | null;
  /** La dirección de las funciones (https://xxxx.supabase.co/functions/v1): de ahí sale el enlace del .ics. */
  funciones: string;
  /** La web si los ajustes no la tienen todavía (AGENDA_WEB). */
  web?: string;
  ahora: () => Date;
  azar: () => number;
  log: (mensaje: string, detalle?: unknown) => void;
  /** Lo que se guarda de Google entre visitas al mismo servidor. Sin él, se pregunta cada vez. */
  cache?: CacheAgenda;
};

/** Los enlaces de los correos y del evento: la web y la ruta de los ajustes, y las funciones. */
export const enlacesDe = (deps: Pick<Deps, "funciones" | "web">, ajustes: Pick<Ajustes, "web" | "ruta_reservar">): Enlaces => ({
  web: ajustes.web || deps.web || "",
  ruta_reservar: ajustes.ruta_reservar || "/reservar",
  funciones: deps.funciones,
});

const motivoDe = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, 500);

/** Un evento que ya no está (borrado antes, o nunca llegó): borrarlo otra vez no es un fallo. */
const yaNoEsta = (e: unknown): boolean => {
  const estado = (e as { estado?: number | null } | null)?.estado;
  return estado === 404 || estado === 410;
};

/** El horario de una persona, como lo pide el cálculo de las horas. */
/** El horario de una persona. Si su zona guardada no existe, usa la del evento: una zona mala no tumba las horas de todos. */
export const horarioDe = (c: CloserConHorario, zonaEvento?: string): Horario => ({
  closer_id: c.id,
  zona: zonaValida(c.zona) || !zonaEvento ? c.zona : zonaEvento,
  semana: c.semana,
  fechas: c.fechas,
  tope_dia: c.tope_dia,
});

// ───────────────────────── Lo ocupado de Google ─────────────────────────

export type Ocupacion = {
  ocupado: Map<string, Tramo[]>;
  /** Personas con un calendario que Google no deja leer, o que no deja crear eventos: no reciben reservas. */
  sinLeer: Map<string, string>;
  lista: EntradaLista[] | null;
  /** Google no contesta: se reparte solo por horario y las reservas quedan «sin_closer». */
  fallo: string | null;
};

/**
 * Lo ocupado de cada persona en Google entre dos momentos. Nunca lanza: los fallos vuelven en `fallo` y `sinLeer`. Las
 * personas sin calendario no se miran (la agenda solo cuenta su horario y sus reservas). Con `claveOcupado`, lo ocupado se
 * guarda 45 segundos (las horas de la página); sin ella, se pregunta en el momento (al reservar).
 */
export async function mirarOcupado(
  google: GoogleCalendar | null,
  personas: Pick<Closer, "id" | "calendario" | "calendarios_extra" | "mirar_todos">[],
  calendariosEquipo: string[],
  desde: Date,
  hasta: Date,
  opciones: { cache?: CacheAgenda | undefined; claveOcupado?: string | undefined } = {},
): Promise<Ocupacion> {
  const vacia: Ocupacion = { ocupado: new Map(), sinLeer: new Map(), lista: null, fallo: null };
  const conCalendario = personas.filter((p): p is typeof p & { calendario: string } => !!p.calendario);
  if (!google || conCalendario.length === 0) return vacia;
  const { cache, claveOcupado } = opciones;
  let lista: EntradaLista[] | null = null;
  let falloLista: string | null = null;
  try {
    lista = cache ? await cache.pedir("lista", VIDA_CACHE.lista, VIDA_CACHE.listaVieja, () => google.lista()) : await google.lista();
  } catch (e) {
    falloLista = motivoDe(e);
  }
  const porPersona = calendariosQueMiran(
    conCalendario.map((p) => ({ closer_id: p.id, calendario: p.calendario, calendarios_extra: p.calendarios_extra, mirar_todos: p.mirar_todos })),
    lista,
    calendariosEquipo,
  );
  const ids = [...new Set([...porPersona.values()].flat())].sort();
  let leido: Awaited<ReturnType<GoogleCalendar["ocupado"]>>;
  try {
    leido =
      cache && claveOcupado
        ? await cache.pedir(`ocupado|${claveOcupado}|${ids.join(",")}`, VIDA_CACHE.ocupado, VIDA_CACHE.ocupadoViejo, () => google.ocupado(ids, desde, hasta))
        : await google.ocupado(ids, desde, hasta);
  } catch (e) {
    return { ...vacia, lista, fallo: [falloLista, motivoDe(e)].filter(Boolean).join(" · ") };
  }
  const ocupado = new Map<string, Tramo[]>();
  const sinLeer = new Map<string, string>();
  for (const [persona, suyos] of porPersona) {
    const tramos: Tramo[] = [];
    for (const id of suyos) {
      const r = leido.get(id) ?? leido.get(id.toLowerCase());
      if (!r || r.error) sinLeer.set(persona, `${id}: ${r?.error ?? "Google no lo devuelve"}`);
      else tramos.push(...r.tramos);
    }
    ocupado.set(persona, tramos);
  }
  // Un calendario compartido solo para ver se lee, pero no deja crear el evento: todas sus reservas acabarían sin evento.
  // Esa persona no recibe reservas hasta que lo comparta con «Hacer cambios en eventos».
  for (const p of conCalendario) {
    if (sinLeer.has(p.id)) continue;
    const entrada = lista?.find((e) => e.id.toLowerCase() === p.calendario.toLowerCase());
    if (entrada && !puedeCrearEventos(entrada.accessRole)) {
      sinLeer.set(p.id, `${p.calendario}: compartido solo para ver (${entrada.accessRole || "sin permiso"}); hace falta «Hacer cambios en eventos»`);
    }
  }
  return { ocupado, sinLeer, lista, fallo: null };
}

/** Quita un tramo de una lista de tramos ocupados (al cambiar de hora, la llamada de antes no ocupa a su persona). */
export function restarTramo(tramos: Tramo[], quitar: Tramo): Tramo[] {
  const salida: Tramo[] = [];
  for (const t of tramos) {
    if (t.fin <= quitar.inicio || quitar.fin <= t.inicio) {
      salida.push(t);
      continue;
    }
    if (t.inicio < quitar.inicio) salida.push({ inicio: t.inicio, fin: quitar.inicio });
    if (quitar.fin < t.fin) salida.push({ inicio: quitar.fin, fin: t.fin });
  }
  return salida;
}

// ───────────────────────── Las horas de la página ─────────────────────────

export type Horas =
  | { ok: true; evento: EventoPublico; dias: DiaLibre[] }
  | { ok: false; motivo: "no_existe" | "cerrado"; evento?: EventoPublico };

/** Las horas que se ofrecen, agrupadas por día de la zona del evento. Sin datos del equipo ni de nadie. */
export async function horasLibres(deps: Deps, slug: string, opciones: { sinCache?: boolean } = {}): Promise<Horas> {
  const d = await deps.base.datos(slug);
  if (!d) return { ok: false, motivo: "no_existe" };
  if (!d.evento.activo) return { ok: false, motivo: "cerrado", evento: eventoPublico(d.evento) };
  const ahora = deps.ahora();
  const desde = new Date(ahora.getTime() - HORA);
  const hasta = new Date(ahora.getTime() + (Math.min(MAX_DIAS_VISTA, d.evento.dias_vista) + 1) * DIA);
  const m = await mirarOcupado(deps.google, d.equipo, d.calendarios_equipo, desde, hasta, {
    cache: opciones.sinCache ? undefined : deps.cache,
    claveOcupado: `${d.evento.id}:${d.evento.dias_vista}`,
  });
  if (m.fallo) deps.log("[agenda] Google no contesta: las horas salen solo por horario", m.fallo);
  for (const [persona, motivo] of m.sinLeer) deps.log("[agenda] calendario sin leer: esa persona no recibe reservas", { persona, motivo });
  const equipo = d.equipo.filter((c) => !m.sinLeer.has(c.id)).map((c) => horarioDe(c, d.evento.zona));
  const libres = libresPorHora(d.evento, ahora, equipo, m.ocupado, d.reservas);
  return { ok: true, evento: eventoPublico(d.evento), dias: porDias(libres, zonaValida(d.evento.zona) ? d.evento.zona : "Europe/Madrid") };
}

// ───────────────────────── Reservar ─────────────────────────

export type EntradaReserva = {
  slug: string;
  /** La hora elegida, en ISO (la que devolvió horasLibres). */
  inicio: string;
  nombre: string;
  email: string;
  /** Prefijo («+34») y número por separado, como los da el formulario. */
  prefijo?: string | null;
  numero?: string | null;
  zona?: string | null;
  respuestas?: unknown;
  /** Una clave por envío del formulario: el mismo envío dos veces (doble clic, la red que reintenta) da la misma reserva. */
  clave_envio?: string | null;
  es_prueba?: boolean;
  /** De dónde viene (utm_source, utm_campaign, la página…): se guarda con la reserva. */
  origen?: Record<string, string>;
};

export type Confirmada = {
  ok: true;
  reserva: Reserva;
  evento: Evento;
  /** La persona del equipo, solo si la llamada ya está en su calendario (o si no hay Google). Si no, «con el equipo». */
  closer: Closer | null;
  /** La clave para cambiar o cancelar (va en el enlace de los correos). */
  token: string;
};

export type ResultadoReserva =
  | Confirmada
  | { ok: false; motivo: "no_existe" | "cerrado" | "ocupada" | "datos" | "no_se_puede_cambiar" | "demasiadas" | "otra_reserva" | "error"; errores?: Record<string, string>; detalle?: string };

/** Comprueba lo que escribió la persona. Devuelve la fila limpia o los errores por campo. */
export function comprobarDatos(evento: Evento, e: EntradaReserva, cambio?: { telefono: string | null }): { ok: true; nombre: string; email: string; telefono: string | null; respuestas: Record<string, string | string[]> } | { ok: false; errores: Record<string, string> } {
  const errores: Record<string, string> = {};
  const nombre = limpiarTexto(e.nombre ?? "", LIMITES.nombre);
  if (nombre.length < 2) errores["nombre"] = "Escribe tu nombre.";
  const email = (e.email ?? "").trim().toLowerCase();
  if (!correoValido(email)) errores["email"] = "Revisa el correo: ahí te llega la confirmación.";
  let telefono: string | null = null;
  const numero = (e.numero ?? "").trim();
  const prefijo = (e.prefijo ?? "").trim();
  if (evento.telefono !== "no" && (numero || evento.telefono === "obligatorio")) {
    if (!prefijoValido(prefijo)) errores["telefono"] = "Elige el prefijo de tu país.";
    else if (!numeroValido(numero)) errores["telefono"] = "Revisa el número: de 6 a 15 cifras, sin el prefijo.";
    else telefono = telefonoCompleto(prefijo, numero);
  }
  // Cambiar de hora no pide nada nuevo: si el teléfono pasó a ser obligatorio después de reservar, o el que había ya no
  // se lee bien, se queda el que tenía.
  if (cambio && errores["telefono"]) {
    delete errores["telefono"];
    telefono = cambio.telefono;
  }
  const r = validarRespuestas(evento.preguntas, e.respuestas, { cambio: !!cambio });
  for (const [id, error] of Object.entries(r.errores)) errores[`pregunta:${id}`] = error;
  if (Object.keys(errores).length) return { ok: false, errores };
  return { ok: true, nombre, email, telefono, respuestas: r.respuestas };
}

/** El texto del evento de Google: la hora en la zona de quien reserva, sus datos, sus respuestas y el enlace para cambiar. */
export function descripcionEvento(r: Pick<Reserva, "inicio" | "fin" | "zona" | "nombre" | "email" | "telefono" | "respuestas">, evento: Evento, gestion: string | null): string {
  const zona = zonaValida(r.zona) ? r.zona : evento.zona;
  return [
    // Google enseña la hora en la zona de quien organiza: la primera línea, en la de la persona.
    lineaTuLlamada(r.inicio, r.fin, zona),
    "",
    `Nombre: ${r.nombre}`,
    `Correo: ${r.email}`,
    r.telefono ? `Teléfono: ${r.telefono}` : "",
    ...lineasRespuestas(evento.preguntas, r.respuestas ?? {}),
    gestion ? `\nCambiar de hora o cancelar: ${gestion}` : "",
  ]
    .filter((l, i) => l !== "" || i === 1)
    .join("\n");
}

/** Dónde es la llamada, para el campo «lugar» del evento cuando no hay Meet. */
function lugarDelEvento(evento: Evento, closer: Closer, telefono: string | null): string | null {
  if (closer.enlace_propio) return closer.enlace_propio;
  if (evento.ubicacion === "enlace" || evento.ubicacion === "presencial") return evento.ubicacion_detalle || null;
  if (evento.ubicacion === "telefono") return telefono ? `Llamada al ${telefono}` : "Llamada de teléfono";
  return null;
}

/** ¿Se crea sala de Google Meet? Solo si el evento es de Meet y la persona del equipo no tiene su propio enlace. */
const conMeet = (evento: Evento, closer: Closer): boolean => evento.ubicacion === "meet" && !closer.enlace_propio;

/** Programa los correos de un suceso. Nunca lanza: si la cola falla, la reserva ya está hecha y se apunta en el registro. */
export async function programarCorreos(deps: Deps, suceso: Suceso, r: Reserva, closer: Closer | null, motivo?: string | null): Promise<void> {
  try {
    const conPersona = r.asignacion === "asignada" ? r.closer_id : null;
    const lista = correosDeSuceso(suceso, { ...r, closer_id: conPersona }, deps.ahora(), {
      closerAvisa: !!closer && closer.avisar && !!closer.email,
      motivo: motivo ?? null,
    });
    await deps.base.encolar(
      lista.map((c) => ({
        clave: c.clave,
        plantilla: c.plantilla,
        reserva_id: c.reserva_id,
        para: c.para,
        enviar_en: c.enviar_en,
        datos: { inicio_programado: r.inicio, closer_programado: conPersona, motivo: c.motivo ?? null },
      })),
    );
  } catch (e) {
    deps.log("[agenda] no se pudieron programar los correos", { reserva: r.id, suceso, e: motivoDe(e) });
  }
}

/**
 * Reserva una hora y se la da a una persona libre del equipo. Con `cambiar` (la clave de una reserva), es un cambio de
 * hora: la de antes se cancela en la misma operación que se guarda la nueva, y si la nueva no se puede guardar, la de
 * antes se queda como estaba.
 */
export async function reservar(
  deps: Deps,
  entrada: EntradaReserva,
  cambiar?: ReservaConContexto | null,
  opciones: { alValidar?: (email: string) => Promise<boolean> } = {},
): Promise<ResultadoReserva> {
  const d = await deps.base.datos(entrada.slug);
  if (!d) return { ok: false, motivo: "no_existe" };
  if (!d.evento.activo) return { ok: false, motivo: "cerrado" };
  const ahora = deps.ahora();

  // El mismo envío dos veces: la reserva que ya se hizo.
  if (entrada.clave_envio) {
    const ya = await deps.base.leer({ clave_envio: entrada.clave_envio });
    if (ya) return confirmada(ya);
  }

  const limpio = comprobarDatos(d.evento, entrada, cambiar ? { telefono: cambiar.reserva.telefono } : undefined);
  if (!limpio.ok) return { ok: false, motivo: "datos", errores: limpio.errores };
  // El tope por correo cuenta solo las reservas que llegan bien escritas (y no las que el mismo envío ya hizo).
  if (!cambiar && opciones.alValidar && !(await opciones.alValidar(limpio.email))) return { ok: false, motivo: "demasiadas" };

  const inicio = new Date(entrada.inicio);
  if (Number.isNaN(inicio.getTime())) return { ok: false, motivo: "ocupada" };
  const fin = new Date(inicio.getTime() + d.evento.minutos * MINUTO);
  const clave = inicio.toISOString();

  // En un cambio de hora, la llamada de antes no ocupa: ni en la base ni en Google.
  const antes = cambiar?.reserva ?? null;
  if (antes && (antes.estado !== "reservada" || antes.evento_id !== d.evento.id || Date.parse(antes.inicio) <= ahora.getTime())) {
    return { ok: false, motivo: "no_se_puede_cambiar" };
  }
  const reservas: ReservaViva[] = antes ? d.reservas.filter((r) => r.id !== antes.id) : d.reservas;

  // 1. Sin Google: quién puede a esa hora.
  const horarios = d.equipo.map((c) => horarioDe(c, d.evento.zona));
  const posibles = new Set(libresPorHora(d.evento, ahora, horarios, new Map(), reservas).get(clave) ?? []);
  if (posibles.size === 0) return { ok: false, motivo: "ocupada" };

  // 2. Google, en el momento, solo de esas personas.
  const margen = (d.evento.margen_antes + d.evento.margen_despues + 60) * MINUTO;
  const m = await mirarOcupado(
    deps.google,
    d.equipo.filter((c) => posibles.has(c.id)),
    d.calendarios_equipo,
    new Date(inicio.getTime() - margen),
    new Date(fin.getTime() + margen),
    { cache: deps.cache },
  );
  if (m.fallo) deps.log("[agenda] Google no contesta al reservar: se reparte por horario", m.fallo);
  if (antes?.closer_id && m.ocupado.has(antes.closer_id)) {
    m.ocupado.set(antes.closer_id, restarTramo(m.ocupado.get(antes.closer_id) ?? [], { inicio: Date.parse(antes.inicio), fin: Date.parse(antes.fin) }));
  }
  const candidatos = horarios.filter((h) => posibles.has(h.closer_id) && !m.sinLeer.has(h.closer_id));
  const libres = libresPorHora(d.evento, ahora, candidatos, m.ocupado, reservas).get(clave) ?? [];
  if (libres.length === 0) return { ok: false, motivo: "ocupada" };

  // 3. A quién le toca. Si otra reserva acaba de quedarse a esa persona a esa hora, la siguiente.
  const orden = ordenDeReparto(libres, d.evento.reparto, reservasPorPersona(reservas, d.evento.id, ahora), deps.azar);
  const token = claveSecreta();
  let id: string | null = null;
  let elegido: CloserConHorario | null = null;
  for (const uno of orden) {
    const persona = d.equipo.find((c) => c.id === uno) ?? null;
    if (!persona) continue;
    const necesitaGoogle = !!deps.google && !!persona.calendario;
    const r = await deps.base.insertar({
      evento_id: d.evento.id,
      closer_id: uno,
      inicio: clave,
      fin: fin.toISOString(),
      margen_antes: d.evento.margen_antes,
      margen_despues: d.evento.margen_despues,
      nombre: limpio.nombre,
      email: limpio.email,
      telefono: limpio.telefono,
      zona: zonaValida(entrada.zona) ? entrada.zona : null,
      respuestas: limpio.respuestas,
      gestion_token: token,
      clave_envio: entrada.clave_envio ?? null,
      es_prueba: !!entrada.es_prueba,
      origen: entrada.origen ?? {},
      asignacion: necesitaGoogle ? "asignando" : "asignada",
      reagendada_de: antes?.id ?? null,
      liberar: antes?.id ?? null,
    });
    if (r.ok) {
      id = r.id;
      elegido = persona;
      break;
    }
    if (r.envio) {
      const ya = await deps.base.leer({ id: r.envio });
      if (ya) return confirmada(ya);
    }
    if (!r.repetida) return { ok: false, motivo: "error", detalle: "La base no aceptó la reserva" };
  }
  if (!id || !elegido) return { ok: false, motivo: "ocupada" };
  deps.cache?.olvidar("ocupado|");

  // 4. El evento en su Google Calendar.
  const gestion = enlaceGestion(enlacesDe(deps, d.ajustes), token);
  const filaParaGoogle = { inicio: clave, fin: fin.toISOString(), zona: entrada.zona ?? null, nombre: limpio.nombre, email: limpio.email, telefono: limpio.telefono, respuestas: limpio.respuestas };
  if (deps.google && elegido.calendario) {
    const google = deps.google;
    const calendario = elegido.calendario;
    try {
      let ev: { id: string; meet_url: string | null } | null = null;
      // Mismo calendario que la llamada de antes: se mueve su evento (la misma invitación y la misma sala).
      if (antes?.google_evento_id && antes.google_calendario === calendario && antes.closer_id === elegido.id) {
        try {
          // La descripción se rehace con la hora nueva: si no, el evento sigue diciendo «Tu llamada» a la hora de antes.
          await google.moverEvento(calendario, antes.google_evento_id, inicio, fin, d.evento.zona, d.evento.invitar_google, descripcionEvento(filaParaGoogle, d.evento, gestion));
          ev = { id: antes.google_evento_id, meet_url: antes.meet_url };
        } catch (e) {
          deps.log("[agenda] no se pudo mover el evento de antes: se crea otro", { reserva: id, e: motivoDe(e) });
        }
      }
      if (!ev) {
        ev = await google.crearEvento(calendario, {
          titulo: rellenar(d.evento.titulo_google, { evento: d.evento.nombre, nombre: limpio.nombre }).trim() || d.evento.nombre,
          descripcion: descripcionEvento(filaParaGoogle, d.evento, gestion),
          inicio,
          fin,
          zona: d.evento.zona,
          invitado: d.evento.invitar_google ? { email: limpio.email, nombre: limpio.nombre } : null,
          meet: conMeet(d.evento, elegido),
          lugar: lugarDelEvento(d.evento, elegido, limpio.telefono),
          avisar: d.evento.invitar_google,
          peticion: id,
        });
      }
      await deps.base.actualizar(id, { meet_url: ev.meet_url, google_evento_id: ev.id, google_calendario: calendario, asignacion: "asignada", asignacion_error: null });
      // Si Google tardó tanto que esta reserva se canceló mientras (la persona volvió a reservar), el evento sobra.
      const ahoraEs = await deps.base.leer({ id });
      if (ahoraEs?.reserva.estado === "cancelada") {
        await google.borrarEvento(calendario, ev.id, d.evento.invitar_google).catch((e: unknown) => deps.log("[agenda] no se pudo borrar el evento sobrante", { reserva: id, e: motivoDe(e) }));
        await deps.base.actualizar(id, { google_evento_id: null, google_calendario: null });
      }
    } catch (e) {
      // La reserva se queda, sin evento y marcada para que alguien la asigne. Guarda su persona, así ese sitio sigue
      // contado y no se reserva dos veces; en los correos sale «con el equipo».
      deps.log("[agenda] no se pudo crear el evento: la reserva queda sin_closer", { reserva: id, persona: elegido.id, motivo: motivoDe(e) });
      await deps.base.actualizar(id, { asignacion: "sin_closer", asignacion_error: motivoDe(e) });
    }
  }

  // La llamada de antes: si su evento no se movió, se borra de su calendario.
  if (antes?.google_evento_id && antes.google_calendario) {
    const nueva = await deps.base.leer({ id });
    if (nueva?.reserva.google_evento_id !== antes.google_evento_id && deps.google) {
      await deps.google
        .borrarEvento(antes.google_calendario, antes.google_evento_id, d.evento.invitar_google)
        .catch((e: unknown) => (yaNoEsta(e) ? undefined : deps.log("[agenda] no se pudo borrar el evento de antes", { reserva: antes.id, e: motivoDe(e) })));
    }
    await deps.base.actualizar(antes.id, { google_evento_id: null, google_calendario: null });
  }

  // Una persona, una llamada: sus otras reservas por venir de este evento se cancelan.
  if (d.evento.una_por_persona && !antes) await liberarOtras(deps, d, limpio.email, id);

  const hecha = await deps.base.leer({ id });
  if (!hecha) return { ok: false, motivo: "error", detalle: "La reserva no se encuentra después de guardarla" };
  // Otra reserva del mismo correo, más nueva, la ha cancelado mientras esta se hacía: la más reciente es la que vale.
  if (hecha.reserva.estado === "cancelada") return { ok: false, motivo: "otra_reserva" };

  // 5. Los correos. Al cambiar de hora, la persona de antes (si era otra) recibe el aviso de que esa llamada ya no es suya.
  await programarCorreos(deps, antes ? "cambiada" : "reservada", hecha.reserva, hecha.closer);
  if (antes && antes.asignacion === "asignada" && antes.closer_id && antes.closer_id !== hecha.reserva.closer_id) {
    await avisarCloserDeCancelacion(deps, antes, cambiar?.closer ?? null, "Cambió la llamada de hora y ahora la atiende otra persona.");
  }
  return confirmada(hecha);
}

/** La reserva confirmada que ve la página: con su persona del equipo solo si ya está en su calendario. */
function confirmada(c: ReservaConContexto): Confirmada {
  return { ok: true, reserva: c.reserva, evento: c.evento, closer: c.reserva.asignacion === "asignada" ? c.closer : null, token: c.reserva.gestion_token };
}

/** Solo el correo a la persona del equipo de que una llamada suya ya no es (la persona que reservó ya lo sabe). */
async function avisarCloserDeCancelacion(deps: Deps, r: Reserva, closer: Closer | null, motivo: string): Promise<void> {
  if (!r.closer_id || !closer?.avisar || !closer.email) return;
  try {
    await deps.base.encolar([
      { clave: `cancelacion_closer:${r.id}:${r.closer_id}`, plantilla: "cancelacion_closer", reserva_id: r.id, para: "closer", enviar_en: deps.ahora().toISOString(), datos: { motivo } },
    ]);
  } catch (e) {
    deps.log("[agenda] no se pudo programar el aviso a la persona del equipo", { reserva: r.id, e: motivoDe(e) });
  }
}

/** Cancela las otras reservas por venir de esa persona en ese evento, borra sus eventos y avisa a su persona del equipo. */
async function liberarOtras(deps: Deps, d: DatosAgenda, email: string, nueva: string): Promise<void> {
  try {
    const fuera = await deps.base.liberarOtras(d.evento.id, email, nueva);
    for (const o of fuera) {
      if (o.google_evento_id && o.google_calendario && deps.google) {
        await deps.google.borrarEvento(o.google_calendario, o.google_evento_id, d.evento.invitar_google).catch((e: unknown) => {
          if (!yaNoEsta(e)) deps.log("[agenda] no se pudo borrar el evento de una reserva liberada", { reserva: o.id, e: motivoDe(e) });
        });
      }
      const c = await deps.base.leer({ id: o.id });
      if (c && c.reserva.asignacion === "asignada") await avisarCloserDeCancelacion(deps, c.reserva, c.closer, "Reservó otra hora.");
    }
  } catch (e) {
    deps.log("[agenda] no se pudieron liberar las otras reservas", { email: "(oculto)", e: motivoDe(e) });
  }
}

// ───────────────────────── Gestionar: ver, cambiar y cancelar ─────────────────────────

/** Lo que ve la persona en la página de gestionar su llamada. Nada del equipo salvo el nombre de quien la atiende. */
export type VistaGestion = {
  estado: "reservada" | "cancelada" | "pasada";
  evento: EventoPublico;
  inicio: string;
  fin: string;
  zona: string | null;
  nombre: string;
  email: string;
  closer: string | null;
  enlace_videollamada: string | null;
  /** Se puede cambiar o cancelar hasta que empieza. */
  se_puede_cambiar: boolean;
};

export function vistaGestion(c: ReservaConContexto, ahora: Date): VistaGestion {
  const r = c.reserva;
  const pasada = Date.parse(r.inicio) <= ahora.getTime();
  const asignada = r.asignacion === "asignada";
  return {
    estado: r.estado === "cancelada" ? "cancelada" : pasada ? "pasada" : "reservada",
    evento: eventoPublico(c.evento),
    inicio: new Date(r.inicio).toISOString(),
    fin: new Date(r.fin).toISOString(),
    zona: r.zona,
    nombre: r.nombre,
    email: r.email,
    closer: asignada && c.closer ? c.closer.nombre : null,
    enlace_videollamada: r.meet_url ?? (asignada ? c.closer?.enlace_propio : null) ?? (c.evento.ubicacion === "enlace" ? c.evento.ubicacion_detalle || null : null),
    se_puede_cambiar: r.estado === "reservada" && !pasada,
  };
}

/** Cancela una reserva (desde la página de gestionar o desde el panel), borra su evento y programa los correos. */
export async function cancelar(deps: Deps, c: ReservaConContexto, quien: "persona" | "equipo", motivo?: string | null): Promise<{ ok: boolean; motivo?: string }> {
  const r = c.reserva;
  if (r.estado === "cancelada") return { ok: true };
  if (quien === "persona" && Date.parse(r.inicio) <= deps.ahora().getTime()) return { ok: false, motivo: "La llamada ya empezó." };
  const texto = motivo ? limpiarTexto(motivo, LIMITES.motivo) : null;
  const cambio = await deps.base.rpc("agenda_reserva_actualizar", {
    id: r.id,
    si_estado: "reservada",
    campos: { estado: "cancelada", cancelada_por: quien, motivo_cancelacion: texto },
  });
  if (!(cambio as { ok?: boolean } | null)?.ok) return { ok: true };
  deps.cache?.olvidar("ocupado|");
  if (r.google_evento_id && r.google_calendario && deps.google) {
    try {
      await deps.google.borrarEvento(r.google_calendario, r.google_evento_id, c.evento.invitar_google);
      await deps.base.actualizar(r.id, { google_evento_id: null, google_calendario: null });
    } catch (e) {
      if (yaNoEsta(e)) await deps.base.actualizar(r.id, { google_evento_id: null, google_calendario: null });
      else deps.log("[agenda] no se pudo borrar el evento de la reserva cancelada", { reserva: r.id, e: motivoDe(e) });
    }
  }
  await programarCorreos(deps, "cancelada", { ...r, estado: "cancelada", motivo_cancelacion: texto }, c.closer, texto);
  return { ok: true };
}

// ───────────────────────── El panel: dejar Google como dice la base ─────────────────────────

export type ResultadoEvento = { hecho: "nada" | "borrado" | "creado" | "movido" | "sin_calendario" | "error"; meet_url?: string | null; error?: string };

/**
 * Deja el evento de Google de una reserva como dice la base, después de un cambio en el panel (asignarla a una persona,
 * cambiarla de hora, cancelarla). Cancelada: se borra su evento. Viva y por venir: si su evento no está en el calendario
 * de su persona, se crea ahí uno nuevo y después se borra el de antes (si crear falla, el de antes se queda). Las que ya
 * pasaron no se tocan.
 */
export async function ponerAlDiaEvento(deps: Deps, c: ReservaConContexto): Promise<ResultadoEvento> {
  const r = c.reserva;
  const google = deps.google;
  const actualizar = (campos: Parameters<BaseAgenda["actualizar"]>[1]) => deps.base.actualizar(r.id, campos);
  const borrarDeAntes = async () => {
    if (!google || !r.google_evento_id || !r.google_calendario) return;
    await google.borrarEvento(r.google_calendario, r.google_evento_id, c.evento.invitar_google).catch((e: unknown) => {
      if (!yaNoEsta(e)) throw e;
    });
  };
  if (r.estado === "cancelada") {
    if (!r.google_evento_id) return { hecho: "nada" };
    try {
      await borrarDeAntes();
    } catch (e) {
      return { hecho: "error", error: motivoDe(e) };
    }
    await actualizar({ google_evento_id: null, google_calendario: null });
    return { hecho: "borrado" };
  }
  if (Date.parse(r.inicio) <= deps.ahora().getTime()) {
    // Una llamada que ya pasó no se toca en Google, pero tampoco se queda en «asignando» para siempre.
    if (r.asignacion === "asignando") await actualizar({ asignacion: c.closer ? "asignada" : "sin_closer", asignacion_error: c.closer ? null : "Sin persona del equipo" });
    return { hecho: "nada" };
  }
  const closer = c.closer;
  if (!closer) {
    // Sin persona, el evento de la de antes ya no tiene sitio: se borra de su calendario.
    if (r.google_evento_id) {
      try {
        await borrarDeAntes();
        await actualizar({ google_evento_id: null, google_calendario: null, meet_url: null });
      } catch (e) {
        deps.log("[agenda] no se pudo borrar el evento de la persona quitada", { reserva: r.id, e: motivoDe(e) });
      }
    }
    if (r.asignacion !== "sin_closer") await actualizar({ asignacion: "sin_closer", asignacion_error: "Sin persona del equipo" });
    return { hecho: "sin_calendario", error: "Sin persona del equipo" };
  }
  if (!google || !closer.calendario) {
    // Sin Google (o esa persona no usa Google Calendar): la reserva es suya sin evento.
    await borrarDeAntes().catch(() => undefined);
    await actualizar({ asignacion: "asignada", asignacion_error: null, google_evento_id: null, google_calendario: null, meet_url: null });
    return { hecho: "nada" };
  }
  const inicio = new Date(r.inicio);
  const fin = new Date(r.fin);
  if (r.google_evento_id && r.google_calendario === closer.calendario) {
    try {
      const enGoogle = await google.inicioEvento(closer.calendario, r.google_evento_id);
      if (enGoogle === inicio.getTime()) {
        if (r.asignacion !== "asignada") await actualizar({ asignacion: "asignada", asignacion_error: null });
        return { hecho: "nada" };
      }
      if (enGoogle !== null) {
        await google.moverEvento(closer.calendario, r.google_evento_id, inicio, fin, c.evento.zona, c.evento.invitar_google, descripcionEvento(r, c.evento, enlaceGestion(enlacesDe(deps, c.ajustes), r.gestion_token)));
        await actualizar({ asignacion: "asignada", asignacion_error: null });
        return { hecho: "movido" };
      }
    } catch (e) {
      return { hecho: "error", error: motivoDe(e) };
    }
  }
  try {
    const ev = await google.crearEvento(closer.calendario, {
      titulo: rellenar(c.evento.titulo_google, { evento: c.evento.nombre, nombre: r.nombre }).trim() || c.evento.nombre,
      descripcion: descripcionEvento(r, c.evento, enlaceGestion(enlacesDe(deps, c.ajustes), r.gestion_token)),
      inicio,
      fin,
      zona: c.evento.zona,
      invitado: c.evento.invitar_google ? { email: r.email, nombre: r.nombre } : null,
      meet: conMeet(c.evento, closer),
      lugar: lugarDelEvento(c.evento, closer, r.telefono),
      avisar: c.evento.invitar_google,
      // Un id nuevo: el de la reserva ya lo tiene (o lo tuvo) el evento de antes.
      peticion: `${r.id}${deps.ahora().getTime().toString(16)}`,
    });
    const deAntes = r.google_evento_id !== ev.id || r.google_calendario !== closer.calendario;
    await actualizar({ meet_url: ev.meet_url, google_evento_id: ev.id, google_calendario: closer.calendario, asignacion: "asignada", asignacion_error: null });
    if (deAntes) await borrarDeAntes().catch((e: unknown) => deps.log("[agenda] no se pudo borrar el evento de antes", { reserva: r.id, e: motivoDe(e) }));
    return { hecho: "creado", meet_url: ev.meet_url };
  } catch (e) {
    deps.log("[agenda] no se pudo crear el evento al asignar", { reserva: r.id, motivo: motivoDe(e) });
    await actualizar({ asignacion: "sin_closer", asignacion_error: motivoDe(e) });
    return { hecho: "error", error: motivoDe(e) };
  }
}

// ───────────────────────── El panel: comprobar los calendarios ─────────────────────────

export type Comprobacion = {
  conectado: boolean;
  forma: "oauth" | "lovable" | null;
  error: string | null;
  personas: { closer_id: string; nombre: string; calendario: string; ok: boolean; mira: string[]; error: string | null }[];
  calendarios: { id: string; nombre: string; acceso: string; principal: boolean; de: string | null }[];
};

/** Para cada persona del equipo, si Google deja leer y escribir su calendario; y los calendarios de la cuenta conectada. */
export async function comprobarCalendarios(
  google: GoogleCalendar | null,
  forma: "oauth" | "lovable" | null,
  personas: Pick<Closer, "id" | "nombre" | "calendario" | "calendarios_extra" | "mirar_todos">[],
  ahora: Date,
): Promise<Comprobacion> {
  const deEquipo = personas.map((p) => p.calendario).filter((c): c is string => !!c);
  if (!google) {
    return {
      conectado: false,
      forma: null,
      error: "Google Calendar no está conectado: faltan los secretos (docs/03-google-calendar.md).",
      personas: personas.map((p) => ({ closer_id: p.id, nombre: p.nombre, calendario: p.calendario ?? "", ok: false, mira: [], error: "Sin Google" })),
      calendarios: [],
    };
  }
  const m = await mirarOcupado(google, personas, deEquipo, ahora, new Date(ahora.getTime() + DIA));
  const mira = calendariosQueMiran(
    personas.filter((p): p is typeof p & { calendario: string } => !!p.calendario).map((p) => ({ closer_id: p.id, calendario: p.calendario, calendarios_extra: p.calendarios_extra, mirar_todos: p.mirar_todos })),
    m.lista,
    deEquipo,
  );
  const deQuien = new Map(personas.filter((p) => p.calendario).map((p) => [p.calendario!.toLowerCase(), p.nombre]));
  return {
    conectado: m.fallo === null,
    forma,
    error: m.fallo,
    personas: personas.map((p) => {
      const error = p.calendario ? (m.fallo ?? m.sinLeer.get(p.id) ?? null) : "Sin calendario: solo cuenta su horario y no se crean eventos.";
      return { closer_id: p.id, nombre: p.nombre, calendario: p.calendario ?? "", ok: !!p.calendario && error === null, mira: mira.get(p.id) ?? [], error };
    }),
    calendarios: (m.lista ?? []).map((e) => ({ id: e.id, nombre: e.summary ?? "", acceso: e.accessRole ?? "", principal: e.primary === true, de: deQuien.get(e.id.toLowerCase()) ?? null })),
  };
}
