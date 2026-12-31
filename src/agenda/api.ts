// Cómo habla la página con las funciones de la agenda. Sin dependencias: fetch y JSON.
import type { DiaLibre } from "../../supabase/functions/_compartido/disponibilidad.ts";
import type { EventoPublico } from "../../supabase/functions/_compartido/tipos.ts";

export type Horas = { ok: true; evento: EventoPublico; dias: DiaLibre[] } | { ok: false; motivo: "no_existe" | "cerrado" | "sin_calendario" | "demasiadas" | "error" | "red" | "tiempo"; evento?: EventoPublico | undefined };

export type Confirmacion = {
  ok: true;
  reserva: { inicio: string; fin: string; zona: string | null; nombre: string; email: string; telefono: string | null };
  closer: { nombre: string; foto_url: string | null } | null;
  enlace_videollamada: string | null;
  token: string;
  redirigir_url: string | null;
};

/**
 * `otra_reserva`: el mismo correo hizo otra reserva a la vez y vale la más reciente. `por` (con `demasiadas`): el tope es el de reservas
 * en una hora con el mismo correo o desde la misma conexión, no el de intentos seguidos.
 */
export type Rechazo = {
  ok: false;
  motivo: "no_existe" | "cerrado" | "ocupada" | "datos" | "no_se_puede_cambiar" | "demasiadas" | "otra_reserva" | "sin_calendario" | "error" | "red" | "tiempo";
  errores?: Record<string, string> | null | undefined;
  por?: "correo" | "conexion" | undefined;
};

export type Gestion =
  | {
      ok: true;
      slug: string;
      estado: "reservada" | "cancelada" | "pasada";
      evento: EventoPublico;
      inicio: string;
      fin: string;
      zona: string | null;
      nombre: string;
      email: string;
      closer: string | null;
      enlace_videollamada: string | null;
      se_puede_cambiar: boolean;
      /** Está cancelada porque después reservó otra hora: la que vale es esa otra. */
      hay_otra?: boolean;
    }
  | { ok: false; motivo: string };

export type DatosReserva = {
  evento: string;
  inicio: string;
  nombre: string;
  email: string;
  prefijo?: string | undefined;
  numero?: string | undefined;
  zona: string;
  respuestas: Record<string, string | string[]>;
  clave_envio: string;
  origen?: Record<string, string> | undefined;
  /** El campo trampa: siempre vacío. */
  web_site?: string | undefined;
};

export type OpcionesApi = {
  /** La dirección de las funciones: https://xxxx.supabase.co/functions/v1 (o /functions/v1 con el servidor local). */
  funciones: string;
  /** La clave pública (anon) de Supabase: la pasarela de Supabase la pide en cada llamada. */
  claveAnon?: string | undefined;
  /** Para el panel: el token de la sesión de quien entra (supabase.auth.getSession()). */
  sesion?: (() => Promise<string | null>) | undefined;
  /** Solo en el servidor local: el correo con el que se entra al panel sin Supabase Auth. */
  correoLocal?: (() => string | null) | undefined;
  /** Los milisegundos que se espera a que una función conteste antes de darla por perdida (motivo «tiempo»). Por defecto, 25000. */
  tiempoMaximo?: number | undefined;
};

/** Lo que se espera, por defecto, a que una función de la agenda conteste. */
export const TIEMPO_MAXIMO = 25_000;

export type AgendaApi = ReturnType<typeof crearApi>;

export function crearApi(o: OpcionesApi) {
  const base = o.funciones.replace(/\/$/, "");
  const cabeceras = (extra: Record<string, string> = {}): Record<string, string> => ({
    ...(o.claveAnon ? { apikey: o.claveAnon, Authorization: `Bearer ${o.claveAnon}` } : {}),
    ...extra,
  });

  async function pedir<T>(ruta: string, init: RequestInit = {}): Promise<T> {
    // Una función que no contesta no puede dejar la página esperando para siempre: pasado el tiempo máximo se corta.
    const corte = new AbortController();
    let pasoElTiempo = false;
    const reloj = setTimeout(() => {
      pasoElTiempo = true;
      corte.abort();
    }, o.tiempoMaximo ?? TIEMPO_MAXIMO);
    try {
      let r: Response;
      try {
        r = await fetch(`${base}${ruta}`, { ...init, signal: corte.signal });
      } catch {
        return { ok: false, motivo: pasoElTiempo ? "tiempo" : "red" } as T;
      }
      try {
        const v = (await r.json()) as { ok?: unknown } | null;
        // Sin «ok» no contesta la agenda, sino la plataforma: la reserva pudo guardarse.
        if (typeof v?.ok !== "boolean") return { ok: false, motivo: r.status === 429 ? "demasiadas" : "error" } as T;
        return v as T;
      } catch {
        return { ok: false, motivo: pasoElTiempo ? "tiempo" : r.status === 429 ? "demasiadas" : "error" } as T;
      }
    } finally {
      clearTimeout(reloj);
    }
  }
  const post = <T>(ruta: string, cuerpo: unknown, extra: Record<string, string> = {}) =>
    pedir<T>(ruta, { method: "POST", headers: cabeceras({ "Content-Type": "application/json", ...extra }), body: JSON.stringify(cuerpo) });

  return {
    horas: (evento: string, cambia?: string) => pedir<Horas>(`/agenda/horas?evento=${encodeURIComponent(evento)}${cambia ? `&r=${encodeURIComponent(cambia)}` : ""}`, { headers: cabeceras() }),
    reservar: (d: DatosReserva) => post<Confirmacion | Rechazo>("/agenda/reservar", d),
    gestion: (token: string) => pedir<Gestion>(`/agenda/gestionar?r=${encodeURIComponent(token)}`, { headers: cabeceras() }),
    cambiar: (token: string, inicio: string, zona: string, clave_envio: string) => post<Confirmacion | Rechazo>("/agenda/cambiar", { r: token, inicio, zona, clave_envio }),
    cancelar: (token: string, motivo: string) => post<{ ok: boolean; motivo?: string }>("/agenda/cancelar", { r: token, motivo }),
    ics: (token: string) => `${base}/agenda/ics?r=${encodeURIComponent(token)}`,
    /** El panel: cada acción con la sesión de quien entra. */
    async panel<T = Record<string, unknown>>(accion: string, datos: Record<string, unknown> = {}): Promise<T & { ok: boolean; error?: string }> {
      const token = (await o.sesion?.()) ?? null;
      const local = o.correoLocal?.() ?? null;
      const extra: Record<string, string> = {};
      if (token) extra["Authorization"] = `Bearer ${token}`;
      if (local) extra["x-agenda-local-email"] = local;
      const r = await post<T & { ok: boolean; error?: string; motivo?: string }>("/agenda-panel", { accion, ...datos }, extra);
      if (!r.ok && !r.error && r.motivo === "red") return { ...r, error: "No hay conexión con el servidor de la agenda." };
      if (!r.ok && !r.error && r.motivo === "tiempo") return { ...r, error: "El servidor de la agenda tarda demasiado en contestar. Vuelve a intentarlo." };
      return r;
    },
  };
}
