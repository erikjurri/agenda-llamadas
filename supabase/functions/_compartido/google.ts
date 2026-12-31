// Google Calendar: la única puerta de la agenda a Google. Solo en el servidor.
//
// Hay UNA cuenta de Google conectada (la del negocio). Cada persona del equipo le comparte su calendario con el permiso
// «Hacer cambios en eventos»; así la agenda lee lo que tiene ocupado y crea en su calendario el evento con Google Meet y
// la invitación a quien reserva. Dos formas de conectarse (docs/03-google-calendar.md):
//   · OAuth propio: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET y GOOGLE_REFRESH_TOKEN (npm run token-google lo saca).
//   · La pasarela de conectores de Lovable: LOVABLE_API_KEY y GOOGLE_CALENDAR_API_KEY (proyectos de Lovable Cloud).

import { type EventoHueco, parecidoAlHueco } from "./huecos.ts";

export type EntradaLista = { id: string; summary?: string; primary?: boolean; accessRole?: string };

export class ErrorGoogle extends Error {
  /** Lo que pide Google que se espere antes de reintentar (Retry-After), en milisegundos. */
  tras?: number;
  constructor(
    message: string,
    readonly estado: number | null = null,
    /** El motivo con el que contesta Google: rateLimitExceeded, quotaExceeded, forbidden, invalid_grant… */
    readonly razon: string | null = null,
  ) {
    super(message);
    this.name = "ErrorGoogle";
  }
}

export type EventoNuevo = {
  titulo: string;
  descripcion: string;
  inicio: Date;
  fin: Date;
  zona: string;
  invitado: { email: string; nombre: string } | null;
  /** «meet»: se crea la sala de Google Meet. Si no, `lugar` (un enlace propio, una dirección o «por teléfono»). */
  meet: boolean;
  lugar?: string | null;
  /** Que Google mande la invitación y los cambios a quien reserva. */
  avisar: boolean;
  /** El id de la reserva: el evento lleva un id sacado de él, así un reintento nunca crea dos eventos ni dos salas. */
  peticion: string;
};

export type HuecosLeidos = { eventos: EventoHueco[]; error: string | null; pasajero: boolean };

/** Un evento que se ha tocado en Google Calendar: movido, borrado o contestado por quien estaba invitado. */
export type EventoTocado = {
  id: string;
  borrado: boolean;
  /** En milisegundos. null: lo han pasado a «todo el día» o Google no lo dice. */
  inicio: number | null;
  fin: number | null;
  /** Cuándo se tocó, en milisegundos. null: Google no lo dice. */
  tocado: number | null;
  /** Lo que ha contestado cada persona invitada: accepted, declined, tentative o needsAction. */
  invitados: { email: string; respuesta: string }[];
};

export interface GoogleCalendar {
  /** Los calendarios de la cuenta conectada. */
  lista(): Promise<EntradaLista[]>;
  /** Lo ocupado de cada calendario entre dos momentos. Un calendario que no se puede leer trae `error`. */
  ocupado(ids: string[], desde: Date, hasta: Date): Promise<Map<string, { tramos: { inicio: number; fin: number }[]; error: string | null }>>;
  /**
   * Los eventos de cada calendario que se llaman, o casi, como el hueco (`nombre`). De los demás no vuelve nada. Un
   * calendario que no se puede leer trae `error`; `pasajero` dice si es un fallo de Google que se arregla solo.
   */
  huecos(ids: string[], desde: Date, hasta: Date, nombre: string): Promise<Map<string, HuecosLeidos>>;
  /**
   * Todos los eventos de un calendario entre dos momentos, solo con lo que hace falta para saber por qué un hueco sale
   * ocupado. Lo usa la comprobación con la clave de la cola; el Google de mentira de las pruebas no lo tiene.
   */
  eventosEntre?(id: string, desde: Date, hasta: Date): Promise<{ titulo: string; libre: boolean; tipo: string; estado: string; inicio: string; fin: string }[]>;
  /** Crea el evento (con su Google Meet si se pide) y la invitación. */
  crearEvento(calendario: string, e: EventoNuevo): Promise<{ id: string; meet_url: string | null }>;
  /** Borra el evento. Google avisa a los invitados salvo con `avisar` en false. */
  borrarEvento(calendario: string, id: string, avisar?: boolean): Promise<void>;
  /** La hora de inicio de un evento (ms), o null si ya no está o está cancelado. */
  inicioEvento(calendario: string, id: string): Promise<number | null>;
  /** Cambia de hora un evento (y, si se da, su descripción: lleva los enlaces de gestión); Google avisa a los invitados. */
  moverEvento(calendario: string, id: string, inicio: Date, fin: Date, zona: string, avisar?: boolean, descripcion?: string): Promise<void>;
  /** El enlace de Google Meet de un evento que se quedó sin él: el que ya tenga o, si no tiene sala, una nueva. null: todavía no está. */
  salaDe?(calendario: string, id: string): Promise<string | null>;
  /** Los eventos de un calendario que se han tocado desde un momento, también los borrados. */
  cambios?(calendario: string, desde: Date): Promise<EventoTocado[]>;
  /**
   * El mismo Google con un tiempo máximo para todo lo que se le pida desde ahora, reintentos incluidos. Mientras una persona espera
   * delante de la pantalla, lo que Google no conteste a tiempo lo termina después la cola.
   */
  conPlazo?(ms: number): GoogleCalendar;
}

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** Cómo llega cada petición a Google: la dirección base y las cabeceras (que pueden necesitar un token que caduca). */
export interface Transporte {
  base: string;
  cabeceras(): Promise<Record<string, string>>;
  /** Se llama si Google contesta 401: el token se renueva en la siguiente petición. */
  olvidarToken?(): void;
  nombre: "oauth" | "lovable";
}

export const API_GOOGLE = "https://www.googleapis.com/calendar/v3";
export const PASARELA_LOVABLE = "https://connector-gateway.lovable.dev/google_calendar/calendar/v3";
export const TOKEN_GOOGLE = "https://oauth2.googleapis.com/token";

/** OAuth propio: cambia el refresh token por un token de acceso y lo guarda hasta un minuto antes de que caduque. */
export function transporteOAuth(
  credenciales: { clientId: string; clientSecret: string; refreshToken: string },
  pedir: Fetch = (u, i) => fetch(u, i),
  reloj: () => number = () => Date.now(),
): Transporte {
  let token: { valor: string; caduca: number } | null = null;
  let enCamino: Promise<string> | null = null;
  /** Un fallo suelto de Google al dar el permiso se vuelve a intentar una vez. */
  const renovar = (): Promise<string> => pedirToken().catch((e: unknown) => (reintentable(e) ? pedirToken() : Promise.reject(e)));
  async function pedirToken(): Promise<string> {
    const cuerpo = new URLSearchParams({
      client_id: credenciales.clientId,
      client_secret: credenciales.clientSecret,
      refresh_token: credenciales.refreshToken,
      grant_type: "refresh_token",
    });
    const corte = new AbortController();
    const fin = setTimeout(() => corte.abort(), ESPERA_GOOGLE.tiempo);
    let r: Response;
    try {
      r = await pedir(TOKEN_GOOGLE, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: cuerpo.toString(), signal: corte.signal });
    } catch (e) {
      throw new ErrorGoogle(`Sin conexión con Google al renovar el acceso: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      clearTimeout(fin);
    }
    if (!r.ok) {
      const texto = await r.text().catch(() => "");
      // invalid_grant: el permiso caducó o se retiró. Pasa al cambiar la contraseña de la cuenta si el permiso incluye Gmail, a los
      // 7 días si la app de Google está «En pruebas», a los 6 meses sin usarlo o si la persona lo quita.
      const retirado = r.status === 400 || r.status === 401;
      throw new ErrorGoogle(`No se pudo renovar el acceso a Google (${r.status}): ${texto.slice(0, 200)}`, retirado ? 401 : r.status, retirado ? PERMISO_RETIRADO : null);
    }
    const j = (await r.json()) as { access_token: string; expires_in?: number };
    token = { valor: j.access_token, caduca: reloj() + Math.max(60, (j.expires_in ?? 3600) - 60) * 1000 };
    return j.access_token;
  }
  return {
    nombre: "oauth",
    base: API_GOOGLE,
    async cabeceras() {
      let valor = token && token.caduca > reloj() ? token.valor : null;
      if (!valor) {
        // Si cien peticiones llegan a la vez sin token, se pide uno solo.
        enCamino ??= renovar().finally(() => (enCamino = null));
        valor = await enCamino;
      }
      return { Authorization: `Bearer ${valor}`, "Content-Type": "application/json" };
    },
    olvidarToken() {
      token = null;
    },
  };
}

/** La pasarela de conectores de Lovable (proyectos de Lovable Cloud con Google Calendar conectado). */
export function transporteLovable(claves: { lovable: string; conexion: string }): Transporte {
  return {
    nombre: "lovable",
    base: PASARELA_LOVABLE,
    async cabeceras() {
      return { Authorization: `Bearer ${claves.lovable}`, "X-Connection-Api-Key": claves.conexion, "Content-Type": "application/json" };
    },
  };
}

/** El transporte que dicen los secretos del proyecto, o null si no hay ninguno. Primero OAuth propio; después Lovable. */
export function transporteDeEntorno(env: Record<string, string | undefined>, pedir?: Fetch): Transporte | null {
  if (env["GOOGLE_CLIENT_ID"] && env["GOOGLE_CLIENT_SECRET"] && env["GOOGLE_REFRESH_TOKEN"]) {
    return transporteOAuth({ clientId: env["GOOGLE_CLIENT_ID"], clientSecret: env["GOOGLE_CLIENT_SECRET"], refreshToken: env["GOOGLE_REFRESH_TOKEN"] }, pedir);
  }
  if (env["LOVABLE_API_KEY"] && env["GOOGLE_CALENDAR_API_KEY"]) return transporteLovable({ lovable: env["LOVABLE_API_KEY"], conexion: env["GOOGLE_CALENDAR_API_KEY"] });
  return null;
}

/**
 * Cuánto se espera a Google en cada petición y cuántas veces se reintenta: un 5xx o un corte, `reintentos`; cuando frena por ir
 * demasiado deprisa, `frenos`, con una espera que se dobla cada vez.
 */
export const ESPERA_GOOGLE = { tiempo: 8_000, reintentos: 2, pausa: 400, pausaMaxima: 3_000, frenos: 6, frenoMaximo: 8_000 };

/** La razón de un permiso que Google ya no da por bueno: hay que volver a conectar la cuenta. */
export const PERMISO_RETIRADO = "permiso_retirado";

/** Google pide ir más despacio: 429 o, igual de a menudo, un 403 con una de estas razones (por persona o por calendario). */
const FRENOS = new Set(["rateLimitExceeded", "userRateLimitExceeded"]);
export const esFreno = (e: unknown): boolean => e instanceof ErrorGoogle && (e.estado === 429 || (e.estado === 403 && FRENOS.has(e.razon ?? "")));

/** ¿Merece la pena reintentar? Google frena, falla (5xx) o no contesta. */
export const reintentable = (e: unknown): boolean => e instanceof ErrorGoogle && (e.estado === null || e.estado >= 500 || esFreno(e));

/** La razón que trae el cuerpo de un error de Google, o null. */
function razonDe(cuerpo: string): string | null {
  try {
    const e = (JSON.parse(cuerpo) as { error?: { errors?: { reason?: string }[]; status?: string } }).error;
    return e?.errors?.[0]?.reason ?? e?.status ?? null;
  } catch {
    return null;
  }
}

/** El id del evento de una reserva: el de la reserva sin guiones (Google admite 0-9 y a-v, de 5 a 1024 caracteres). */
export const idEvento = (reserva: string): string => {
  const limpio = reserva.toLowerCase().replace(/[^0-9a-v]/g, "").slice(0, 64);
  return limpio.length >= 5 ? limpio : `agenda${limpio}`;
};

const enc = encodeURIComponent;

/** El cliente de Google Calendar sobre un transporte. */
export function googleCalendar(
  t: Transporte,
  pedir: Fetch = (u, i) => fetch(u, i),
  tiempos: Partial<typeof ESPERA_GOOGLE> = {},
  /** El momento (ms) en que se deja de esperar a Google. Lo pone conPlazo(). */
  limite: number = Infinity,
): GoogleCalendar {
  const espera = { ...ESPERA_GOOGLE, ...tiempos };
  const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));

  async function unaVez<T>(metodo: string, ruta: string, cuerpo?: unknown): Promise<T> {
    const tiempo = Math.min(espera.tiempo, limite - Date.now());
    if (tiempo <= 0) throw new ErrorGoogle("Google tarda demasiado: lo termina la cola");
    const corte = new AbortController();
    let reloj: ReturnType<typeof setTimeout> | undefined;
    // El corte vale también mientras se renueva el permiso, que va antes que la petición.
    const cortado = new Promise<never>((_, mal) => {
      reloj = setTimeout(() => {
        corte.abort();
        mal(new Error(`más de ${Math.round(tiempo / 100) / 10} s sin respuesta`));
      }, tiempo);
    });
    const pedirla = async () =>
      pedir(`${t.base}${ruta}`, {
        method: metodo,
        headers: await t.cabeceras(),
        signal: corte.signal,
        ...(cuerpo === undefined ? {} : { body: JSON.stringify(cuerpo) }),
      });
    let r: Response;
    try {
      const enCurso = pedirla();
      enCurso.catch(() => undefined);
      r = await Promise.race([enCurso, cortado]);
    } catch (e) {
      if (e instanceof ErrorGoogle) throw e;
      throw new ErrorGoogle(`Sin conexión con Google: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      clearTimeout(reloj);
    }
    if (!r.ok) {
      const texto = await r.text().catch(() => "");
      if (r.status === 401) t.olvidarToken?.();
      const error = new ErrorGoogle(`Google ${metodo} ${ruta.split("?")[0]}: ${r.status} ${texto.slice(0, 300)}`, r.status, razonDe(texto));
      const tras = Number(r.headers.get("retry-after"));
      if (Number.isFinite(tras) && tras > 0) error.tras = tras * 1000;
      throw error;
    }
    if (r.status === 204) return undefined as T;
    const texto = await r.text();
    return (texto ? JSON.parse(texto) : undefined) as T;
  }

  /** Con reintentos y una espera que crece (respetando Retry-After) cuando Google frena, falla o no contesta, sin pasarse del
   * plazo. Un 401 se reintenta una vez, con el token renovado. */
  async function llamar<T>(metodo: string, ruta: string, cuerpo?: unknown): Promise<T> {
    let renovado = false;
    for (let intento = 0; ; intento++) {
      try {
        return await unaVez<T>(metodo, ruta, cuerpo);
      } catch (e) {
        if (e instanceof ErrorGoogle && e.estado === 401 && e.razon !== PERMISO_RETIRADO && !renovado && t.nombre === "oauth") {
          renovado = true;
          intento--;
          continue;
        }
        const freno = esFreno(e);
        if (!reintentable(e) || intento >= (freno ? espera.frenos : espera.reintentos)) throw e;
        const crece = espera.pausa * 2 ** intento;
        // Cuando frena, cada petición espera un rato distinto: si las que chocaron volvieran a la vez, chocarían otra vez.
        const pausa = Math.min(freno ? espera.frenoMaximo : espera.pausaMaxima, (e as ErrorGoogle).tras ?? (freno ? crece * (1 + 2 * Math.random()) : crece + Math.random() * espera.pausa));
        if (Date.now() + pausa >= limite) throw e;
        await dormir(pausa);
      }
    }
  }

  type Evento = {
    id: string;
    status?: string;
    start?: { dateTime?: string };
    hangoutLink?: string;
    conferenceData?: { entryPoints?: { entryPointType?: string; uri?: string }[]; createRequest?: { status?: { statusCode?: string } } };
  };
  const meetDe = (v: Evento) => v.hangoutLink ?? v.conferenceData?.entryPoints?.find((p) => p.entryPointType === "video")?.uri ?? null;

  return {
    async lista() {
      const todas: EntradaLista[] = [];
      let pagina: string | undefined;
      for (let i = 0; i < 10; i++) {
        const r = await llamar<{ items?: EntradaLista[]; nextPageToken?: string }>(
          "GET",
          `/users/me/calendarList?maxResults=250${pagina ? `&pageToken=${enc(pagina)}` : ""}`,
        );
        for (const e of r.items ?? []) todas.push({ id: e.id, summary: e.summary ?? "", primary: e.primary === true, accessRole: e.accessRole ?? "" });
        pagina = r.nextPageToken;
        if (!pagina) break;
      }
      return todas;
    },

    async ocupado(ids, desde, hasta) {
      const salida = new Map<string, { tramos: { inicio: number; fin: number }[]; error: string | null }>();
      const unicos = [...new Set(ids)];
      // Google admite 50 calendarios por consulta.
      for (let i = 0; i < unicos.length; i += 50) {
        const grupo = unicos.slice(i, i + 50);
        const r = await llamar<{ calendars?: Record<string, { busy?: { start: string; end: string }[]; errors?: { reason?: string }[] }> }>(
          "POST",
          "/freeBusy",
          { timeMin: desde.toISOString(), timeMax: hasta.toISOString(), items: grupo.map((id) => ({ id })) },
        );
        for (const id of grupo) {
          const c = r.calendars?.[id];
          const error = !c ? "No viene en la respuesta" : c.errors?.length ? c.errors.map((e) => e.reason ?? "error").join(", ") : null;
          const tramos = (c?.busy ?? [])
            .map((b) => ({ inicio: Date.parse(b.start), fin: Date.parse(b.end) }))
            .filter((x) => !Number.isNaN(x.inicio) && !Number.isNaN(x.fin));
          salida.set(id, { tramos, error });
        }
      }
      return salida;
    },

    async eventosEntre(id, desde, hasta) {
      type Item = { status?: string; summary?: string; transparency?: string; eventType?: string; start?: { date?: string; dateTime?: string }; end?: { date?: string; dateTime?: string } };
      const campos = "items(status,summary,transparency,eventType,start(date,dateTime),end(date,dateTime))";
      const r = await llamar<{ items?: Item[] }>(
        "GET",
        `/calendars/${enc(id)}/events?singleEvents=true&orderBy=startTime&maxResults=50&timeMin=${enc(desde.toISOString())}&timeMax=${enc(hasta.toISOString())}&fields=${enc(campos)}`,
      );
      return (r?.items ?? []).map((e) => ({
        titulo: (e.summary ?? "").trim().slice(0, 80),
        libre: e.transparency === "transparent",
        tipo: e.eventType ?? "default",
        estado: e.status ?? "",
        inicio: e.start?.dateTime ?? e.start?.date ?? "",
        fin: e.end?.dateTime ?? e.end?.date ?? "",
      }));
    },

    async huecos(ids, desde, hasta, nombre) {
      // freeBusy no vale aquí: no devuelve los eventos «Libre» ni cómo se llaman. Se leen los eventos, uno a uno y con los que
      // se repiten ya desplegados. Sin el parámetro `q`, porque el buscador de Google tarda en enterarse de un cambio.
      type Momento = { date?: string; dateTime?: string };
      type Item = { status?: string; summary?: string; transparency?: string; start?: Momento; end?: Momento; attendees?: { self?: boolean; responseStatus?: string }[] };
      const campos = "nextPageToken,items(status,summary,transparency,start(date,dateTime),end(date,dateTime),attendees(self,responseStatus))";
      const leer = async (id: string): Promise<HuecosLeidos> => {
        const eventos: EventoHueco[] = [];
        let pagina: string | undefined;
        try {
          for (let i = 0; i < 20; i++) {
            const r = await llamar<{ items?: Item[]; nextPageToken?: string }>(
              "GET",
              `/calendars/${enc(id)}/events?singleEvents=true&orderBy=startTime&maxResults=2500&timeMin=${enc(desde.toISOString())}&timeMax=${enc(hasta.toISOString())}&fields=${enc(campos)}${pagina ? `&pageToken=${enc(pagina)}` : ""}`,
            );
            for (const e of r?.items ?? []) {
              const parecido = parecidoAlHueco(e.summary, nombre);
              if (!parecido || e.status === "cancelled") continue;
              // Una invitación que rechazó no es un hueco suyo.
              if (e.attendees?.some((a) => a.self && a.responseStatus === "declined")) continue;
              // Un nombre que solo se parece y con gente invitada es una llamada, no un hueco mal escrito.
              if (parecido === "parecido" && e.attendees?.some((a) => !a.self)) continue;
              const todo_el_dia = !e.start?.dateTime;
              const inicio = Date.parse(e.start?.dateTime ?? e.start?.date ?? "");
              const fin = Date.parse(e.end?.dateTime ?? e.end?.date ?? "");
              if (Number.isNaN(inicio) || Number.isNaN(fin)) continue;
              eventos.push({ inicio, fin, titulo: (e.summary ?? "").trim().slice(0, 120), nombre: parecido, libre: e.transparency === "transparent", todo_el_dia });
            }
            pagina = r?.nextPageToken;
            if (!pagina) break;
          }
          return { eventos, error: null, pasajero: false };
        } catch (e) {
          return { eventos: [], error: e instanceof Error ? e.message : String(e), pasajero: reintentable(e) };
        }
      };
      const unicos = [...new Set(ids)];
      const salida = new Map<string, HuecosLeidos>();
      // De cinco en cinco, para no llenar a Google de peticiones a la vez con un equipo grande.
      for (let i = 0; i < unicos.length; i += 5) {
        const grupo = unicos.slice(i, i + 5);
        const leidos = await Promise.all(grupo.map(leer));
        grupo.forEach((id, k) => salida.set(id, leidos[k]!));
      }
      return salida;
    },

    async crearEvento(calendario, e) {
      const id = idEvento(e.peticion);
      const cuerpo = (invitado: EventoNuevo["invitado"]) => ({
        id,
        summary: e.titulo,
        description: e.descripcion,
        start: { dateTime: e.inicio.toISOString(), timeZone: e.zona },
        end: { dateTime: e.fin.toISOString(), timeZone: e.zona },
        ...(e.lugar ? { location: e.lugar } : {}),
        // Invitado obligatorio: así la invitación no dice «Your attendance is optional».
        attendees: invitado ? [{ email: invitado.email, displayName: invitado.nombre, optional: false, responseStatus: "needsAction" }] : [],
        ...(e.meet ? { conferenceData: { createRequest: { requestId: e.peticion, conferenceSolutionKey: { type: "hangoutsMeet" } } } } : {}),
        reminders: { useDefault: true },
        // «Ocupado»: así esta hora deja de estar libre para todo lo que lea ese calendario.
        transparency: "opaque",
        guestsCanModify: false,
        guestsCanInviteOthers: false,
      });
      const ruta = `/calendars/${enc(calendario)}/events`;
      const leer = () => llamar<Evento>("GET", `${ruta}/${enc(id)}`);
      const crear = (invitado: EventoNuevo["invitado"]) => llamar<Evento>("POST", `${ruta}?conferenceDataVersion=1&sendUpdates=${e.avisar && invitado ? "all" : "none"}`, cuerpo(invitado));
      let creado: Evento;
      try {
        // La cuenta ha llegado a su tope de invitaciones de Google Calendar: el evento se crea igual, sin invitar. Quien reserva
        // tiene su correo de confirmación, con el enlace y el botón para añadirla a su calendario.
        creado = await crear(e.invitado).catch((error: unknown) => {
          if (e.invitado && error instanceof ErrorGoogle && error.estado === 403 && error.razon === "quotaExceeded") return crear(null);
          throw error;
        });
      } catch (error) {
        // 409: ya existe (otro intento de la misma reserva lo creó). Un corte o un 5xx: quizá se creó; se mira.
        if (!(error instanceof ErrorGoogle) || !(error.estado === 409 || reintentable(error))) throw error;
        try {
          creado = await leer();
        } catch {
          throw error;
        }
        // Ese id es de un evento que se borró: Google lo recuerda como cancelado y no deja volver a usarlo.
        if (creado.status === "cancelled") throw error;
        // Se creó en un intento anterior y la llamada ha cambiado de hora desde entonces.
        if (creado.start?.dateTime && Date.parse(creado.start.dateTime) !== e.inicio.getTime()) {
          const { start, end } = cuerpo(null);
          await llamar<unknown>("PATCH", `${ruta}/${enc(id)}?sendUpdates=${e.avisar ? "all" : "none"}`, { start, end, description: e.descripcion });
        }
      }
      let enlace = e.meet ? meetDe(creado) : null;
      // La sala de Meet a veces tarda un momento en estar lista: se pregunta dos veces más. Si aun así no está, la recoge la cola.
      for (let i = 1; e.meet && !enlace && i <= 2 && Date.now() + espera.pausa * i < limite; i++) {
        await dormir(espera.pausa * i);
        enlace = meetDe(await leer().catch(() => creado));
      }
      return { id: creado.id, meet_url: enlace };
    },

    async borrarEvento(calendario, id, avisar = true) {
      await llamar<void>("DELETE", `/calendars/${enc(calendario)}/events/${enc(id)}?sendUpdates=${avisar ? "all" : "none"}`);
    },

    async inicioEvento(calendario, id) {
      try {
        const ev = await llamar<Evento>("GET", `/calendars/${enc(calendario)}/events/${enc(id)}`);
        if (ev.status === "cancelled" || !ev.start?.dateTime) return null;
        const t2 = Date.parse(ev.start.dateTime);
        return Number.isNaN(t2) ? null : t2;
      } catch (e) {
        if (e instanceof ErrorGoogle && (e.estado === 404 || e.estado === 410)) return null;
        throw e;
      }
    },

    async moverEvento(calendario, id, inicio, fin, zona, avisar = true, descripcion) {
      await llamar<unknown>("PATCH", `/calendars/${enc(calendario)}/events/${enc(id)}?sendUpdates=${avisar ? "all" : "none"}`, {
        start: { dateTime: inicio.toISOString(), timeZone: zona },
        end: { dateTime: fin.toISOString(), timeZone: zona },
        ...(descripcion !== undefined ? { description: descripcion } : {}),
      });
    },

    async salaDe(calendario, id) {
      const ruta = `/calendars/${enc(calendario)}/events/${enc(id)}`;
      const ev = await llamar<Evento>("GET", ruta);
      const ya = meetDe(ev);
      if (ya || ev.status === "cancelled" || ev.conferenceData?.createRequest?.status?.statusCode === "pending") return ya;
      const con = await llamar<Evento>("PATCH", `${ruta}?conferenceDataVersion=1&sendUpdates=none`, {
        conferenceData: { createRequest: { requestId: `${id}-${Date.now().toString(36)}`, conferenceSolutionKey: { type: "hangoutsMeet" } } },
      });
      return meetDe(con);
    },

    async cambios(calendario, desde) {
      type Item = { id: string; status?: string; updated?: string; start?: { dateTime?: string }; end?: { dateTime?: string }; attendees?: { email?: string; self?: boolean; responseStatus?: string }[] };
      const campos = "nextPageToken,items(id,status,updated,start(dateTime),end(dateTime),attendees(email,self,responseStatus))";
      const ms = (x: string | undefined) => {
        const v = Date.parse(x ?? "");
        return Number.isNaN(v) ? null : v;
      };
      const salida: EventoTocado[] = [];
      let pagina: string | undefined;
      for (let i = 0; i < 20; i++) {
        const r = await llamar<{ items?: Item[]; nextPageToken?: string }>(
          "GET",
          `/calendars/${enc(calendario)}/events?showDeleted=true&maxResults=250&updatedMin=${enc(desde.toISOString())}&fields=${enc(campos)}${pagina ? `&pageToken=${enc(pagina)}` : ""}`,
        );
        for (const e of r?.items ?? [])
          salida.push({
            id: e.id,
            borrado: e.status === "cancelled",
            inicio: ms(e.start?.dateTime),
            fin: ms(e.end?.dateTime),
            tocado: ms(e.updated),
            invitados: (e.attendees ?? []).filter((a) => a.email && !a.self).map((a) => ({ email: a.email!.toLowerCase(), respuesta: a.responseStatus ?? "needsAction" })),
          });
        pagina = r?.nextPageToken;
        if (!pagina) break;
      }
      return salida;
    },

    conPlazo: (ms) => googleCalendar(t, pedir, tiempos, Math.min(limite, Date.now() + ms)),
  };
}

// ---------- Qué calendarios ocupan a cada persona ----------

export type CalendariosPersona = {
  closer_id: string;
  /** Donde se crean sus llamadas y donde se mira lo ocupado. */
  calendario: string;
  /** Otros calendarios que también la ocupan (los ids de Google). */
  calendarios_extra?: string[];
  /** Solo para la dueña de la cuenta conectada: la ocupa cualquier calendario suyo que pueda cambiar. */
  mirar_todos?: boolean;
};

/**
 * Los calendarios que se miran para cada persona. Con `mirar_todos`, todos los de la cuenta conectada que puede cambiar
 * (owner o writer), menos los que son de otras personas del equipo: así sus citas personales en otros calendarios
 * también la bloquean, y las llamadas de las demás no.
 */
export function calendariosQueMiran(personas: CalendariosPersona[], lista: EntradaLista[] | null, deEquipo: string[]): Map<string, string[]> {
  const ajenos = new Set(deEquipo.map((c) => c.toLowerCase()));
  const salida = new Map<string, string[]>();
  for (const p of personas) {
    const propio = p.calendario.toLowerCase();
    const ids = new Set<string>([propio, ...(p.calendarios_extra ?? []).map((c) => c.toLowerCase())]);
    if (p.mirar_todos && lista) {
      for (const e of lista) {
        const id = e.id.toLowerCase();
        if ((e.accessRole === "owner" || e.accessRole === "writer") && (!ajenos.has(id) || id === propio)) ids.add(id);
      }
    }
    salida.set(p.closer_id, [...ids]);
  }
  return salida;
}

/** ¿Deja este acceso crear eventos? «owner» y «writer». */
export const puedeCrearEventos = (acceso: string | undefined): boolean => !!acceso && (acceso === "owner" || acceso.startsWith("writer"));
