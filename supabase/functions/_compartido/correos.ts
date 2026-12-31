// Los correos de la agenda: cuáles salen y cuándo, sus textos por defecto, cómo se rellenan y cómo se envían.
//
// Cada correo es una plantilla con asunto y texto. El texto se escribe como se lee: una línea por frase, una línea en
// blanco entre párrafos y los enlaces con la forma [texto](dirección). Las variables van entre llaves: {{nombre}}.
//   · Una línea con una variable vacía no sale («La haces con {{closer}}.» desaparece si la llamada no tiene persona).
//   · Con un interrogante, {{con_closer?}}, la variable vacía se quita y la línea se queda.
// Cada evento puede cambiar el asunto y el texto de cada plantilla, o apagarla, desde el panel (docs/05-correos.md).
import { cuandoEn, enlacesCalendario, tituloLlamada } from "./calendario.ts";
import { ErrorGoogle, transporteOAuth, type Transporte } from "./google.ts";
import { lugarDeZona } from "./paises.ts";
import { conSuArticulo, diaMas, fechaEn, fechaLocal, HORA, horaLocal, MINUTO } from "./tiempo.ts";
import type { Ajustes, Closer, Evento, PlantillaEditada, Reserva } from "./tipos.ts";
import { lineasRespuestas, sinDirecciones } from "./validar.ts";

export type NombrePlantilla =
  | "confirmacion"
  | "cambio"
  | "enlace"
  | "recordatorio_24h"
  | "recordatorio_1h"
  | "cancelacion"
  | "no_vino"
  | "aviso_closer"
  | "cambio_closer"
  | "cancelacion_closer";

export type Plantilla = { asunto: string; texto: string };

/** Para quién es cada plantilla y cuándo sale, tal como se enseña en el panel. */
export const DESCRIPCION_PLANTILLAS: Record<NombrePlantilla, { para: "persona" | "closer"; cuando: string }> = {
  confirmacion: { para: "persona", cuando: "Al reservar." },
  cambio: { para: "persona", cuando: "Al cambiar la llamada de hora, desde su enlace o desde el panel." },
  enlace: { para: "persona", cuando: "Solo si la confirmación salió sin el enlace de la videollamada, porque Google tardó en darlo: en cuanto está listo." },
  recordatorio_24h: { para: "persona", cuando: "24 horas antes, si reservó con más de un día de margen." },
  recordatorio_1h: { para: "persona", cuando: "1 hora antes, si reservó con más de una hora y diez minutos de margen." },
  cancelacion: { para: "persona", cuando: "Al cancelar la llamada, la cancele quien la cancele." },
  no_vino: { para: "persona", cuando: "30 minutos después de marcar «No vino» en el panel, si no ha reservado otra." },
  aviso_closer: { para: "closer", cuando: "Cuando le toca una llamada nueva." },
  cambio_closer: { para: "closer", cuando: "Cuando una llamada suya cambia de hora y la sigue atendiendo." },
  cancelacion_closer: { para: "closer", cuando: "Cuando se cancela una llamada suya o pasa a otra persona del equipo." },
};

export const PLANTILLAS: Record<NombrePlantilla, Plantilla> = {
  confirmacion: {
    asunto: "Llamada reservada: {{fecha}} a las {{hora}}",
    texto: [
      "Hola, {{nombre}}:",
      "",
      "Tu llamada está reservada para el {{cuando}}.",
      "La haces con {{closer}}.",
      "",
      "{{lugar}}",
      "",
      "Guárdala en tu calendario:",
      "[Añadir a Google Calendar]({{enlace_google_calendar}})",
      "[Añadir a Apple, Outlook u otro calendario]({{enlace_ics}})",
      "",
      "Si al final no puedes a esa hora, cámbiala o cancélala aquí:",
      "[Cambiar o cancelar mi llamada]({{enlace_gestion}})",
      "",
      "{{firma}}",
    ].join("\n"),
  },
  cambio: {
    asunto: "Tu llamada cambia de hora: {{fecha}} a las {{hora}}",
    texto: [
      "Hola, {{nombre}}:",
      "",
      "Tu llamada ha cambiado de hora.",
      "Ahora es el {{cuando}}.",
      "La haces con {{closer}}.",
      "",
      "{{lugar}}",
      "",
      "Guarda la hora nueva en tu calendario y borra la de antes:",
      "[Añadir a Google Calendar]({{enlace_google_calendar}})",
      "[Añadir a Apple, Outlook u otro calendario]({{enlace_ics}})",
      "",
      "Si tampoco puedes a esta hora, cámbiala o cancélala aquí:",
      "[Cambiar o cancelar mi llamada]({{enlace_gestion}})",
      "",
      "{{firma}}",
    ].join("\n"),
  },
  enlace: {
    asunto: "El enlace de tu llamada del {{fecha}}",
    texto: [
      "Hola, {{nombre}}:",
      "",
      "Ya está listo el enlace de tu llamada del {{cuando}}.",
      "",
      "{{lugar}}",
      "",
      "Si al final no puedes a esa hora, cámbiala o cancélala aquí:",
      "[Cambiar o cancelar mi llamada]({{enlace_gestion}})",
      "",
      "{{firma}}",
    ].join("\n"),
  },
  recordatorio_24h: {
    asunto: "{{dia}} a las {{hora}} tienes tu llamada",
    texto: [
      "Hola, {{nombre}}:",
      "",
      "{{dia}}, {{fecha}}, a las {{hora}} ({{zona}}), tienes tu llamada{{con_closer?}}.",
      "",
      "{{lugar}}",
      "",
      "Si al final no puedes, cámbiala o cancélala aquí, así ese hueco le sirve a otra persona:",
      "[Cambiar o cancelar mi llamada]({{enlace_gestion}})",
      "",
      "{{firma}}",
    ].join("\n"),
  },
  recordatorio_1h: {
    asunto: "Tu llamada empieza dentro de {{falta}}",
    texto: [
      "Hola, {{nombre}}:",
      "",
      "Dentro de {{falta}}, a las {{hora}} ({{zona}}), empieza tu llamada{{con_closer?}}.",
      "",
      "{{lugar}}",
      "",
      "Conéctate desde un sitio tranquilo, mejor con el ordenador y con auriculares.",
      "",
      "{{firma}}",
    ].join("\n"),
  },
  cancelacion: {
    asunto: "Tu llamada del {{fecha}} está cancelada",
    texto: [
      "Hola, {{nombre}}:",
      "",
      "Tu llamada del {{cuando}} está cancelada.",
      "El motivo: {{motivo_equipo}}",
      "",
      "Si quieres otra hora, la eliges aquí:",
      "[Reservar otra llamada]({{enlace_reservar}})",
      "",
      "{{firma}}",
    ].join("\n"),
  },
  no_vino: {
    asunto: "¿Elegimos otra hora para tu llamada?",
    texto: [
      "Hola, {{nombre}}:",
      "",
      "Te esperábamos en tu llamada del {{fecha}} a las {{hora}} ({{zona}}).",
      "Si te surgió algo, puedes elegir otra hora aquí:",
      "[Elegir otra hora]({{enlace_reservar}})",
      "",
      "{{firma}}",
    ].join("\n"),
  },
  aviso_closer: {
    asunto: "Llamada nueva: {{nombre_completo}}, {{fecha_closer}} a las {{hora_closer}}",
    texto: [
      "{{nombre_completo}} ha reservado la llamada «{{evento}}» contigo el {{cuando_closer}}.",
      "",
      "Correo: {{email}}",
      "Teléfono: {{telefono}}",
      "",
      "{{respuestas}}",
      "",
      "{{lugar_closer}}",
    ].join("\n"),
  },
  cambio_closer: {
    asunto: "Cambio de hora: {{nombre_completo}}, {{fecha_closer}} a las {{hora_closer}}",
    texto: [
      "La llamada «{{evento}}» con {{nombre_completo}} ha cambiado de hora.",
      "Ahora es el {{cuando_closer}}.",
      "Antes era el {{antes_closer}}.",
      "",
      "Correo: {{email}}",
      "Teléfono: {{telefono}}",
      "",
      "{{respuestas}}",
      "",
      "{{lugar_closer}}",
    ].join("\n"),
  },
  cancelacion_closer: {
    asunto: "Llamada cancelada: {{nombre_completo}}, {{fecha_closer}} a las {{hora_closer}}",
    texto: [
      "La llamada «{{evento}}» con {{nombre_completo}} del {{cuando_closer}} está cancelada.",
      "Motivo: {{motivo}}",
      "",
      "La llamada ya no está en tu calendario.",
    ].join("\n"),
  },
};

export const NOMBRES_PLANTILLAS = Object.keys(PLANTILLAS) as NombrePlantilla[];

/** Las variables que se pueden usar, con lo que valen, para la ayuda del panel. */
export const VARIABLES: Record<string, string> = {
  nombre: "El nombre de pila de quien reserva: «Ana».",
  nombre_completo: "Su nombre como lo escribió: «Ana López».",
  email: "Su correo.",
  telefono: "Su teléfono, con el prefijo.",
  evento: "El nombre del evento.",
  anfitrion: "Quién ofrece la llamada, como sale en la página.",
  negocio: "El nombre del negocio (Ajustes).",
  closer: "El nombre de la persona del equipo que la atiende.",
  con_closer: "« con Ana», para escribir «tu llamada{{con_closer?}}».",
  fecha: "«jueves 4 de diciembre», en la zona de quien reserva.",
  hora: "«18:00», en su zona.",
  hora_fin: "«18:45», en su zona.",
  zona: "«hora de España», su zona.",
  dia: "«Hoy», «Mañana» o «Pasado mañana», según el día en que sale el correo.",
  falta: "Lo que falta para la llamada cuando sale el correo: «una hora», «40 minutos».",
  cuando: "«jueves 4 de diciembre, de 18:00 a 18:45 (hora de España)».",
  fecha_closer: "La fecha en la zona de la persona del equipo.",
  hora_closer: "La hora en su zona.",
  antes_closer: "El día y las horas de antes, en su zona. Solo en el aviso de cambio de hora.",
  cuando_closer: "El día y las horas en su zona.",
  lugar: "Cómo se entra: el enlace de Meet, «Ana te llamará al…» o la dirección.",
  lugar_closer: "Lo mismo, para la persona del equipo.",
  enlace_videollamada: "El enlace de la videollamada, si lo hay.",
  enlace_gestion: "Su enlace para cambiar de hora o cancelar.",
  enlace_reservar: "La página para reservar otra llamada de este evento.",
  enlace_google_calendar: "Añadir la llamada a Google Calendar.",
  enlace_ics: "Descargar el archivo para Apple, Outlook y otros calendarios.",
  respuestas: "Sus respuestas: cada pregunta con su respuesta debajo.",
  motivo_equipo: "El motivo que escribe el equipo al cancelar. Si cancela la persona, su línea no sale.",
  motivo: "El motivo de la cancelación, si lo dio.",
  firma: "La firma de Ajustes.",
};

/** La plantilla que vale para un evento: la suya si la cambió, la de por defecto si no. null si está apagada. */
export function plantillaDe(nombre: NombrePlantilla, cambios: Record<string, PlantillaEditada> | null | undefined): Plantilla | null {
  const c = cambios?.[nombre];
  if (c?.activo === false) return null;
  const base = PLANTILLAS[nombre];
  return { asunto: c?.asunto?.trim() || base.asunto, texto: c?.texto?.trim() || base.texto };
}

/** Rellena un texto con las variables. Una línea con una variable vacía (sin «?») no sale; con «?», la variable vacía
 * se quita y la línea se queda. Las líneas en blanco de más se juntan, y «a las 1 pm» sale como «a la 1 pm». */
export function rellenar(texto: string, v: Record<string, string>): string {
  const lineas: string[] = [];
  for (const linea of texto.split(/\r?\n/)) {
    let fuera = false;
    const hecha = linea.replace(/\{\{\s*([a-z_]+)(\?)?\s*\}\}/g, (_, nombre: string, opcional?: string) => {
      const valor = v[nombre] ?? "";
      if (!valor && !opcional) fuera = true;
      return valor;
    });
    if (!fuera) lineas.push(conSuArticulo(hecha));
  }
  return lineas
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const escapar = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** El texto en HTML sencillo: párrafos, saltos de línea y los [enlaces](dirección). Se lee igual sin imágenes. */
export function aHtml(texto: string, color = "#1f3a5f"): string {
  const parrafos = texto.split(/\n{2,}/).map((p) => {
    const lineas = p.split("\n").map((l) => {
      const solo = /^\[([^\]]+)\]\((https?:[^)\s]+)\)$/.exec(l.trim());
      if (solo) {
        return `<a href="${escapar(solo[2]!)}" style="display:inline-block;margin:2px 0;color:${color};font-weight:600;text-decoration:underline">${escapar(solo[1]!)}</a>`;
      }
      return escapar(l)
        .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, (_, t: string, u: string) => `<a href="${u}" style="color:${color}">${t}</a>`)
        .replace(/(^|\s)(https?:\/\/[^\s<]+)/g, (_, a: string, u: string) => `${a}<a href="${u}" style="color:${color}">${u}</a>`);
    });
    return `<p style="margin:0 0 16px">${lineas.join("<br>")}</p>`;
  });
  return `<!doctype html><html lang="es"><body style="margin:0;padding:24px;background:#ffffff"><div style="max-width:560px;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.55;color:#1a1a1a">${parrafos.join("")}</div></body></html>`;
}

/** El texto plano: los enlaces como «texto: dirección». */
export const aTextoPlano = (texto: string): string => texto.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, "$1: $2");

/** «ana maría lópez» → «Ana». El nombre de pila, con la primera en mayúscula. */
export function nombreDePila(nombre: string): string {
  const primero = nombre.trim().split(/\s+/)[0] ?? "";
  // También la segunda parte de «Ana-María», «J.Carlos» u «O'Connor».
  return primero.toLocaleLowerCase("es").replace(/(^|[^\p{L}\p{M}])(\p{L})/gu, (_, antes: string, letra: string) => antes + letra.toLocaleUpperCase("es"));
}

export type Enlaces = {
  /** https://tuweb.com */
  web: string;
  /** /reservar */
  ruta_reservar: string;
  /** https://xxxx.supabase.co/functions/v1 */
  funciones: string;
};

export const enlaceGestion = (e: Enlaces, token: string): string => `${e.web.replace(/\/$/, "")}${e.ruta_reservar}/gestionar/${encodeURIComponent(token)}`;
export const enlaceReservar = (e: Enlaces, slug: string): string => `${e.web.replace(/\/$/, "")}${e.ruta_reservar}/${encodeURIComponent(slug)}`;
export const enlaceIcs = (e: Enlaces, token: string): string => `${e.funciones.replace(/\/$/, "")}/agenda/ics?r=${encodeURIComponent(token)}`;

/** El enlace de la videollamada de una reserva: su Meet, el enlace propio de su persona o el enlace fijo del evento. */
export function enlaceVideollamada(r: Pick<Reserva, "meet_url">, evento: Pick<Evento, "ubicacion" | "ubicacion_detalle">, closer: Pick<Closer, "enlace_propio"> | null): string {
  if (r.meet_url) return r.meet_url;
  if (closer?.enlace_propio) return closer.enlace_propio;
  if (evento.ubicacion === "enlace") return evento.ubicacion_detalle;
  return "";
}

/** Cómo se entra a la llamada, para quien reserva. */
function textoLugar(evento: Evento, enlace: string, closer: string, telefono: string): string {
  if (evento.ubicacion === "telefono") return telefono ? `${closer || "Te"} ${closer ? "te llamará" : "llamaremos"} al ${telefono} a esa hora.` : "Te llamaremos por teléfono a esa hora.";
  if (evento.ubicacion === "presencial") return evento.ubicacion_detalle ? `Es en ${evento.ubicacion_detalle}.` : "";
  if (enlace) return `Entra a la hora de la llamada desde este enlace:\n${enlace}`;
  return "Te mandamos el enlace de la videollamada antes de empezar.";
}

/** «Hoy», «Mañana» o «Pasado mañana», en la zona de quien lo lee. Más lejos, la fecha. */
function diaRelativo(inicio: Date, ahora: Date, zona: string): string {
  const hoy = fechaLocal(ahora, zona);
  const clave = fechaLocal(inicio, zona).clave;
  const cerca = ["Hoy", "Mañana", "Pasado mañana"].find((_, n) => diaMas(hoy, n).clave === clave);
  return cerca ?? `El ${fechaEn(inicio, zona)}`;
}

/** Lo que falta para la llamada, como se dice. Un recordatorio que sale tarde dice lo que falta en ese momento. */
function loQueFalta(inicio: Date, ahora: Date): string {
  const minutos = Math.round((inicio.getTime() - ahora.getTime()) / MINUTO);
  if (minutos < 8) return "unos minutos";
  if (minutos < 53) return `${Math.round(minutos / 5) * 5} minutos`;
  return minutos < 90 ? "una hora" : `${Math.round(minutos / 60)} horas`;
}

/** Lo que escribe la persona no puede hacerse pasar por un enlace de la agenda: se rompe la forma [texto](dirección). */
const sinEnlaces = (t: string): string => t.replace(/\]\(/g, "] (");

/** Todas las variables de una reserva. */
export function variablesDe(d: {
  reserva: Reserva;
  evento: Evento;
  closer: Closer | null;
  ajustes: Ajustes;
  enlaces: Enlaces;
  motivo?: string | null;
  /** La hora que tenía antes, si ha cambiado. */
  antes?: string | null;
  /** El momento en que sale el correo. */
  ahora?: Date;
}): Record<string, string> {
  const { reserva: r, evento, closer, ajustes, enlaces } = d;
  const zona = r.zona || evento.zona;
  const zonaCloser = closer?.zona || evento.zona;
  const inicio = new Date(r.inicio);
  const fin = new Date(r.fin);
  const nombreCloser = r.closer_id && closer && r.asignacion === "asignada" ? closer.nombre : "";
  const enlace = enlaceVideollamada(r, evento, r.asignacion === "asignada" ? closer : null);
  const titulo = tituloLlamada(evento.nombre, nombreCloser);
  const detalles = [enlace ? `Videollamada: ${enlace}` : "", `Cambiar o cancelar: ${enlaceGestion(enlaces, r.gestion_token)}`].filter(Boolean).join("\n");
  const cal = enlacesCalendario({ titulo, inicio, fin, detalles, lugar: enlace || (evento.ubicacion === "presencial" ? evento.ubicacion_detalle : null) });
  const antes = d.antes && !Number.isNaN(Date.parse(d.antes)) ? new Date(d.antes) : null;
  const preguntas = lineasRespuestas(evento.preguntas, r.respuestas ?? {}, "\n").map(sinEnlaces);
  const ahora = d.ahora ?? new Date();
  return {
    nombre: sinEnlaces(sinDirecciones(nombreDePila(r.nombre))),
    nombre_completo: sinEnlaces(r.nombre.trim()),
    email: r.email,
    telefono: r.telefono ?? "",
    evento: evento.nombre,
    anfitrion: evento.anfitrion,
    negocio: ajustes.negocio,
    closer: nombreCloser,
    con_closer: nombreCloser ? ` con ${nombreCloser}` : "",
    fecha: fechaEn(inicio, zona),
    hora: horaLocal(inicio, zona),
    hora_fin: horaLocal(fin, zona),
    zona: `hora de ${lugarDeZona(zona)}`,
    dia: diaRelativo(inicio, ahora, zona),
    falta: loQueFalta(inicio, ahora),
    cuando: cuandoEn(inicio, fin, zona),
    fecha_closer: fechaEn(inicio, zonaCloser),
    hora_closer: horaLocal(inicio, zonaCloser),
    antes_closer: antes ? cuandoEn(antes, new Date(antes.getTime() + fin.getTime() - inicio.getTime()), zonaCloser) : "",
    cuando_closer: cuandoEn(inicio, fin, zonaCloser),
    lugar: textoLugar(evento, enlace, nombreCloser, r.telefono ?? ""),
    lugar_closer:
      evento.ubicacion === "telefono"
        ? `Le llamas al ${r.telefono ?? "teléfono que dejó"}.`
        : evento.ubicacion === "presencial"
          ? evento.ubicacion_detalle
            ? `Es en ${evento.ubicacion_detalle}.`
            : ""
          : enlace
            ? `Enlace de la videollamada: ${enlace}`
            : "",
    enlace_videollamada: enlace,
    enlace_gestion: enlaceGestion(enlaces, r.gestion_token),
    enlace_reservar: enlaceReservar(enlaces, evento.slug),
    enlace_google_calendar: cal.google,
    enlace_ics: enlaceIcs(enlaces, r.gestion_token),
    respuestas: preguntas.join("\n\n"),
    motivo: sinEnlaces((d.motivo ?? r.motivo_cancelacion ?? "").trim()),
    motivo_equipo: r.cancelada_por === "equipo" ? sinEnlaces((d.motivo ?? r.motivo_cancelacion ?? "").trim()) : "",
    firma: rellenar(ajustes.firma ?? "", { negocio: ajustes.negocio }),
  };
}

export type CorreoListo = { asunto: string; texto: string; html: string };

/** El correo listo para mandar, o null si la plantilla está apagada en ese evento. */
export function componer(nombre: NombrePlantilla, v: Record<string, string>, cambios?: Record<string, PlantillaEditada> | null, color?: string | null): CorreoListo | null {
  const p = plantillaDe(nombre, cambios);
  if (!p) return null;
  const asunto = rellenar(p.asunto, v).replace(/\s+/g, " ").trim();
  const texto = rellenar(p.texto, v);
  return { asunto, texto: aTextoPlano(texto), html: aHtml(texto, color ?? undefined) };
}

// ---------- Cuándo sale cada correo ----------

export type Suceso = "reservada" | "cambiada" | "cancelada" | "no_vino";

export type CorreoPendiente = {
  clave: string;
  plantilla: NombrePlantilla;
  reserva_id: string;
  /** «persona»: a quien reservó; «closer»: a la persona del equipo. */
  para: "persona" | "closer";
  enviar_en: string;
  motivo?: string | null;
};

/**
 * Los correos que deja un suceso de una reserva, con su clave (la misma reserva y la misma plantilla nunca salen dos
 * veces) y su hora. Los recordatorios solo si hay margen: el de 24 horas si faltan más de 24 h y media, el de 1 hora si
 * faltan más de 1 h y 10 minutos. Al enviar se vuelve a mirar la reserva: si ya no está o cambió de hora, no sale.
 */
export function correosDeSuceso(
  suceso: Suceso,
  r: Pick<Reserva, "id" | "inicio" | "closer_id" | "es_prueba">,
  ahora: Date,
  /**
   * `mismaPersona`: en un cambio de hora, la llamada la sigue atendiendo quien ya la tenía. `marca`: distingue un cambio hecho
   * en el panel de los anteriores de la misma reserva; sin ella, al volver a una hora que ya tuvo no saldría ningún aviso.
   */
  opciones: { closerAvisa?: boolean; motivo?: string | null; mismaPersona?: boolean; marca?: string | null } = {},
): CorreoPendiente[] {
  const ya = ahora.toISOString();
  const inicio = Date.parse(r.inicio);
  const salida: CorreoPendiente[] = [];
  const marca = opciones.marca ? `:${opciones.marca}` : "";
  const nuevo = (plantilla: NombrePlantilla, para: "persona" | "closer", enviar_en: string, extra = ""): CorreoPendiente => ({
    clave: `${plantilla}:${r.id}${extra}`,
    plantilla,
    reserva_id: r.id,
    para,
    enviar_en,
    ...(opciones.motivo ? { motivo: opciones.motivo } : {}),
  });
  if (suceso === "reservada" || suceso === "cambiada") {
    salida.push(nuevo(suceso === "cambiada" ? "cambio" : "confirmacion", "persona", ya, marca));
    if (inicio - 24 * HORA > ahora.getTime() + 30 * MINUTO) salida.push(nuevo("recordatorio_24h", "persona", new Date(inicio - 24 * HORA).toISOString()));
    if (inicio - HORA > ahora.getTime() + 10 * MINUTO) salida.push(nuevo("recordatorio_1h", "persona", new Date(inicio - HORA).toISOString()));
    if (r.closer_id && opciones.closerAvisa !== false) {
      salida.push(nuevo(suceso === "cambiada" && opciones.mismaPersona ? "cambio_closer" : "aviso_closer", "closer", ya, `:${r.closer_id}${marca}`));
    }
  }
  if (suceso === "cancelada") {
    salida.push(nuevo("cancelacion", "persona", ya));
    if (r.closer_id && opciones.closerAvisa !== false) salida.push(nuevo("cancelacion_closer", "closer", ya, `:${r.closer_id}`));
  }
  if (suceso === "no_vino") salida.push(nuevo("no_vino", "persona", new Date(ahora.getTime() + 30 * MINUTO).toISOString()));
  return salida;
}

/**
 * ¿Sigue valiendo un correo en el momento de enviarlo? Lo que se programó para una reserva que después se canceló, cambió
 * de hora o pasó a otra persona ya no sale. `inicio_programado` es la hora que tenía la reserva al programarlo.
 */
export function sigueValiendo(
  plantilla: NombrePlantilla,
  r: Pick<Reserva, "estado" | "inicio" | "resultado" | "closer_id">,
  datos: { inicio_programado?: string | null; closer_programado?: string | null; closer_id?: string | null; otra_futura?: boolean },
  ahora: Date,
): boolean {
  const misma = !datos.inicio_programado || Date.parse(datos.inicio_programado) === Date.parse(r.inicio);
  switch (plantilla) {
    case "confirmacion":
    case "cambio":
    case "enlace":
      return r.estado === "reservada" && misma && Date.parse(r.inicio) > ahora.getTime();
    case "recordatorio_24h":
      // Si sale tan tarde que ya toca el de una hora antes, vale ese.
      return r.estado === "reservada" && misma && Date.parse(r.inicio) > ahora.getTime() + 90 * MINUTO;
    case "recordatorio_1h":
      return r.estado === "reservada" && misma && Date.parse(r.inicio) > ahora.getTime();
    case "cambio_closer":
    case "aviso_closer":
      return r.estado === "reservada" && misma && r.closer_id === (datos.closer_programado ?? r.closer_id) && Date.parse(r.inicio) > ahora.getTime();
    case "cancelacion":
      return r.estado === "cancelada";
    case "cancelacion_closer":
      // Cancelada, o pasada a otra persona del equipo (la de antes recibe su aviso).
      return r.estado === "cancelada" || (!!datos.closer_id && r.closer_id !== datos.closer_id);
    case "no_vino":
      return r.estado === "reservada" && misma && r.resultado === "no_vino" && !datos.otra_futura;
  }
}

// ---------- El envío ----------

export type Envio = { para: string; nombre?: string | undefined; asunto: string; texto: string; html: string; responderA?: string | null; clave: string };

export interface Cartero {
  nombre: string;
  /** Los milisegundos que tienen que pasar entre un correo y el siguiente para no llegar al tope de ritmo del proveedor. */
  pausa?: number;
  enviar(e: Envio): Promise<void>;
}

/**
 * Por qué no ha salido un correo, para que la cola sepa qué hacer:
 *   «tope»        la cuenta no deja mandar más por ahora. Paran todos hasta `tras` y ninguno gasta intentos.
 *   «permiso»     el proveedor no deja entrar (el permiso se retiró, la clave no vale). Paran todos y sale en los avisos del panel.
 *   «pasajero»    el proveedor falla o no contesta. Se reintenta ese correo, cada vez más tarde.
 *   «definitivo»  esa dirección o ese mensaje no valen. Reintentarlo no lo arregla.
 */
export type FalloCorreo = "tope" | "permiso" | "pasajero" | "definitivo";

export class ErrorCorreo extends Error {
  constructor(
    message: string,
    readonly tipo: FalloCorreo,
    /** Con «tope» y «permiso», los milisegundos que hay que esperar. */
    readonly tras: number | null = null,
  ) {
    super(message);
    this.name = "ErrorCorreo";
  }
}

/** El fallo de un cartero que no dice su tipo, por el código que lleva el mensaje. */
export function tipoDeFallo(e: unknown): FalloCorreo {
  if (e instanceof ErrorCorreo) return e.tipo;
  const motivo = e instanceof Error ? e.message : String(e);
  return /\b(400|401|403|404|422)\b/.test(motivo) ? "definitivo" : "pasajero";
}

const MINUTOS_PERMISO = 10;
/** Lo que se espera a que un proveedor conteste. Sin esto, un correo colgado pararía la cola entera. */
const TIEMPO_CORREO = 15_000;

/** Una petición a un proveedor de correo, con su tiempo máximo. Un corte sale como fallo pasajero. */
async function pedirCorreo(nombre: string, pedir: typeof fetch, url: string, init: RequestInit): Promise<Response> {
  const corte = new AbortController();
  const reloj = setTimeout(() => corte.abort(), TIEMPO_CORREO);
  try {
    return await pedir(url, { ...init, signal: corte.signal });
  } catch (e) {
    throw new ErrorCorreo(`${nombre} no contesta: ${corte.signal.aborted ? `más de ${TIEMPO_CORREO / 1000} s` : e instanceof Error ? e.message : String(e)}`, "pasajero");
  } finally {
    clearTimeout(reloj);
  }
}

/** Lo que dice el proveedor que hay que esperar (Retry-After, en segundos), en milisegundos. */
const esperaDe = (r: Response): number | null => {
  const s = Number(r.headers.get("retry-after"));
  return Number.isFinite(s) && s > 0 ? s * 1000 : null;
};

/** El error de Resend o de Brevo por su código. Un tope del día se reconoce por el texto; el de ritmo, por el 429. */
async function errorDeProveedor(nombre: string, r: Response): Promise<ErrorCorreo> {
  const cuerpo = (await r.text().catch(() => "")).slice(0, 300);
  const texto = `${nombre} ${r.status}: ${cuerpo}`;
  if (r.status === 429 || r.status === 402) return new ErrorCorreo(texto, "tope", esperaDe(r) ?? (/daily|monthly|quota|credit/i.test(cuerpo) ? HORA : 30_000));
  if (r.status === 401 || r.status === 403) return new ErrorCorreo(texto, "permiso", MINUTOS_PERMISO * MINUTO);
  return new ErrorCorreo(texto, r.status >= 500 || r.status === 408 ? "pasajero" : "definitivo");
}

/** Resend (resend.com): 3.000 correos al mes gratis. RESEND_API_KEY y un remitente de un dominio verificado. */
export function carteroResend(clave: string, remitente: string, pedir: typeof fetch = fetch): Cartero {
  return {
    nombre: "resend",
    pausa: 550,
    async enviar(e) {
      const r = await pedirCorreo("Resend", pedir, "https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${clave}`, "Content-Type": "application/json", "Idempotency-Key": e.clave.slice(0, 256) },
        body: JSON.stringify({ from: remitente, to: [e.para], subject: e.asunto, html: e.html, text: e.texto, ...(e.responderA ? { reply_to: e.responderA } : {}) }),
      });
      if (!r.ok) throw await errorDeProveedor("Resend", r);
    },
  };
}

/** Brevo (brevo.com): 300 correos al día gratis. BREVO_API_KEY y un remitente verificado. */
export function carteroBrevo(clave: string, remitente: string, pedir: typeof fetch = fetch): Cartero {
  const m = /^(.*)<([^>]+)>\s*$/.exec(remitente);
  const sender = m ? { name: m[1]!.trim().replace(/^"|"$/g, ""), email: m[2]!.trim() } : { email: remitente.trim() };
  return {
    nombre: "brevo",
    async enviar(e) {
      const r = await pedirCorreo("Brevo", pedir, "https://api.brevo.com/v3/smtp/email", {
        method: "POST",
        headers: { "api-key": clave, "Content-Type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          sender,
          to: [{ email: e.para, ...(e.nombre ? { name: e.nombre } : {}) }],
          subject: e.asunto,
          htmlContent: e.html,
          textContent: e.texto,
          ...(e.responderA ? { replyTo: { email: e.responderA } } : {}),
          headers: { "X-Mailin-custom": e.clave.slice(0, 200) },
        }),
      });
      if (!r.ok) throw await errorDeProveedor("Brevo", r);
    },
  };
}

/** Sin proveedor: los correos se apuntan en el registro (y en el servidor local se ven en /local/correos). */
export function carteroConsola(guardar?: (e: Envio) => void): Cartero {
  return {
    nombre: "consola",
    async enviar(e) {
      if (guardar) guardar(e);
      else console.log(`[agenda] correo a ${e.para}: ${e.asunto}`);
    },
  };
}

/** La pasarela de Lovable hacia Gmail (el conector «Gmail» del proyecto). */
export const PASARELA_GMAIL = "https://connector-gateway.lovable.dev/google_mail/gmail/v1";
export const API_GMAIL = "https://gmail.googleapis.com/gmail/v1";

/** Base64 de un texto en UTF-8, sin depender de Buffer (vale en Deno, en Node y en el navegador). */
function base64Utf8(texto: string): string {
  const bytes = new TextEncoder().encode(texto);
  let binario = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binario += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binario);
}
const enLineas = (b64: string) => b64.replace(/.{1,76}/g, "$&\r\n");
const sinSaltos = (t: string) => t.replace(/[\r\n]+/g, " ").trim();
/** Una cabecera con tildes o eñes, codificada como pide el correo (RFC 2047). */
const cabecera = (t: string) => (/^[\x20-\x7e]*$/.test(t) ? t : `=?UTF-8?B?${base64Utf8(t)}?=`);
/** «Nombre <correo>». Un nombre sin tildes va entre comillas, para que una coma («López, Ana») no parta la dirección en dos. */
function direccion(correo: string, nombre?: string): string {
  const limpio = nombre ? sinSaltos(nombre).replace(/["<>\\]/g, "") : "";
  if (!limpio) return sinSaltos(correo);
  return `${/^[\x20-\x7e]*$/.test(limpio) ? `"${limpio}"` : cabecera(limpio)} <${sinSaltos(correo)}>`;
}

/** El correo entero en formato MIME (texto y HTML), como lo pide Gmail en users.messages.send. */
export function mensajeMime(e: Envio, remitente?: string | null): string {
  const separador = `agenda-${e.clave.replace(/[^A-Za-z0-9]/g, "").slice(0, 40)}`;
  const m = remitente ? /^(.*)<([^>]+)>\s*$/.exec(remitente) : null;
  const de = m ? direccion(m[2]!, m[1]!.trim().replace(/^"|"$/g, "")) : remitente ? sinSaltos(remitente) : null;
  const lineas = [
    ...(de ? [`From: ${de}`] : []),
    `To: ${direccion(e.para, e.nombre)}`,
    ...(e.responderA ? [`Reply-To: ${sinSaltos(e.responderA)}`] : []),
    `Subject: ${cabecera(sinSaltos(e.asunto))}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${separador}"`,
    "",
    `--${separador}`,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    enLineas(base64Utf8(e.texto)),
    `--${separador}`,
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    enLineas(base64Utf8(e.html)),
    `--${separador}--`,
    "",
  ];
  return lineas.join("\r\n");
}

/** Gmail deja mandar 60 correos por minuto a cada persona (6.000 unidades, y cada envío gasta 100): uno por segundo, con un pelo de margen. */
export const PAUSA_GMAIL = 1_050;

/**
 * Gmail: los correos salen desde la cuenta de Google conectada, sin dominio propio ni registros DNS. Unos 500 al día en
 * una cuenta de Gmail y 2.000 en Google Workspace. Dos formas: el conector «Gmail» de Lovable o el OAuth propio con el
 * permiso de enviar (docs/05-correos.md). Sin remitente, Gmail pone el nombre y la dirección de la cuenta.
 */
export function carteroGmail(t: Transporte, remitente?: string | null, pedir: typeof fetch = fetch, reloj: () => number = () => Date.now()): Cartero {
  return {
    nombre: "gmail",
    pausa: PAUSA_GMAIL,
    async enviar(e) {
      const raw = base64Utf8(mensajeMime(e, remitente)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      const cabeceras = () =>
        t.cabeceras().catch((x: unknown) => {
          const motivo = x instanceof Error ? x.message : String(x);
          if (x instanceof ErrorGoogle && x.estado === 401) throw new ErrorCorreo(`Gmail 401: ${motivo}`, "permiso", MINUTOS_PERMISO * MINUTO);
          throw new ErrorCorreo(motivo, "pasajero");
        });
      const mandar = async () => pedirCorreo("Gmail", pedir, `${t.base}/users/me/messages/send`, { method: "POST", headers: await cabeceras(), body: JSON.stringify({ raw }) });
      let r = await mandar();
      if (r.status === 401 && t.olvidarToken) {
        // El token de acceso caducó entre medias: se pide otro y se reintenta una vez.
        t.olvidarToken();
        r = await mandar();
      }
      if (r.ok) return;
      const cuerpo = (await r.text().catch(() => "")).slice(0, 600);
      // Dos topes distintos, que Gmail contesta con un 429 o con un 403. El del día («Mail sending», unos 500 correos) dice a veces
      // hasta qué hora hay que esperar; el de ritmo pasa en menos de un minuto.
      const tope = /rateLimitExceeded|dailyLimitExceeded|quotaExceeded|sending limit|too many/i.exec(cuerpo);
      if (r.status === 429 || (r.status === 403 && tope)) {
        const hasta = Date.parse(/retry after (\d{4}-\d\d-\d\dT[\d:.]+Z)/i.exec(cuerpo)?.[1] ?? "");
        const delDia = !Number.isNaN(hasta) || /mail sending|dailyLimitExceeded|sending limit/i.test(cuerpo);
        const tras = Number.isNaN(hasta) ? (esperaDe(r) ?? (delDia ? HORA : 30_000)) : Math.max(30_000, hasta - reloj());
        throw new ErrorCorreo(`Gmail 429: la cuenta llegó a su tope de envíos${delDia ? " del día" : ""}${tope ? ` (${tope[0]})` : ""}`, "tope", tras);
      }
      const texto = `Gmail ${r.status}: ${cuerpo.slice(0, 300)}`;
      if (r.status === 401 || r.status === 403 || /mail service not enabled|failedPrecondition/i.test(cuerpo)) throw new ErrorCorreo(texto, "permiso", MINUTOS_PERMISO * MINUTO);
      throw new ErrorCorreo(texto, r.status >= 500 || r.status === 408 ? "pasajero" : "definitivo");
    },
  };
}

/**
 * Cómo llegar a Gmail según los secretos. Si el proyecto tiene el conector «Gmail» de Lovable, va por él. Si no, por el
 * OAuth propio, que necesita un GOOGLE_REFRESH_TOKEN_CORREO (o el mismo GOOGLE_REFRESH_TOKEN del calendario) sacado con el
 * permiso de enviar (npm run token-google).
 */
export function transporteGmailDeEntorno(env: Record<string, string | undefined>, pedir?: typeof fetch): Transporte | null {
  const lovable = env["LOVABLE_API_KEY"];
  const conexion = env["GOOGLE_MAIL_API_KEY"] || env["GMAIL_API_KEY"];
  if (lovable && conexion) {
    return {
      nombre: "lovable",
      base: PASARELA_GMAIL,
      async cabeceras() {
        return { Authorization: `Bearer ${lovable}`, "X-Connection-Api-Key": conexion, "Content-Type": "application/json" };
      },
    };
  }
  const clientId = env["GOOGLE_CLIENT_ID"];
  const clientSecret = env["GOOGLE_CLIENT_SECRET"];
  // Con un permiso aparte para los correos, el del calendario sigue vivo si la persona cambia la contraseña de su cuenta: Google
  // retira en ese momento todos los permisos que incluyen Gmail.
  const refreshToken = env["GOOGLE_REFRESH_TOKEN_CORREO"] || env["GOOGLE_REFRESH_TOKEN"];
  if (clientId && clientSecret && refreshToken) {
    const t = transporteOAuth({ clientId, clientSecret, refreshToken }, pedir);
    return { ...t, base: API_GMAIL };
  }
  return null;
}

/**
 * El cartero que dicen los secretos: CORREO_PROVEEDOR = resend | brevo | gmail | consola. Sin él, se elige solo: Resend
 * o Brevo si está su clave, y Gmail si el proyecto tiene el conector «Gmail» de Lovable.
 */
export function carteroDeEntorno(env: Record<string, string | undefined>): Cartero | null {
  const remitente = env["CORREO_REMITENTE"] ?? "";
  const resend = env["RESEND_API_KEY"];
  const brevo = env["BREVO_API_KEY"];
  const gmailLovable = !!(env["LOVABLE_API_KEY"] && (env["GOOGLE_MAIL_API_KEY"] || env["GMAIL_API_KEY"]));
  const proveedor = env["CORREO_PROVEEDOR"] || (resend ? "resend" : brevo ? "brevo" : gmailLovable ? "gmail" : "");
  if (proveedor === "resend" && resend && remitente) return carteroResend(resend, remitente);
  if (proveedor === "brevo" && brevo && remitente) return carteroBrevo(brevo, remitente);
  if (proveedor === "gmail") {
    const t = transporteGmailDeEntorno(env);
    if (t) return carteroGmail(t, remitente || null);
  }
  if (proveedor === "consola") return carteroConsola();
  return null;
}
