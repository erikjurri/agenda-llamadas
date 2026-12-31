// Reservar, cambiar de hora y cancelar: qué horas se ofrecen y a quién le toca cada reserva. La base y Google llegan como
// dependencias, así todo se prueba con dobles (pruebas/reservar.test.ts) y con 50 reservas a la vez (pruebas/carga.test.ts).
//
// El recorrido de una reserva:
//   1. Sin Google: quién puede a esa hora por su horario, sus reservas y su máximo del día.
//   2. Solo a esos se les mira Google en ese momento (sin lo guardado), con los márgenes del evento: lo ocupado y, si las
//      horas salen del calendario, que su hueco siga abierto. En ese modo, si Google no contesta no se reserva.
//   3. Se elige a una persona libre (al azar o la que menos llamadas tiene) y se guarda la reserva con ella. La base no
//      deja dos llamadas de la misma persona que se pisen: si otra reserva se la acaba de quedar, se prueba con la siguiente.
//   4. Se crea el evento en su Google Calendar, con Google Meet y la invitación. Si Google falla o tarda, la reserva se queda,
//      marcada «sin_closer», y la cola la termina sola (terminarPendientes).
//   5. Se programan los correos.
import type { BaseAgenda, FilaCorreo, ReservaAMedias, ReservaConContexto } from "./base.ts";
import { lineaTuLlamada } from "./calendario.ts";
import { CacheAgenda, type ComoLeer, VIDA_CACHE } from "./cache.ts";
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
  tramosDe,
} from "./disponibilidad.ts";
import { abreHueco, type AvisoHueco, avisosDeHuecos, type EventoHueco, unirTramos } from "./huecos.ts";
import { calendariosQueMiran, type EntradaLista, type GoogleCalendar, type HuecosLeidos, puedeCrearEventos } from "./google.ts";
import { claveDiaEn, DIA, HORA, MAX_DIAS_VISTA, MINUTO, zonaValida } from "./tiempo.ts";
import { type Ajustes, type Closer, type CloserConHorario, type DatosAgenda, type Evento, eventoPublico, type EventoPublico, type Reserva } from "./tipos.ts";
import { correoValido, falloDelTelefono, LIMITES, limpiarTexto, lineasRespuestas, nombreValido, sinDirecciones, telefonoCompleto, validarRespuestas, claveSecreta } from "./validar.ts";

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
  /** Lo que puede terminar después de contestar (seguir, de entorno.ts). */
  despues?: (tarea: Promise<unknown>) => void;
};

/** Los enlaces de los correos y del evento: la web y la ruta de los ajustes, y las funciones. */
export const enlacesDe = (deps: Pick<Deps, "funciones" | "web">, ajustes: Pick<Ajustes, "web" | "ruta_reservar">): Enlaces => ({
  web: ajustes.web || deps.web || "",
  ruta_reservar: ajustes.ruta_reservar || "/reservar",
  funciones: deps.funciones,
});

export const motivoDe = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, 500);

/**
 * Lo que se espera a Google, en milisegundos. Mientras una persona está delante de la pantalla, todo junto queda por debajo de los 25
 * segundos que espera la página: lo que Google no conteste a tiempo lo termina la cola.
 */
export const PLAZO = { mirar: 6_000, crear: 6_000, borrar: 3_000, panel: 12_000, cola: 15_000 };

/** Si Google tarda más que esto en decir lo ocupado y se sabe lo de hace un rato, la página enseña las horas con eso y no hace esperar. */
const PACIENCIA = 1_500;

/** Las mismas piezas, con un tiempo máximo para todo lo que se le pida a Google desde ahora. */
export const conPlazo = (deps: Deps, ms: number): Deps => (deps.google?.conPlazo ? { ...deps, google: deps.google.conPlazo(ms) } : deps);

/** Un evento que ya no está (borrado antes, o nunca llegó): borrarlo otra vez no es un fallo. */
const yaNoEsta = (e: unknown): boolean => {
  const estado = (e as { estado?: number | null } | null)?.estado;
  return estado === 404 || estado === 410;
};

/**
 * El horario de una persona, como lo pide el cálculo de las horas. Si su zona guardada no existe, usa la del evento: una zona
 * mala no tumba las horas de todos. Con `abiertos`, sus horas salen de esos huecos de su calendario y no de la semana.
 */
export const horarioDe = (c: CloserConHorario, zonaEvento?: string, abiertos?: Tramo[]): Horario => ({
  closer_id: c.id,
  zona: zonaValida(c.zona) || !zonaEvento ? c.zona : zonaEvento,
  semana: c.semana,
  fechas: c.fechas,
  tope_dia: c.tope_dia,
  ...(abiertos ? { abiertos } : {}),
});

/** El nombre del evento que abre hueco, o null si las horas salen del horario que se escribe en el panel. */
export const nombreDeHueco = (a: Pick<Ajustes, "huecos_por" | "nombre_hueco">): string | null => (a.huecos_por === "calendario" ? a.nombre_hueco : null);

// ───────────────────────── Los días que se ofrecen ─────────────────────────

/** Mientras quepan estas llamadas más en los días de un evento, no se abre ninguno de los siguientes. */
export const LLAMADAS_LIBRES = 6;

/** El evento con todos los días a los que puede llegar: los suyos o, si puede abrir más, los de `dias_vista_max`. */
export const conSusDias = (e: Evento): Evento => ((e.dias_vista_max ?? 0) > e.dias_vista ? { ...e, dias_vista: e.dias_vista_max! } : e);

/**
 * Las horas que se enseñan: las de los días del evento y, si en ellos ya caben menos de LLAMADAS_LIBRES llamadas, los días siguientes,
 * de uno en uno y enteros, hasta que vuelven a caber. `libres` llega con todos los días de conSusDias().
 */
export function diasQueSeAbren(evento: Evento, ahora: Date, libres: ReadonlyMap<string, string[]>): ReadonlyMap<string, string[]> {
  if (conSusDias(evento) === evento) return libres;
  const horas = [...libres.keys()].sort();
  const suyos = ahora.getTime() + evento.dias_vista * DIA;
  const dura = (evento.minutos + evento.margen_antes + evento.margen_despues) * MINUTO;
  const dia = claveDiaEn(zonaValida(evento.zona) ? evento.zona : "Europe/Madrid");
  let caben = 0;
  let hasta = -Infinity;
  // Las 10:30 y las 11:00 de una llamada de 45 minutos son dos horas en la página y una sola llamada.
  const sumar = (h: string) => {
    if (Date.parse(h) < hasta) return;
    caben += libres.get(h)!.length;
    hasta = Date.parse(h) + dura;
  };
  let i = 0;
  for (; i < horas.length && Date.parse(horas[i]!) < suyos; i++) sumar(horas[i]!);
  if (caben < LLAMADAS_LIBRES) {
    let abierto = "";
    for (; i < horas.length; i++) {
      const d = dia(Date.parse(horas[i]!));
      if (d !== abierto && abierto && caben >= LLAMADAS_LIBRES) break;
      abierto = d;
      sumar(horas[i]!);
    }
  }
  return new Map(horas.slice(0, i).map((h) => [h, libres.get(h)!]));
}

// ───────────────────────── Lo ocupado de Google ─────────────────────────

type Ocupados = Awaited<ReturnType<GoogleCalendar["ocupado"]>>;

/** Con qué nombre se guarda lo ocupado de los días de un evento, y cuándo valen eso y la lista de calendarios sin preguntar. */
type Guardado = { clave: string; ocupado: ComoLeer<Ocupados>; lista: ComoLeer<EntradaLista[]> };

export type Ocupacion = {
  ocupado: Map<string, Tramo[]>;
  /** Los eventos de cada persona que se llaman, o casi, como el hueco. Vacío si las horas salen del horario del panel. */
  huecos: Map<string, EventoHueco[]>;
  /** Personas con un calendario que Google no deja leer, o que no deja crear eventos: no reciben reservas. */
  sinLeer: Map<string, string>;
  lista: EntradaLista[] | null;
  /**
   * Google no contesta. Con el horario del panel se reparte solo por él y las reservas quedan «sin_closer»; si las horas
   * salen del calendario, no se ofrece ni se confirma ninguna.
   */
  fallo: string | null;
  /** Google no contesta y vale lo que se leyó hace un rato: por qué. */
  de_antes?: string;
};

/**
 * Lo ocupado de cada persona en Google entre dos momentos. Nunca lanza: los fallos vuelven en `fallo` y `sinLeer`. Las
 * personas sin calendario no se miran (la agenda solo cuenta su horario y sus reservas). Con `guardado`, vale lo que se leyó hace poco, en
 * este servidor o en otro, y si Google no contesta, lo último que se sepa: así no se reserva encima de una cita que ya se sabía. Sin él,
 * se pregunta en el momento.
 *
 * Con `nombreHueco`, las horas salen del calendario de cada persona: se leen también sus huecos, quien no tiene calendario no
 * recibe reservas y sin Google no hay horas.
 */
export async function mirarOcupado(
  google: GoogleCalendar | null,
  personas: Pick<Closer, "id" | "calendario" | "calendarios_extra" | "mirar_todos">[],
  calendariosEquipo: string[],
  desde: Date,
  hasta: Date,
  opciones: { cache?: CacheAgenda | undefined; guardado?: Guardado | undefined; nombreHueco?: string | null } = {},
): Promise<Ocupacion> {
  const vacia: Ocupacion = { ocupado: new Map(), huecos: new Map(), sinLeer: new Map(), lista: null, fallo: null };
  const conCalendario = personas.filter((p): p is typeof p & { calendario: string } => !!p.calendario);
  const { cache, nombreHueco } = opciones;
  const guardado = cache ? opciones.guardado : undefined;
  if (nombreHueco) {
    if (!google) return { ...vacia, fallo: "Google Calendar no está conectado" };
    for (const p of personas) if (!p.calendario) vacia.sinLeer.set(p.id, "sin calendario de Google puesto en su ficha");
  }
  if (!google || conCalendario.length === 0) return vacia;
  // Los huecos se piden a la vez que lo ocupado, para no hacer esperar dos veces.
  const enCamino = nombreHueco ? leerHuecos(google, conCalendario.map((p) => p.calendario), nombreHueco, desde, hasta, cache, guardado?.clave) : null;
  const pidiendoLista: Promise<{ lista: EntradaLista[] | null; fallo: string | null }> = (
    cache
      ? cache.leer("lista", guardado?.lista ?? { vida: VIDA_CACHE.lista, caido: VIDA_CACHE.caido }, () => google.lista()).then((r) => r.valor)
      : google.lista()
  ).then(
    (lista) => ({ lista, fallo: null }),
    (e: unknown) => ({ lista: null, fallo: motivoDe(e) }),
  );
  // Qué calendarios se miran solo depende de la lista si alguien mira todos los suyos. Si no, las dos preguntas van a la vez.
  const conLista = conCalendario.some((p) => p.mirar_todos) ? (await pidiendoLista).lista : null;
  const porPersona = calendariosQueMiran(
    conCalendario.map((p) => ({ closer_id: p.id, calendario: p.calendario, calendarios_extra: p.calendarios_extra, mirar_todos: p.mirar_todos })),
    conLista,
    calendariosEquipo,
  );
  const ids = [...new Set([...porPersona.values()].flat())].sort();
  let leido: Ocupados;
  let de_antes: string | undefined;
  try {
    const preguntar = () => google.ocupado(ids, desde, hasta);
    const r: { valor: Ocupados; de_antes?: string } =
      cache && guardado
        ? await cache.leer(
            `ocupado|${guardado.clave}|${ids.join(",")}`,
            nombreHueco
              ? { vida: VIDA_CACHE.ocupado, caido: VIDA_CACHE.huecosViejos }
              : { ...guardado.ocupado, sirve: (g) => ids.every((id) => g.has(id) || g.has(id.toLowerCase())) },
            preguntar,
          )
        : { valor: await preguntar() };
    leido = r.valor;
    de_antes = r.de_antes;
  } catch (e) {
    const { lista, fallo } = await pidiendoLista;
    return { ...vacia, lista, fallo: [fallo, motivoDe(e)].filter(Boolean).join(" · ") };
  }
  const { lista } = await pidiendoLista;
  const ocupado = new Map<string, Tramo[]>();
  const huecos = new Map<string, EventoHueco[]>();
  const sinLeer = new Map<string, string>(vacia.sinLeer);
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
  if (enCamino) {
    const leidos = await enCamino;
    let pasajero: string | null = null;
    for (const p of conCalendario) {
      const r = leidos.get(p.calendario)!;
      if (r.error === null) huecos.set(p.id, r.eventos);
      else if (!sinLeer.has(p.id)) {
        sinLeer.set(p.id, `${p.calendario}: ${r.error}`);
        if (r.pasajero) pasajero = r.error;
      }
    }
    // Si unos calendarios se leen y otros no, se ofrecen las horas de los que sí. Si no se lee ninguno porque Google anda mal,
    // no es que no haya horas: es que ahora no se pueden mirar.
    if (pasajero && conCalendario.every((p) => sinLeer.has(p.id))) return { ...vacia, lista, fallo: pasajero };
  }
  return { ocupado, huecos, sinLeer, lista, fallo: null, ...(de_antes === undefined ? {} : { de_antes }) };
}

/**
 * Los huecos de cada calendario. Nunca lanza: cada uno trae su `error`. Se guardan igual que lo ocupado (la clave empieza
 * igual, así se olvidan a la vez) y por calendario, para que el fallo de uno no tire lo bueno de los demás.
 */
async function leerHuecos(
  google: GoogleCalendar,
  calendarios: string[],
  nombre: string,
  desde: Date,
  hasta: Date,
  cache: CacheAgenda | undefined,
  claveOcupado: string | undefined,
): Promise<Map<string, HuecosLeidos>> {
  const ids = [...new Set(calendarios)];
  const fallido = (e: unknown): HuecosLeidos => ({ eventos: [], error: motivoDe(e), pasajero: true });
  if (!cache || !claveOcupado) {
    try {
      return await google.huecos(ids, desde, hasta, nombre);
    } catch (e) {
      return new Map(ids.map((id) => [id, fallido(e)]));
    }
  }
  const uno = async (id: string): Promise<[string, HuecosLeidos]> => {
    try {
      const r = await cache.pedir(`ocupado|huecos|${claveOcupado}|${nombre}|${id}`, VIDA_CACHE.ocupado, VIDA_CACHE.huecosViejos, async () => {
        const leido = (await google.huecos([id], desde, hasta, nombre)).get(id)!;
        // Un fallo pasajero no se guarda: se lanza, y así vale lo último bueno de los 2 minutos de antes.
        if (leido.pasajero) throw new Error(leido.error ?? "Google no contesta");
        return leido;
      });
      return [id, r];
    } catch (e) {
      return [id, fallido(e)];
    }
  };
  return new Map(await Promise.all(ids.map(uno)));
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
  /** «sin_calendario»: las horas salen de Google Calendar y ahora no contesta. No es que no haya horas. */
  | { ok: false; motivo: "no_existe" | "cerrado" | "sin_calendario"; evento?: EventoPublico };

/** Las horas que se ofrecen, agrupadas por día de la zona del evento. Sin datos del equipo ni de nadie. */
export async function horasLibres(deps: Deps, slug: string, opciones: { sinCache?: boolean; cambiar?: Reserva | null } = {}): Promise<Horas> {
  const d = await deps.base.datos(slug);
  if (!d) return { ok: false, motivo: "no_existe" };
  const suya = opciones.cambiar ?? null;
  if (!d.evento.activo && !suya) return { ok: false, motivo: "cerrado", evento: eventoPublico(d.evento) };
  const ahora = deps.ahora();
  const nombreHueco = nombreDeHueco(d.ajustes);
  const evento = conSusDias(d.evento);
  recordarLeido(deps, d);
  const m = await mirarOcupado(conPlazo(deps, PLAZO.mirar).google, d.equipo, d.calendarios_equipo, ...diasQueSeMiran(evento, ahora), {
    cache: opciones.sinCache ? undefined : deps.cache,
    guardado: guardadoDe(deps, evento, d.version, { vida: VIDA_CACHE.ocupado, siPreguntaOtro: VIDA_CACHE.ocupadoViejo, paciencia: PACIENCIA }),
    nombreHueco,
  });
  if (m.fallo && nombreHueco) {
    deps.log("[agenda] Google no contesta: sin el calendario no se ofrece ninguna hora", m.fallo);
    return { ok: false, motivo: "sin_calendario", evento: eventoPublico(d.evento) };
  }
  if (m.fallo) deps.log("[agenda] Google no contesta: las horas salen solo por horario", m.fallo);
  if (m.de_antes) deps.log("[agenda] Google no contesta: las horas salen con lo ocupado de hace un rato", m.de_antes);
  for (const [persona, motivo] of m.sinLeer) deps.log("[agenda] calendario sin leer: esa persona no recibe reservas", { persona, motivo });
  const equipo = d.equipo.filter((c) => !m.sinLeer.has(c.id)).map((c) => horarioDe(c, d.evento.zona, nombreHueco ? (m.huecos.get(c.id) ?? []).filter(abreHueco) : undefined));
  // En un cambio de hora, la llamada que se cambia no ocupa.
  const ocupado = new Map(m.ocupado);
  if (suya?.closer_id && ocupado.has(suya.closer_id)) ocupado.set(suya.closer_id, restarTramo(ocupado.get(suya.closer_id)!, { inicio: Date.parse(suya.inicio), fin: Date.parse(suya.fin) }));
  const libres = diasQueSeAbren(d.evento, ahora, libresPorHora(evento, ahora, equipo, ocupado, suya ? d.reservas.filter((r) => r.id !== suya.id) : d.reservas));
  return { ok: true, evento: eventoPublico(d.evento), dias: porDias(libres, zonaValida(d.evento.zona) ? d.evento.zona : "Europe/Madrid") };
}

/** Desde cuándo y hasta cuándo se le pregunta a Google por los días que ofrece un evento. */
const diasQueSeMiran = (evento: Pick<Evento, "dias_vista">, ahora: Date): [Date, Date] => [
  new Date(ahora.getTime() - HORA),
  new Date(ahora.getTime() + (Math.min(MAX_DIAS_VISTA, evento.dias_vista) + 1) * DIA),
];

/**
 * Cómo se guarda lo ocupado de los días de un evento. El nombre lleva la versión de la base: si se libera una hora, lo de antes deja de valer
 * en todos los servidores a la vez. Lo que lee uno queda en la base para los demás, y cuando caduca pregunta uno solo entre todos.
 */
function guardadoDe(deps: Deps, evento: Pick<Evento, "id" | "dias_vista">, version: DatosAgenda["version"], tiempos: Pick<ComoLeer<Ocupados>, "vida" | "siPreguntaOtro" | "paciencia">): Guardado {
  const clave = `${evento.id}:${evento.dias_vista}:${version ?? ""}`;
  const meToca = (que: string) => async () => (await deps.base.contador(`google:${que}`, 3)) === 1;
  const dejar = (que: string, nombre: string, datos: unknown) => {
    const guardar = deps.base
      .guardarLeido({ que, clave: nombre, en: deps.ahora().toISOString(), datos })
      .catch((e: unknown) => deps.log("[agenda] lo leído de Google no se pudo dejar en la base", motivoDe(e)));
    deps.despues?.(guardar);
  };
  return {
    clave,
    ocupado: {
      ...tiempos,
      prefijo: `ocupado|${evento.id}:${evento.dias_vista}:`,
      viejo: VIDA_CACHE.ocupadoViejo,
      caido: VIDA_CACHE.caido,
      meToca: meToca(clave),
      alLeer: (nombre, valor) => dejar(evento.id, nombre, [...valor]),
    },
    lista: {
      vida: VIDA_CACHE.lista,
      siPreguntaOtro: VIDA_CACHE.caido,
      paciencia: PACIENCIA,
      viejo: VIDA_CACHE.caido,
      caido: VIDA_CACHE.caido,
      meToca: meToca("lista"),
      alLeer: (nombre, valor) => dejar(nombre, nombre, valor),
    },
  };
}

/**
 * Vuelve a leer lo ocupado de los días de un evento y lo deja en la base, haya o no visitas. Lo hace la cola, y así, si Google falla luego, se
 * sabe lo de hace unos minutos. Con los huecos del calendario no sirve: ahí sin Google no hay horas.
 */
export async function refrescarOcupado(deps: Deps, slug: string): Promise<void> {
  const d = await deps.base.datos(slug);
  if (!d?.evento.activo || !deps.cache || nombreDeHueco(d.ajustes)) return;
  const evento = conSusDias(d.evento);
  recordarLeido(deps, d);
  await mirarOcupado(conPlazo(deps, PLAZO.cola).google, d.equipo, d.calendarios_equipo, ...diasQueSeMiran(evento, deps.ahora()), {
    cache: deps.cache,
    guardado: guardadoDe(deps, evento, d.version, { vida: VIDA_CACHE.ocupado }),
  });
}

/** Lo que ya leyó de Google otro servidor. Esta copia puede acabar de arrancar, sin nada en la memoria. */
function recordarLeido(deps: Deps, d: DatosAgenda): void {
  for (const l of d.leido ?? []) deps.cache?.sembrar(l.clave, l.clave === "lista" ? l.datos : new Map(l.datos as [string, unknown][]), Date.parse(l.en));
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
  | { ok: false; motivo: "no_existe" | "cerrado" | "ocupada" | "datos" | "no_se_puede_cambiar" | "demasiadas" | "otra_reserva" | "sin_calendario" | "error"; errores?: Record<string, string>; detalle?: string };

/** Comprueba lo que escribió la persona. Devuelve la fila limpia o los errores por campo. */
export function comprobarDatos(evento: Evento, e: EntradaReserva, cambio?: { telefono: string | null }): { ok: true; nombre: string; email: string; telefono: string | null; respuestas: Record<string, string | string[]> } | { ok: false; errores: Record<string, string> } {
  const errores: Record<string, string> = {};
  const nombre = limpiarTexto(e.nombre ?? "", LIMITES.nombre);
  if (!cambio && !nombreValido(nombre)) errores["nombre"] = "Escribe tu nombre.";
  const email = (e.email ?? "").trim().toLowerCase();
  if (!correoValido(email)) errores["email"] = "Revisa el correo: ahí te llega la confirmación.";
  let telefono: string | null = null;
  const numero = (e.numero ?? "").trim();
  const prefijo = (e.prefijo ?? "").trim();
  if (evento.telefono !== "no" && (numero || evento.telefono === "obligatorio")) {
    const fallo = falloDelTelefono(prefijo, numero);
    if (fallo) errores["telefono"] = fallo;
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

/** El texto del evento de Google: la hora en la zona de quien reserva, sus datos, sus respuestas y el enlace para cambiar. En el panel y en el correo del equipo, lo que escribió sale entero. */
export function descripcionEvento(r: Pick<Reserva, "inicio" | "fin" | "zona" | "nombre" | "email" | "telefono" | "respuestas">, evento: Evento, gestion: string | null): string {
  const zona = zonaValida(r.zona) ? r.zona : evento.zona;
  return [
    // Google enseña la hora en la zona de quien organiza: la primera línea, en la de la persona.
    lineaTuLlamada(r.inicio, r.fin, zona),
    "",
    `Nombre: ${sinDirecciones(r.nombre)}`,
    `Correo: ${r.email}`,
    r.telefono ? `Teléfono: ${r.telefono}` : "",
    ...lineasRespuestas(evento.preguntas, r.respuestas ?? {}).map(sinDirecciones),
    gestion ? `\nCambiar de hora o cancelar: ${gestion}` : "",
  ]
    .filter((l, i) => l !== "" || i === 1)
    .join("\n");
}

/** Lo mismo, para una reserva que ya está en la base. */
export const descripcionDe = (deps: Pick<Deps, "funciones" | "web">, c: Pick<ReservaConContexto, "reserva" | "evento" | "ajustes">): string =>
  descripcionEvento(c.reserva, c.evento, enlaceGestion(enlacesDe(deps, c.ajustes), c.reserva.gestion_token));

/** Dónde es la llamada, para el campo «lugar» del evento cuando no hay Meet. */
function lugarDelEvento(evento: Evento, closer: Closer, telefono: string | null): string | null {
  if (closer.enlace_propio) return closer.enlace_propio;
  if (evento.ubicacion === "enlace" || evento.ubicacion === "presencial") return evento.ubicacion_detalle || null;
  if (evento.ubicacion === "telefono") return telefono ? `Llamada al ${telefono}` : "Llamada de teléfono";
  return null;
}

/** ¿Se crea sala de Google Meet? Solo si el evento es de Meet y la persona del equipo no tiene su propio enlace. */
const conMeet = (evento: Evento, closer: Closer): boolean => evento.ubicacion === "meet" && !closer.enlace_propio;

/** Lo que se le dice a quien tenía una llamada que ha cambiado de hora y de persona. */
const OTRA_PERSONA = "Cambió la llamada de hora y ahora la atiende otra persona.";

/**
 * Borra de Google un evento que ya no hace falta. Si Google falla o no está conectado, lo apunta para que la cola lo borre
 * después. Nunca lanza. Devuelve false solo si tampoco se pudo apuntar: entonces la reserva tiene que conservar su id.
 */
async function borrarSuEvento(deps: Deps, r: Pick<Reserva, "id" | "inicio">, calendario: string, evento: string, avisar: boolean): Promise<boolean> {
  let motivo = "Google no está conectado";
  if (deps.google) {
    try {
      await deps.google.borrarEvento(calendario, evento, avisar);
      return true;
    } catch (e) {
      if (yaNoEsta(e)) return true;
      motivo = motivoDe(e);
    }
  }
  deps.log("[agenda] no se pudo borrar un evento de Google: se vuelve a intentar en unos minutos", { reserva: r.id, e: motivo });
  try {
    await deps.base.apuntarSobrante({ calendario, evento_google: evento, avisar, reserva_id: r.id, inicio: r.inicio });
    return true;
  } catch (e) {
    deps.log("[agenda] no se pudo apuntar el evento por borrar", { reserva: r.id, e: motivoDe(e) });
    return false;
  }
}

/** Una reserva cancelada suelta su evento: se borra de Google y se le quita el id. Nunca lanza: lo que falle lo termina la cola. */
async function soltarEvento(deps: Deps, r: Pick<Reserva, "id" | "inicio" | "google_calendario" | "google_evento_id">, avisar: boolean): Promise<void> {
  if (!r.google_evento_id || !r.google_calendario) return;
  if (!(await borrarSuEvento(deps, r, r.google_calendario, r.google_evento_id, avisar))) return;
  await deps.base
    .actualizar(r.id, { google_evento_id: null, google_calendario: null })
    .catch((e: unknown) => deps.log("[agenda] no se pudo quitar el evento de la reserva", { reserva: r.id, e: motivoDe(e) }));
}

type DetalleSuceso = {
  motivo?: string | null;
  /** En un cambio de hora, la reserva como estaba. */
  antes?: Pick<Reserva, "inicio" | "closer_id" | "asignacion"> | null;
  /** En un cambio hecho en el panel, lo que lo distingue de los demás cambios de la misma reserva. */
  marca?: string | null;
};

/** Los correos de un suceso, listos para la cola. `r` es la reserva como queda. */
export function filasDeCorreo(deps: Pick<Deps, "ahora">, suceso: Suceso, r: Reserva, closer: Closer | null, mas: DetalleSuceso = {}): FilaCorreo[] {
  const conPersona = r.asignacion === "asignada" ? r.closer_id : null;
  return correosDeSuceso(suceso, { ...r, closer_id: conPersona }, deps.ahora(), {
    closerAvisa: !!closer && closer.avisar && !!closer.email,
    motivo: mas.motivo ?? null,
    marca: mas.marca ?? null,
    mismaPersona: !!conPersona && mas.antes?.asignacion === "asignada" && mas.antes.closer_id === conPersona,
  }).map((c) => ({
    clave: c.clave,
    plantilla: c.plantilla,
    reserva_id: c.reserva_id,
    para: c.para,
    enviar_en: c.enviar_en,
    datos: { inicio_programado: r.inicio, closer_programado: conPersona, motivo: c.motivo ?? null, antes: mas.antes?.inicio ?? null },
  }));
}

/** Programa los correos de un suceso. Nunca lanza: si la cola falla, la reserva ya está hecha y se apunta en el registro. */
export async function programarCorreos(deps: Deps, suceso: Suceso, r: Reserva, closer: Closer | null, mas: DetalleSuceso = {}): Promise<void> {
  try {
    await deps.base.encolar(filasDeCorreo(deps, suceso, r, closer, mas));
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
  if (!d.evento.activo && !cambiar) return { ok: false, motivo: "cerrado" };
  const ahora = deps.ahora();

  // El mismo envío dos veces: la reserva que ya se hizo.
  if (entrada.clave_envio) {
    const ya = await deps.base.leer({ clave_envio: entrada.clave_envio });
    if (ya) return deEseEnvio(deps, ya);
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

  // 1. Sin Google: quién puede a esa hora. Si las horas salen del calendario, todavía no se sabe quién tiene hueco: aquí solo
  // se descarta a quien ya tiene otra llamada o ha llegado a su máximo.
  const nombreHueco = nombreDeHueco(d.ajustes);
  const llamada: Tramo = { inicio: inicio.getTime(), fin: fin.getTime() };
  // Vale cualquiera de los días que se pueden abrir: la página pudo enseñar uno de los de más y, entre medias, liberarse otra hora.
  const reglas = conSusDias(d.evento);
  let horarios = d.equipo.map((c) => horarioDe(c, d.evento.zona, nombreHueco ? [llamada] : undefined));
  const posibles = new Set(libresPorHora(reglas, ahora, horarios, new Map(), reservas).get(clave) ?? []);
  if (posibles.size === 0) return { ok: false, motivo: "ocupada" };

  // 2. Google. Con el horario del panel, vale lo leído hace unos segundos y las que reservan a la vez comparten la pregunta. Si las horas salen
  // de los huecos del calendario, se mira en el momento y solo de esas personas.
  recordarLeido(deps, d);
  const margen = (d.evento.margen_antes + d.evento.margen_despues + 60) * MINUTO;
  const m = nombreHueco
    ? await mirarOcupado(
        conPlazo(deps, PLAZO.mirar).google,
        d.equipo.filter((c) => posibles.has(c.id)),
        d.calendarios_equipo,
        new Date(inicio.getTime() - margen),
        new Date(fin.getTime() + margen),
        { cache: deps.cache, nombreHueco },
      )
    : await mirarOcupado(conPlazo(deps, PLAZO.mirar).google, d.equipo, d.calendarios_equipo, ...diasQueSeMiran(reglas, ahora), {
        cache: deps.cache,
        guardado: guardadoDe(deps, reglas, d.version, { vida: VIDA_CACHE.ocupadoAlReservar, siPreguntaOtro: VIDA_CACHE.ocupado }),
      });
  if (m.fallo && nombreHueco) {
    deps.log("[agenda] Google no contesta al reservar: no se confirma sin mirar el calendario", m.fallo);
    return { ok: false, motivo: "sin_calendario" };
  }
  if (m.fallo) deps.log("[agenda] Google no contesta al reservar: se reparte por horario", m.fallo);
  if (m.de_antes) deps.log("[agenda] Google no contesta al reservar: vale lo ocupado de hace un rato", m.de_antes);
  if (nombreHueco) {
    // La llamada tiene que caber entera en un hueco que siga abierto ahora mismo. Si su dueña movió el evento después de que
    // se abriera la página y la hora elegida todavía cabe, vale.
    horarios = d.equipo.map((c) => {
      const abiertos = unirTramos((m.huecos.get(c.id) ?? []).filter(abreHueco));
      return horarioDe(c, d.evento.zona, abiertos.some((a) => a.inicio <= llamada.inicio && llamada.fin <= a.fin) ? [llamada] : []);
    });
  }
  if (antes?.closer_id && m.ocupado.has(antes.closer_id)) {
    m.ocupado.set(antes.closer_id, restarTramo(m.ocupado.get(antes.closer_id) ?? [], { inicio: Date.parse(antes.inicio), fin: Date.parse(antes.fin) }));
  }
  const candidatos = horarios.filter((h) => posibles.has(h.closer_id) && !m.sinLeer.has(h.closer_id));
  const libres = libresPorHora(reglas, ahora, candidatos, m.ocupado, reservas).get(clave) ?? [];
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
      if (ya) return deEseEnvio(deps, ya);
    }
    if (!r.repetida) return { ok: false, motivo: "error", detalle: "La base no aceptó la reserva" };
  }
  if (!id || !elegido) return { ok: false, motivo: "ocupada" };
  // Lo guardado de Google sigue valiendo: la reserva nueva ya se lee de la base. Con cien reservas seguidas, olvidarlo en cada una sería
  // preguntarle a Google cien veces.

  // 4. El evento en su Google Calendar.
  const gestion = enlaceGestion(enlacesDe(deps, d.ajustes), token);
  const filaParaGoogle = { inicio: clave, fin: fin.toISOString(), zona: entrada.zona ?? null, nombre: limpio.nombre, email: limpio.email, telefono: limpio.telefono, respuestas: limpio.respuestas };
  const conPrisa = conPlazo(deps, PLAZO.crear);
  if (conPrisa.google && elegido.calendario) {
    const google = conPrisa.google;
    const calendario = elegido.calendario;
    const esta = { id, inicio: clave };
    let ev: { id: string; meet_url: string | null } | null = null;
    try {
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
          titulo: rellenar(d.evento.titulo_google, { evento: d.evento.nombre, nombre: sinDirecciones(limpio.nombre) }).trim() || d.evento.nombre,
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
    } catch (e) {
      // La reserva se queda, sin evento y marcada para que alguien la asigne. Guarda su persona, así ese sitio sigue
      // contado y no se reserva dos veces; en los correos sale «con el equipo».
      deps.log("[agenda] no se pudo crear el evento: la reserva queda sin_closer", { reserva: id, persona: elegido.id, motivo: motivoDe(e) });
      // El evento se creó y lo que falló fue guardarlo: no puede quedarse suelto en el calendario.
      if (ev) await borrarSuEvento(conPlazo(deps, PLAZO.borrar), esta, calendario, ev.id, d.evento.invitar_google);
      ev = null;
      await deps.base.actualizar(id, { asignacion: "sin_closer", asignacion_error: motivoDe(e), google_evento_id: null, google_calendario: null, meet_url: null });
    }
    // Si Google tardó tanto que esta reserva se canceló mientras (la persona volvió a reservar), el evento sobra.
    if (ev && (await deps.base.leer({ id }))?.reserva.estado === "cancelada") {
      await soltarEvento(conPlazo(deps, PLAZO.borrar), { ...esta, google_evento_id: ev.id, google_calendario: calendario }, d.evento.invitar_google);
    }
  }

  // La llamada de antes: si su evento no se movió, se borra de su calendario.
  if (antes?.google_evento_id && antes.google_calendario) {
    const nueva = await deps.base.leer({ id });
    if (nueva?.reserva.google_evento_id === antes.google_evento_id) await deps.base.actualizar(antes.id, { google_evento_id: null, google_calendario: null });
    else await soltarEvento(conPlazo(deps, PLAZO.borrar), antes, d.evento.invitar_google);
  }

  // Una persona, una llamada: sus otras reservas por venir de este evento se cancelan.
  const quitadas = !d.evento.una_por_persona || (await liberarOtras(conPlazo(deps, PLAZO.borrar), d.evento, limpio.email, id));
  // La hora de antes vuelve a estar libre.
  if (antes) deps.cache?.olvidar("ocupado|");

  const hecha = await deps.base.leer({ id });
  if (!hecha) return { ok: false, motivo: "error", detalle: "La reserva no se encuentra después de guardarla" };
  // Otra reserva del mismo correo, más nueva, la ha cancelado mientras esta se hacía: la más reciente es la que vale.
  if (hecha.reserva.estado === "cancelada") return { ok: false, motivo: "otra_reserva" };

  // 5. Los correos. Al cambiar de hora, la persona de antes (si era otra) recibe el aviso de que esa llamada ya no es suya.
  // Si la base falló al quitar las otras, sus correos se dejan sin programar: la cola retoma las dos cosas.
  if (!quitadas) return confirmada(hecha);
  await programarCorreos(deps, antes ? "cambiada" : "reservada", hecha.reserva, hecha.closer, { antes });
  if (antes && antes.asignacion === "asignada" && antes.closer_id && antes.closer_id !== hecha.reserva.closer_id) {
    await avisarCloserDeCancelacion(deps, antes, cambiar?.closer ?? null, OTRA_PERSONA);
  }
  return confirmada(hecha);
}

/** La reserva confirmada que ve la página: con su persona del equipo solo si ya está en su calendario. */
function confirmada(c: ReservaConContexto): Confirmada {
  return { ok: true, reserva: c.reserva, evento: c.evento, closer: c.reserva.asignacion === "asignada" ? c.closer : null, token: c.reserva.gestion_token };
}

/**
 * El mismo envío que llega otra vez (la respuesta de la primera se perdió) recibe la llamada que se hizo con él. Si después se
 * cambió de hora, la que vale ahora; si se canceló, no se le confirma una llamada que ya no existe.
 */
async function deEseEnvio(deps: Deps, ya: ReservaConContexto): Promise<ResultadoReserva> {
  let c = ya;
  // Por su clave de gestión se llega a la última de la cadena de cambios de hora.
  if (c.reserva.estado === "cancelada" && c.reserva.cancelada_por === "cambio_de_hora") c = (await deps.base.leer({ token: c.reserva.gestion_token })) ?? c;
  if (c.reserva.estado !== "cancelada") return confirmada(c);
  return { ok: false, motivo: c.reserva.cancelada_por === "nueva_reserva" ? "otra_reserva" : "ocupada" };
}

/** Un correo a una persona del equipo por un cambio hecho en el panel. `marca` lo distingue de otros cambios de esa reserva. */
export async function encolarCloser(
  deps: Deps,
  plantilla: "aviso_closer" | "cancelacion_closer",
  reserva: string,
  closer: Closer,
  inicio: string,
  marca: string,
  mas: { motivo?: string; siFalta?: boolean } = {},
): Promise<void> {
  if (!closer.avisar || !closer.email) return;
  await deps.base.encolar([
    {
      clave: `${plantilla}:${reserva}:${closer.id}:${Date.parse(inicio)}:${marca}`,
      plantilla,
      reserva_id: reserva,
      para: "closer",
      enviar_en: deps.ahora().toISOString(),
      datos: { inicio_programado: plantilla === "aviso_closer" ? inicio : null, closer_programado: plantilla === "aviso_closer" ? closer.id : null, motivo: mas.motivo ?? null, closer_id: closer.id },
      ...(mas.siFalta ? { si_falta: true } : {}),
    },
  ]);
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
export async function liberarOtras(deps: Deps, evento: Pick<Evento, "id" | "invitar_google">, email: string, nueva: string): Promise<boolean> {
  try {
    const fuera = await deps.base.liberarOtras(evento.id, email, nueva);
    for (const o of fuera) {
      await soltarEvento(deps, o, evento.invitar_google);
      const c = await deps.base.leer({ id: o.id });
      if (c && c.reserva.asignacion === "asignada") await avisarCloserDeCancelacion(deps, c.reserva, c.closer, "Reservó otra hora.");
    }
    return true;
  } catch (e) {
    deps.log("[agenda] no se pudieron liberar las otras reservas", { email: "(oculto)", e: motivoDe(e) });
    return false;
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
  /** Está cancelada porque después reservó otra hora: la que vale es esa otra. */
  hay_otra: boolean;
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
    hay_otra: r.estado === "cancelada" && r.cancelada_por === "nueva_reserva",
  };
}

/** Cancela una reserva (desde la página de gestionar o desde el panel), borra su evento y programa los correos. */
export async function cancelar(deps: Deps, c: ReservaConContexto, quien: "persona" | "equipo", motivo?: string | null): Promise<{ ok: boolean; motivo?: string }> {
  const r = c.reserva;
  if (r.estado === "cancelada") return { ok: true };
  if (quien === "persona" && Date.parse(r.inicio) <= deps.ahora().getTime()) return { ok: false, motivo: "no_se_puede_cambiar" };
  const texto = motivo ? limpiarTexto(motivo, LIMITES.motivo) : null;
  // Los correos se guardan con la cancelación: aunque el servidor se corte justo después, los dos lados se enteran.
  const correos = filasDeCorreo(deps, "cancelada", { ...r, estado: "cancelada", motivo_cancelacion: texto, asignacion: r.google_evento_id ? "asignada" : r.asignacion }, c.closer, { motivo: texto });
  if (!(await deps.base.cambiarSi(r.id, { estado: "cancelada", cancelada_por: quien, motivo_cancelacion: texto }, { si_estado: "reservada" }, correos))) return { ok: true };
  await soltarEvento(conPlazo(deps, PLAZO.borrar), r, c.evento.invitar_google);
  // Después de borrar su evento: si se olvidara antes, la siguiente visita volvería a guardar la hora como ocupada.
  deps.cache?.olvidar("ocupado|");
  return { ok: true };
}

// ───────────────────────── El panel: dejar Google como dice la base ─────────────────────────

export type ResultadoEvento = { hecho: "nada" | "borrado" | "creado" | "movido" | "sin_calendario" | "error"; meet_url?: string | null; error?: string };

/**
 * Deja el evento de Google de una reserva como dice la base, después de un cambio en el panel (asignarla a una persona,
 * cambiarla de hora, cancelarla). Cancelada: se borra su evento. Viva y por venir: si su evento no está en el calendario
 * de su persona, se crea ahí uno nuevo y después se borra el de antes (si crear falla, el de antes se queda). Las que ya
 * pasaron no se tocan. Con `retomar`, la reserva se quedó a medias: si su evento llegó a crearse, se usa ese.
 */
export async function ponerAlDiaEvento(deps: Deps, c: ReservaConContexto, opciones: { retomar?: boolean } = {}): Promise<ResultadoEvento> {
  const r = c.reserva;
  const google = deps.google;
  const actualizar = (campos: Parameters<BaseAgenda["actualizar"]>[1]) => deps.base.actualizar(r.id, campos);
  /** Quita el evento que tenía hasta ahora. False solo si ni se ha borrado ni se ha podido apuntar para después. */
  const quitarElDeAntes = async (): Promise<boolean> =>
    !r.google_evento_id || !r.google_calendario || (await borrarSuEvento(deps, r, r.google_calendario, r.google_evento_id, c.evento.invitar_google));
  const SIN_EVENTO = { google_evento_id: null, google_calendario: null };
  if (r.estado === "cancelada") {
    if (!r.google_evento_id) return { hecho: "nada" };
    if (!(await quitarElDeAntes())) return { hecho: "error", error: "No se ha podido borrar el evento de Google Calendar." };
    await actualizar(SIN_EVENTO);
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
    if (r.google_evento_id && (await quitarElDeAntes())) await actualizar({ ...SIN_EVENTO, meet_url: null });
    if (r.asignacion !== "sin_closer") await actualizar({ asignacion: "sin_closer", asignacion_error: "Sin persona del equipo" });
    return { hecho: "sin_calendario", error: "Sin persona del equipo" };
  }
  if (!google || !closer.calendario) {
    // Sin Google (o esa persona no usa Google Calendar): la reserva es suya sin evento.
    const quitado = await quitarElDeAntes();
    await actualizar({ asignacion: "asignada", asignacion_error: null, meet_url: null, ...(quitado ? SIN_EVENTO : {}) });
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
        await google.moverEvento(closer.calendario, r.google_evento_id, inicio, fin, c.evento.zona, c.evento.invitar_google, descripcionDe(deps, c));
        await actualizar({ asignacion: "asignada", asignacion_error: null });
        return { hecho: "movido" };
      }
    } catch (e) {
      return { hecho: "error", error: motivoDe(e) };
    }
  }
  const calendario = closer.calendario;
  const crear = (peticion: string) =>
    google.crearEvento(calendario, {
      titulo: rellenar(c.evento.titulo_google, { evento: c.evento.nombre, nombre: sinDirecciones(r.nombre) }).trim() || c.evento.nombre,
      descripcion: descripcionDe(deps, c),
      inicio,
      fin,
      zona: c.evento.zona,
      invitado: c.evento.invitar_google ? { email: r.email, nombre: r.nombre } : null,
      meet: conMeet(c.evento, closer),
      lugar: lugarDelEvento(c.evento, closer, r.telefono),
      avisar: c.evento.invitar_google,
      peticion,
    });
  // Un id nuevo: el de la reserva ya lo tiene (o lo tuvo) el evento de antes.
  const nueva = `${r.id}${deps.ahora().getTime().toString(16)}`;
  try {
    // Al retomarla, primero con el id de la reserva: si su evento se creó antes del corte, Google devuelve ese y no hay dos. Si
    // ese evento ya se borró, Google responde 409 y se crea otro.
    const ev =
      !r.google_evento_id
        ? await crear(r.id).catch((e: unknown) => {
            if ((e as { estado?: number | null } | null)?.estado === 409) return crear(nueva);
            throw e;
          })
        : await crear(nueva);
    const deAntes = r.google_evento_id !== ev.id || r.google_calendario !== closer.calendario;
    await actualizar({ meet_url: ev.meet_url, google_evento_id: ev.id, google_calendario: closer.calendario, asignacion: "asignada", asignacion_error: null });
    if (deAntes) await quitarElDeAntes();
    return { hecho: "creado", meet_url: ev.meet_url };
  } catch (e) {
    deps.log("[agenda] no se pudo crear el evento al asignar", { reserva: r.id, motivo: motivoDe(e) });
    await actualizar({ asignacion: "sin_closer", asignacion_error: motivoDe(e) });
    return { hecho: "error", error: motivoDe(e) };
  }
}

// ───────────────────────── Lo que se quedó a medias ─────────────────────────

export type InformePendientes = { eventos_borrados: number; eventos_por_borrar: number; reservas_retomadas: number; reservas_por_retomar: number };

/**
 * Termina lo que un fallo de Google o un corte del servidor dejó a medias: borra los eventos que sobran, crea los que faltan, recoge
 * los enlaces de Meet que tardaron en estar y programa los correos que no llegaron a programarse. Lo llama la cola. `hasta`: el momento
 * (ms) en que deja de empezar cosas nuevas.
 */
export async function terminarPendientes(deps: Deps, hasta = Infinity): Promise<InformePendientes> {
  const informe: InformePendientes = { eventos_borrados: 0, eventos_por_borrar: 0, reservas_retomadas: 0, reservas_por_retomar: 0 };
  if (deps.google) {
    const x = await porTandas((n) => deps.base.tomarSobrantes(n), hasta, async (e) => {
      try {
        await conPlazo(deps, PLAZO.cola)
          .google!.borrarEvento(e.calendario, e.evento_google, e.avisar)
          .catch((x: unknown) => {
            if (!yaNoEsta(x)) throw x;
          });
        await deps.base.sobranteBorrado(e.calendario, e.evento_google);
        return true;
      } catch (x) {
        deps.log("[agenda] un evento que sobra sigue sin poder borrarse", { reserva: e.reserva_id, e: motivoDe(x) });
        return false;
      }
    });
    informe.eventos_borrados = x.bien;
    informe.eventos_por_borrar = x.mal;
  }
  const y = await porTandas((n) => deps.base.tomarAMedias(n), hasta, async (c) => {
    try {
      return await retomar(conPlazo(deps, PLAZO.cola), c);
    } catch (e) {
      deps.log("[agenda] no se pudo terminar una reserva a medias", { reserva: c.reserva.id, falta: c.falta, e: motivoDe(e) });
      return false;
    }
  });
  informe.reservas_retomadas = y.bien;
  informe.reservas_por_retomar = y.mal;
  if (informe.eventos_borrados || informe.reservas_retomadas) deps.cache?.olvidar("ocupado|");
  return informe;
}

/**
 * Hace de tres en tres lo que toca, hasta que no queda nada, se acaba el tiempo o no sale ninguno de los tres. Lo que se toma ya tiene su
 * siguiente intento apuntado para más tarde, así que con Google caído no se toma más de lo que se va a probar.
 */
async function porTandas<T>(tomar: (n: number) => Promise<T[]>, hasta: number, hacer: (x: T) => Promise<boolean>): Promise<{ bien: number; mal: number }> {
  const salen = { bien: 0, mal: 0 };
  while (Date.now() < hasta) {
    const tanda = await tomar(TANDA);
    const antes = salen.bien;
    for (const x of tanda) {
      if (Date.now() >= hasta) break;
      if (await hacer(x)) salen.bien += 1;
      else salen.mal += 1;
    }
    if (tanda.length < TANDA || salen.bien === antes) break;
  }
  return salen;
}
const TANDA = 3;

/** Acaba una reserva a medias: su evento, su enlace, las otras llamadas de esa persona y sus correos. false: todavía le falta algo. */
async function retomar(deps: Deps, c: ReservaAMedias): Promise<boolean> {
  const r = c.reserva;
  if (c.falta === "evento") await ponerAlDiaEvento(deps, c, { retomar: true });
  if (Date.parse(r.inicio) <= deps.ahora().getTime()) return true;
  if (c.falta === "enlace") {
    const meet_url = (await deps.google?.salaDe?.(r.google_calendario!, r.google_evento_id!)) ?? null;
    if (!meet_url) return false;
    await deps.base.actualizar(r.id, { meet_url });
  }
  if (c.evento.una_por_persona && c.sin_correos && !(await liberarOtras(deps, c.evento, r.email, r.id))) return false;
  const hecha = await deps.base.leer({ id: r.id });
  if (!hecha || hecha.reserva.estado !== "reservada" || hecha.reserva.asignacion === "asignando") return true;
  const asignada = hecha.reserva.asignacion === "asignada";
  if (c.sin_correos) {
    const antes = r.reagendada_de ? await deps.base.leer({ id: r.reagendada_de }) : null;
    await programarCorreos(deps, antes ? "cambiada" : "reservada", hecha.reserva, hecha.closer, { antes: antes?.reserva ?? null });
    if (antes && antes.reserva.asignacion === "asignada" && antes.reserva.closer_id !== hecha.reserva.closer_id) {
      await avisarCloserDeCancelacion(deps, antes.reserva, antes.closer, OTRA_PERSONA);
    }
    return asignada;
  }
  // Quien reservó ya tiene sus correos programados. A su persona del equipo le falta el aviso si su evento no estaba.
  if (c.falta === "evento" && asignada && hecha.closer) await encolarCloser(deps, "aviso_closer", r.id, hecha.closer, hecha.reserva.inicio, "retomada", { siFalta: true });
  if (hecha.reserva.meet_url && hecha.reserva.meet_url !== r.meet_url) await mandarEnlace(deps, hecha.reserva, c.avisada_sin_enlace);
  return asignada;
}

/** La llamada ya tiene su enlace: sale la confirmación que lo esperaba o, si salió sin él, un correo con el enlace. */
async function mandarEnlace(deps: Deps, r: Reserva, avisada: boolean): Promise<void> {
  if (!avisada) return deps.base.liberarCorreos(r.id);
  await deps.base.encolar([
    { clave: `enlace:${r.id}:${r.google_evento_id ?? ""}`, plantilla: "enlace", reserva_id: r.id, para: "persona", enviar_en: deps.ahora().toISOString(), datos: { inicio_programado: r.inicio } },
  ]);
}

// ───────────────────────── El panel: comprobar los calendarios ─────────────────────────

export type PersonaComprobada = {
  closer_id: string;
  nombre: string;
  calendario: string;
  ok: boolean;
  mira: string[];
  error: string | null;
  /** Sus próximos huecos abiertos (los que se tocan, juntos), los 12 primeros. */
  huecos: { inicio: string; fin: string }[];
  /** Cuántos huecos tiene en total en los días que se ofrecen. */
  total_huecos: number;
  /** Lo que Google da por ocupado dentro de esos huecos: quita horas aunque el hueco esté bien. */
  ocupado_en_huecos: { inicio: string; fin: string }[];
  /** Los eventos que creyó que abrían hueco y no lo abren, con su arreglo. */
  avisos: AvisoHueco[];
};

export type Comprobacion = {
  conectado: boolean;
  forma: "oauth" | "lovable" | null;
  error: string | null;
  /** Cómo se llama el evento que abre hueco. null: las horas salen del horario del panel. */
  nombre_hueco: string | null;
  /** Cuántos días hacia delante se han mirado. */
  dias: number;
  personas: PersonaComprobada[];
  calendarios: { id: string; nombre: string; acceso: string; principal: boolean; de: string | null }[];
};

/** Cuántos días mira el panel si nadie tiene todavía una llamada activa. */
const DIAS_PANEL = 30;

/**
 * Para cada persona del equipo: si Google deja leer y escribir su calendario, qué huecos tiene abiertos y qué eventos suyos
 * no abren hueco y por qué. También, los calendarios de la cuenta conectada. Siempre en el momento, sin lo guardado.
 */
export async function comprobarCalendarios(
  google: GoogleCalendar | null,
  forma: "oauth" | "lovable" | null,
  personas: (Pick<Closer, "id" | "nombre" | "calendario" | "calendarios_extra" | "mirar_todos"> & Partial<Pick<CloserConHorario, "zona" | "semana" | "fechas">>)[],
  ahora: Date,
  opciones: {
    nombreHueco?: string | null;
    /** Los eventos de la agenda con quién los atiende: de ahí salen los días que se miran y la llamada más corta de cada una. */
    eventos?: { activo: boolean; minutos: number; dias_vista: number; closers: string[] }[];
    /** Los calendarios de todo el equipo, si `personas` es solo una parte. */
    calendariosEquipo?: string[];
  } = {},
): Promise<Comprobacion> {
  const nombreHueco = opciones.nombreHueco ?? null;
  const activos = (opciones.eventos ?? []).filter((e) => e.activo && e.closers.some((id) => personas.some((p) => p.id === id)));
  const enVista = activos.length ? Math.max(...activos.map((e) => e.dias_vista)) : DIAS_PANEL;
  // Con el horario del panel basta con el próximo mes para ver qué eventos tapan las franjas.
  const dias = Math.min(nombreHueco ? MAX_DIAS_VISTA : DIAS_PANEL, enVista);
  const hasta = ahora.getTime() + dias * DIA;
  const deEquipo = opciones.calendariosEquipo ?? personas.map((p) => p.calendario).filter((c): c is string => !!c);
  const sinNada = { huecos: [], total_huecos: 0, ocupado_en_huecos: [], avisos: [] };
  if (!google) {
    return {
      conectado: false,
      forma: null,
      error: nombreHueco ? "Google Calendar no está conectado: hasta que se conecte no se ofrece ninguna hora (docs/03-google-calendar.md)." : "Google Calendar no está conectado: faltan los secretos (docs/03-google-calendar.md).",
      nombre_hueco: nombreHueco,
      dias,
      personas: personas.map((p) => ({ closer_id: p.id, nombre: p.nombre, calendario: p.calendario ?? "", ok: false, mira: [], error: "Sin Google", ...sinNada })),
      calendarios: [],
    };
  }
  const m = await mirarOcupado(google, personas, deEquipo, ahora, new Date(hasta), { nombreHueco });
  const mira = calendariosQueMiran(
    personas.filter((p): p is typeof p & { calendario: string } => !!p.calendario).map((p) => ({ closer_id: p.id, calendario: p.calendario, calendarios_extra: p.calendarios_extra, mirar_todos: p.mirar_todos })),
    m.lista,
    deEquipo,
  );
  const deQuien = new Map(personas.filter((p) => p.calendario).map((p) => [p.calendario!.toLowerCase(), p.nombre]));
  const sinCalendario = nombreHueco
    ? "Falta poner su calendario de Google: hasta entonces no recibe llamadas."
    : "Sin calendario: solo cuenta su horario y no se crean eventos.";
  return {
    conectado: m.fallo === null,
    forma,
    error: m.fallo,
    nombre_hueco: nombreHueco,
    dias,
    personas: personas.map((p) => {
      const error = p.calendario ? (m.fallo ?? m.sinLeer.get(p.id) ?? null) : sinCalendario;
      const eventos = m.huecos.get(p.id) ?? [];
      const duraciones = activos.filter((e) => e.closers.includes(p.id)).map((e) => e.minutos);
      // Un hueco en el que no cabe su llamada más corta no se cuenta: sale solo con su aviso.
      const cabe = duraciones.length ? Math.min(...duraciones) * MINUTO : 0;
      // Lo que abre horas: los eventos «Libre» de su calendario o, con el horario del panel, sus franjas.
      const franjas = nombreHueco
        ? unirTramos(eventos.filter(abreHueco))
        : p.semana
          ? tramosDe(horarioDe(p as CloserConHorario), ahora.getTime(), hasta).filter((t) => t.inicio < hasta)
          : [];
      const abiertos = franjas.filter((t) => t.fin > ahora.getTime() && t.fin - t.inicio >= cabe);
      // Lo que Google da por ocupado dentro de sus huecos: es lo que quita horas aunque el hueco esté bien.
      const tapan = unirTramos((m.ocupado.get(p.id) ?? []).filter((t) => abiertos.some((a) => t.inicio < a.fin && a.inicio < t.fin)));
      return {
        closer_id: p.id,
        nombre: p.nombre,
        calendario: p.calendario ?? "",
        ok: !!p.calendario && error === null,
        mira: mira.get(p.id) ?? [],
        error,
        huecos: abiertos.slice(0, 12).map((t) => ({ inicio: new Date(t.inicio).toISOString(), fin: new Date(t.fin).toISOString() })),
        total_huecos: abiertos.length,
        ocupado_en_huecos: tapan.slice(0, 12).map((t) => ({ inicio: new Date(t.inicio).toISOString(), fin: new Date(t.fin).toISOString() })),
        avisos: nombreHueco ? avisosDeHuecos(eventos, nombreHueco, duraciones.length ? Math.min(...duraciones) : null, ahora.getTime()) : [],
      };
    }),
    calendarios: (m.lista ?? []).map((e) => ({ id: e.id, nombre: e.summary ?? "", acceso: e.accessRole ?? "", principal: e.primary === true, de: deQuien.get(e.id.toLowerCase()) ?? null })),
  };
}
