// La base de datos, vista desde las funciones. Todo pasa por funciones de SQL que reciben y devuelven JSON
// (supabase/migrations/…_agenda.sql): así la regla vive en un solo sitio, cada lectura es un viaje a la base y el mismo
// código funciona contra Supabase (rpc) y contra PGlite en las pruebas y en el servidor local.
import type { Ajustes, Asignacion, Closer, DatosAgenda, Evento, Reserva, Resultado } from "./tipos.ts";

/** Llama a una función agenda_* con un JSON y devuelve su JSON. */
export type Rpc = (nombre: string, p: unknown) => Promise<unknown>;

export class ErrorBase extends Error {
  constructor(
    message: string,
    readonly codigo: string | null = null,
  ) {
    super(message);
    this.name = "ErrorBase";
  }
}

const NOMBRE = /^agenda_[a-z_]+$/;

/** Sobre Supabase: el cliente con la clave de servicio (las funciones agenda_* solo las puede llamar ella). */
export function rpcSupabase(cliente: { rpc: (f: string, a: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }> }): Rpc {
  return async (nombre, p) => {
    if (!NOMBRE.test(nombre)) throw new ErrorBase(`Función no permitida: ${nombre}`);
    const { data, error } = await cliente.rpc(nombre, { _p: p ?? {} });
    if (error) throw new ErrorBase(`${nombre}: ${error.message}`, error.code ?? null);
    return data;
  };
}

/** Sobre cualquier Postgres que ejecute SQL con parámetros (PGlite en las pruebas y en el servidor local). */
export function rpcSql(consultar: (sql: string, params: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>): Rpc {
  return async (nombre, p) => {
    if (!NOMBRE.test(nombre)) throw new ErrorBase(`Función no permitida: ${nombre}`);
    try {
      const r = await consultar(`select public.${nombre}($1::jsonb) as r`, [JSON.stringify(p ?? {})]);
      return r.rows[0]?.["r"] ?? null;
    } catch (e) {
      const codigo = (e as { code?: string }).code ?? null;
      throw new ErrorBase(`${nombre}: ${e instanceof Error ? e.message : String(e)}`, codigo);
    }
  };
}

export type FilaNueva = {
  evento_id: string;
  closer_id: string | null;
  inicio: string;
  fin: string;
  margen_antes: number;
  margen_despues: number;
  nombre: string;
  email: string;
  telefono: string | null;
  zona: string | null;
  respuestas: Record<string, string | string[]>;
  gestion_token: string;
  clave_envio: string | null;
  es_prueba: boolean;
  origen: Record<string, string>;
  asignacion: Asignacion | null;
  reagendada_de: string | null;
  /** Al cambiar de hora: la reserva de antes, que se cancela en la misma transacción. */
  liberar?: string | null;
};

export type CamposReserva = Partial<{
  closer_id: string | null;
  meet_url: string | null;
  google_evento_id: string | null;
  google_calendario: string | null;
  asignacion: Asignacion | null;
  asignacion_error: string | null;
  estado: "reservada" | "cancelada";
  resultado: Resultado;
  inicio: string;
  fin: string;
  cancelada_por: string | null;
  motivo_cancelacion: string | null;
}>;

export type ReservaConContexto = { reserva: Reserva; evento: Evento; closer: Closer | null; ajustes: Ajustes };

export type CorreoTomado = {
  id: string;
  clave: string;
  plantilla: string;
  para: "persona" | "closer";
  datos: { inicio_programado?: string | null; closer_programado?: string | null; motivo?: string | null };
  intentos: number;
  contexto: ReservaConContexto | null;
  otra_futura: boolean;
};

/** Un evento de Google que ya no hace falta y no se pudo borrar: la cola lo vuelve a intentar. */
export type EventoSobrante = { calendario: string; evento_google: string; avisar: boolean; reserva_id: string; inicio: string };

/** Las funciones de la base que usan la reserva, la gestión y los correos. */
export function baseAgenda(rpc: Rpc) {
  return {
    rpc,
    async datos(slug: string, desde?: string, hasta?: string): Promise<DatosAgenda | null> {
      return (await rpc("agenda_datos", { slug, desde, hasta })) as DatosAgenda | null;
    },
    /** Guarda una reserva. Si la base la rechaza porque esa persona ya tiene una llamada que se pisa (o el mismo envío
     * llegó dos veces), devuelve `repetida`. */
    async insertar(fila: FilaNueva): Promise<{ ok: true; id: string } | { ok: false; repetida: boolean; envio?: string | null }> {
      return (await rpc("agenda_reserva_insertar", fila)) as { ok: true; id: string } | { ok: false; repetida: boolean; envio?: string | null };
    },
    async actualizar(id: string, campos: CamposReserva): Promise<void> {
      await rpc("agenda_reserva_actualizar", { id, campos });
    },
    async leer(por: { id?: string; token?: string; clave_envio?: string }): Promise<ReservaConContexto | null> {
      return (await rpc("agenda_reserva_leer", por)) as ReservaConContexto | null;
    },
    /** Cancela las otras reservas por venir de esa persona en ese evento y devuelve sus eventos de Google para borrarlos. */
    async liberarOtras(evento_id: string, email: string, nueva: string): Promise<Pick<Reserva, "id" | "google_calendario" | "google_evento_id" | "closer_id" | "inicio">[]> {
      return ((await rpc("agenda_liberar_otras", { evento_id, email, nueva })) ?? []) as Pick<Reserva, "id" | "google_calendario" | "google_evento_id" | "closer_id" | "inicio">[];
    },
    async apuntarSobrante(e: EventoSobrante): Promise<void> {
      await rpc("agenda_evento_sobrante_apuntar", e);
    },
    async sobranteBorrado(calendario: string, evento_google: string): Promise<void> {
      await rpc("agenda_evento_sobrante_borrado", { calendario, evento_google });
    },
    async tomarSobrantes(limite: number): Promise<EventoSobrante[]> {
      return ((await rpc("agenda_eventos_sobrantes_tomar", { limite })) ?? []) as EventoSobrante[];
    },
    /** Las reservas que el servidor no llegó a terminar. `sin_correos`: todavía no se le ha programado la confirmación. */
    async tomarAMedias(limite: number): Promise<(ReservaConContexto & { sin_correos: boolean })[]> {
      return ((await rpc("agenda_reservas_a_medias", { limite })) ?? []) as (ReservaConContexto & { sin_correos: boolean })[];
    },
    /** Suma uno a un contador (o solo lo lee) y devuelve cuántos lleva en su ventana. */
    async contador(clave: string, segundos: number, sumar = true): Promise<number> {
      const r = (await rpc("agenda_contador", { clave, segundos, sumar })) as { n: number } | null;
      return r?.n ?? 0;
    },
    async encolar(filas: { clave: string; plantilla: string; reserva_id: string; para: string; enviar_en: string; datos: Record<string, unknown> }[]): Promise<void> {
      if (filas.length) await rpc("agenda_correos_encolar", { filas });
    },
    async tomarCorreos(limite: number): Promise<CorreoTomado[]> {
      return ((await rpc("agenda_correos_tomar", { limite })) ?? []) as CorreoTomado[];
    },
    async resultadoCorreo(id: string, estado: "enviado" | "saltado" | "error", error?: string | null, reintentar?: boolean): Promise<void> {
      await rpc("agenda_correos_resultado", { id, estado, error: error ?? null, reintentar: !!reintentar });
    },
  };
}

export type BaseAgenda = ReturnType<typeof baseAgenda>;
