// Los datos de la agenda tal como los devuelve la base (supabase/migrations/…_agenda.sql) y como viajan a la página.
import type { Franja, Reparto, ReservaViva } from "./disponibilidad.ts";

export type TipoPregunta = "corta" | "larga" | "una" | "varias";

/** Una pregunta del formulario de reserva. `una`: elegir una opción; `varias`: marcar varias. `otro` añade «Otro» con
 * un campo para escribir. */
export type Pregunta = {
  id: string;
  texto: string;
  tipo: TipoPregunta;
  opciones: string[];
  otro: boolean;
  obligatoria: boolean;
  ayuda?: string;
};

/** Dónde es la llamada. «meet» crea una sala de Google Meet; «enlace», un enlace fijo (Zoom, Teams…); «telefono», la
 * persona del equipo llama al teléfono que dejan; «presencial», una dirección. */
export type Ubicacion = "meet" | "enlace" | "telefono" | "presencial";

export type PlantillaEditada = { activo?: boolean; asunto?: string; texto?: string };

export type Evento = {
  id: string;
  slug: string;
  nombre: string;
  descripcion: string;
  /** Quién ofrece la llamada, como sale arriba de la página: «Equipo de Ana López». */
  anfitrion: string;
  foto_url: string | null;
  minutos: number;
  intervalo: number | null;
  antelacion_minutos: number;
  dias_vista: number;
  /** Si los días de `dias_vista` se quedan casi sin horas, se abren los siguientes hasta estos. null: nunca. */
  dias_vista_max?: number | null;
  desde: string | null;
  hasta: string | null;
  margen_antes: number;
  margen_despues: number;
  tope_dia: number | null;
  reparto: Reparto;
  zona: string;
  ubicacion: Ubicacion;
  /** El enlace fijo, la dirección o lo que se quiera decir del teléfono. */
  ubicacion_detalle: string;
  telefono: "obligatorio" | "opcional" | "no";
  preguntas: Pregunta[];
  /** El texto que sale debajo de «Llamada confirmada». */
  confirmacion: string;
  /** Si tiene, al reservar se va a esta página (con el enlace del evento, la hora y la zona en la dirección, sin datos de la persona). */
  redirigir_url: string | null;
  /** Una persona, una llamada: al reservar se cancelan sus otras reservas de este evento que no han pasado. */
  una_por_persona: boolean;
  /** Que Google mande la invitación (con el Meet) a quien reserva y le avise de los cambios. */
  invitar_google: boolean;
  /** El título del evento en Google Calendar. Admite {{evento}} y {{nombre}}. */
  titulo_google: string;
  color: string | null;
  activo: boolean;
  correos: Record<string, PlantillaEditada>;
};

/** Una persona del equipo que atiende llamadas (closer, setter, terapeuta…). */
export type Closer = {
  id: string;
  nombre: string;
  email: string | null;
  foto_url: string | null;
  /** El id de su Google Calendar (casi siempre, el correo de su cuenta de Google). */
  calendario: string | null;
  calendarios_extra: string[];
  mirar_todos: boolean;
  zona: string;
  activo: boolean;
  tope_dia: number | null;
  /** Su enlace de videollamada fijo (Zoom, Teams…). Si tiene, sus llamadas van por ahí y no se crea Meet. */
  enlace_propio: string | null;
  /** Recibe un correo con cada llamada que le toca. */
  avisar: boolean;
};

export type CloserConHorario = Closer & {
  semana: { dia: number; franjas: Franja[] }[];
  fechas: { fecha: string; franjas: Franja[] }[];
};

export type Ajustes = {
  /** El nombre del negocio, para la firma y los correos. */
  negocio: string;
  /** La dirección pública de la web donde está la agenda: los enlaces de los correos salen de aquí. */
  web: string;
  /** La ruta de la página de reservar dentro de la web: «/reservar» da https://tuweb.com/reservar/<evento>. */
  ruta_reservar: string;
  remitente_nombre: string;
  responder_a: string | null;
  firma: string;
  /** De dónde salen las horas: los eventos del Google Calendar de cada persona o el horario escrito en el panel. */
  huecos_por: "calendario" | "horario";
  /** Cómo se llama el evento de Google Calendar que abre hueco. */
  nombre_hueco: string;
};

/** Lo que devuelve agenda_datos(): el evento, quién lo atiende con su horario y las reservas que ocupan horas. */
export type DatosAgenda = {
  evento: Evento;
  equipo: CloserConHorario[];
  /** Los calendarios de todo el equipo, para que las llamadas de una persona no ocupen a otra. */
  calendarios_equipo: string[];
  reservas: ReservaViva[];
  ajustes: Ajustes;
  /** Sube cada vez que se libera o cambia algo en un calendario: lo guardado de Google con otra versión ya no vale. */
  version?: number | string | null;
  /** Lo último que leyó de Google cualquier servidor: la lista de calendarios y lo ocupado en los días de este evento. */
  leido?: { clave: string; en: string; datos: unknown }[];
};

export type EstadoReserva = "reservada" | "cancelada";
export type Asignacion = "asignando" | "asignada" | "sin_closer";
export type Resultado = "asistio" | "no_vino" | null;

export type Reserva = {
  id: string;
  evento_id: string;
  closer_id: string | null;
  inicio: string;
  fin: string;
  estado: EstadoReserva;
  resultado: Resultado;
  nombre: string;
  email: string;
  telefono: string | null;
  zona: string | null;
  respuestas: Record<string, string | string[]>;
  meet_url: string | null;
  google_evento_id: string | null;
  google_calendario: string | null;
  asignacion: Asignacion | null;
  asignacion_error: string | null;
  /** Lo que ha contestado quien reservó en la invitación de Google Calendar: accepted, declined, tentative o needsAction. */
  respuesta_google?: string | null;
  gestion_token: string;
  es_prueba: boolean;
  origen: Record<string, string>;
  reagendada_de: string | null;
  creada_en: string;
  cancelada_en: string | null;
  cancelada_por: string | null;
  motivo_cancelacion: string | null;
};

/** Lo que ve la página pública del evento: nada del equipo ni de las reservas. */
export type EventoPublico = Pick<
  Evento,
  "slug" | "nombre" | "descripcion" | "anfitrion" | "foto_url" | "minutos" | "zona" | "ubicacion" | "telefono" | "preguntas" | "confirmacion" | "redirigir_url" | "color"
> & {
  /** «Google Meet», «Llamada de teléfono», «Zoom»…, sin el enlace. */
  ubicacion_texto: string;
};

export function eventoPublico(e: Evento): EventoPublico {
  return {
    slug: e.slug,
    nombre: e.nombre,
    descripcion: e.descripcion,
    anfitrion: e.anfitrion,
    foto_url: e.foto_url,
    minutos: e.minutos,
    zona: e.zona,
    ubicacion: e.ubicacion,
    telefono: e.telefono,
    preguntas: e.preguntas,
    confirmacion: e.confirmacion,
    redirigir_url: e.redirigir_url,
    color: e.color,
    ubicacion_texto: textoUbicacion(e),
  };
}

/** Cómo se nombra el lugar de la llamada sin dar el enlace: «Google Meet», «Zoom», «Llamada de teléfono», la dirección. */
export function textoUbicacion(e: Pick<Evento, "ubicacion" | "ubicacion_detalle">): string {
  if (e.ubicacion === "meet") return "Videollamada de Google Meet";
  if (e.ubicacion === "telefono") return "Llamada de teléfono";
  if (e.ubicacion === "presencial") return e.ubicacion_detalle ? `En persona: ${e.ubicacion_detalle}` : "En persona";
  const d = e.ubicacion_detalle.toLowerCase();
  if (d.includes("zoom.")) return "Videollamada de Zoom";
  if (d.includes("teams.")) return "Videollamada de Microsoft Teams";
  if (d.includes("whereby.")) return "Videollamada de Whereby";
  return "Videollamada";
}
