// Los correos de la agenda: cuáles salen y cuándo, sus textos por defecto, cómo se rellenan y cómo se envían.
//
// Cada correo es una plantilla con asunto y texto. El texto se escribe como se lee: una línea por frase, una línea en
// blanco entre párrafos y los enlaces con la forma [texto](dirección). Las variables van entre llaves: {{nombre}}.
//   · Una línea con una variable vacía no sale («La haces con {{closer}}.» desaparece si la llamada no tiene persona).
//   · Con un interrogante, {{con_closer?}}, la variable vacía se quita y la línea se queda.
// Cada evento puede cambiar el asunto y el texto de cada plantilla, o apagarla, desde el panel (docs/05-correos.md).
import { cuandoEn, enlacesCalendario } from "./calendario.ts";
import { lugarDeZona } from "./paises.ts";
import { fechaEn, HORA, horaEn, MINUTO } from "./tiempo.ts";
import type { Ajustes, Closer, Evento, PlantillaEditada, Reserva } from "./tipos.ts";
import { lineasRespuestas } from "./validar.ts";

export type NombrePlantilla =
  | "confirmacion"
  | "cambio"
  | "recordatorio_24h"
  | "recordatorio_1h"
  | "cancelacion"
  | "no_vino"
  | "aviso_closer"
  | "cancelacion_closer";

export type Plantilla = { asunto: string; texto: string };

/** Para quién es cada plantilla y cuándo sale, tal como se enseña en el panel. */
export const DESCRIPCION_PLANTILLAS: Record<NombrePlantilla, { para: "persona" | "closer"; cuando: string }> = {
  confirmacion: { para: "persona", cuando: "Al reservar." },
  cambio: { para: "persona", cuando: "Al cambiar la llamada de hora, desde su enlace o desde el panel." },
  recordatorio_24h: { para: "persona", cuando: "24 horas antes, si reservó con más de un día de margen." },
  recordatorio_1h: { para: "persona", cuando: "1 hora antes, si reservó con más de una hora y diez minutos de margen." },
  cancelacion: { para: "persona", cuando: "Al cancelar la llamada, la cancele quien la cancele." },
  no_vino: { para: "persona", cuando: "30 minutos después de marcar «No vino» en el panel, si no ha reservado otra." },
  aviso_closer: { para: "closer", cuando: "Cuando le toca una llamada nueva." },
  cancelacion_closer: { para: "closer", cuando: "Cuando se cancela o se mueve una llamada suya." },
};

export const PLANTILLAS: Record<NombrePlantilla, Plantilla> = {
  confirmacion: {
    asunto: "Llamada reservada: {{fecha}} a las {{hora}}",
    texto: [
      "Hola, {{nombre}}:",
      "",
      "Tu llamada «{{evento}}» está reservada para el {{cuando}}.",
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
      "Tu llamada «{{evento}}» ha cambiado de hora.",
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
  recordatorio_24h: {
    asunto: "Mañana a las {{hora}} tienes tu llamada",
    texto: [
      "Hola, {{nombre}}:",
      "",
      "Mañana, {{fecha}}, a las {{hora}} ({{zona}}), tienes tu llamada «{{evento}}»{{con_closer?}}.",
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
    asunto: "Tu llamada empieza dentro de una hora",
    texto: [
      "Hola, {{nombre}}:",
      "",
      "Dentro de una hora, a las {{hora}} ({{zona}}), empieza tu llamada «{{evento}}»{{con_closer?}}.",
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
      "Tu llamada «{{evento}}» del {{cuando}} está cancelada.",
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
      "Te esperábamos en tu llamada «{{evento}}» del {{fecha}} a las {{hora}} ({{zona}}).",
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
  cancelacion_closer: {
    asunto: "Llamada cancelada: {{nombre_completo}}, {{fecha_closer}} a las {{hora_closer}}",
    texto: [
      "La llamada «{{evento}}» con {{nombre_completo}} del {{cuando_closer}} está cancelada.",
      "Motivo: {{motivo}}",
      "",
      "El evento ya no está en tu calendario.",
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
  cuando: "«jueves 4 de diciembre, de 18:00 a 18:45 (hora de España)».",
  fecha_closer: "La fecha en la zona de la persona del equipo.",
  hora_closer: "La hora en su zona.",
  cuando_closer: "El día y las horas en su zona.",
  lugar: "Cómo se entra: el enlace de Meet, «Ana te llamará al…» o la dirección.",
  lugar_closer: "Lo mismo, para la persona del equipo.",
  enlace_videollamada: "El enlace de la videollamada, si lo hay.",
  enlace_gestion: "Su enlace para cambiar de hora o cancelar.",
  enlace_reservar: "La página para reservar otra llamada de este evento.",
  enlace_google_calendar: "Añadir la llamada a Google Calendar.",
  enlace_ics: "Descargar el archivo para Apple, Outlook y otros calendarios.",
  respuestas: "Sus respuestas a las preguntas, una por línea.",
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
 * se quita y la línea se queda. Las líneas en blanco de más se juntan. */
export function rellenar(texto: string, v: Record<string, string>): string {
  const lineas: string[] = [];
  for (const linea of texto.split(/\r?\n/)) {
    let fuera = false;
    const hecha = linea.replace(/\{\{\s*([a-z_]+)(\?)?\s*\}\}/g, (_, nombre: string, opcional?: string) => {
      const valor = v[nombre] ?? "";
      if (!valor && !opcional) fuera = true;
      return valor;
    });
    if (!fuera) lineas.push(hecha);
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
  if (!primero) return "";
  return primero.charAt(0).toLocaleUpperCase("es") + primero.slice(1).toLocaleLowerCase("es");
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

/** Todas las variables de una reserva. */
export function variablesDe(d: {
  reserva: Reserva;
  evento: Evento;
  closer: Closer | null;
  ajustes: Ajustes;
  enlaces: Enlaces;
  motivo?: string | null;
}): Record<string, string> {
  const { reserva: r, evento, closer, ajustes, enlaces } = d;
  const zona = r.zona || evento.zona;
  const zonaCloser = closer?.zona || evento.zona;
  const inicio = new Date(r.inicio);
  const fin = new Date(r.fin);
  const nombreCloser = r.closer_id && closer && r.asignacion === "asignada" ? closer.nombre : "";
  const enlace = enlaceVideollamada(r, evento, r.asignacion === "asignada" ? closer : null);
  const titulo = `${evento.nombre}${nombreCloser ? ` con ${nombreCloser}` : ""}`;
  const detalles = [enlace ? `Videollamada: ${enlace}` : "", `Cambiar o cancelar: ${enlaceGestion(enlaces, r.gestion_token)}`].filter(Boolean).join("\n");
  const cal = enlacesCalendario({ titulo, inicio, fin, detalles, lugar: enlace || (evento.ubicacion === "presencial" ? evento.ubicacion_detalle : null) });
  const preguntas = lineasRespuestas(evento.preguntas, r.respuestas ?? {});
  return {
    nombre: nombreDePila(r.nombre),
    nombre_completo: r.nombre.trim(),
    email: r.email,
    telefono: r.telefono ?? "",
    evento: evento.nombre,
    anfitrion: evento.anfitrion,
    negocio: ajustes.negocio,
    closer: nombreCloser,
    con_closer: nombreCloser ? ` con ${nombreCloser}` : "",
    fecha: fechaEn(inicio, zona),
    hora: horaEn(inicio, zona),
    hora_fin: horaEn(fin, zona),
    zona: `hora de ${lugarDeZona(zona)}`,
    cuando: cuandoEn(inicio, fin, zona),
    fecha_closer: fechaEn(inicio, zonaCloser),
    hora_closer: horaEn(inicio, zonaCloser),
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
    respuestas: preguntas.join("\n"),
    motivo: (d.motivo ?? r.motivo_cancelacion ?? "").trim(),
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
  opciones: { closerAvisa?: boolean; motivo?: string | null } = {},
): CorreoPendiente[] {
  const ya = ahora.toISOString();
  const inicio = Date.parse(r.inicio);
  const salida: CorreoPendiente[] = [];
  const nuevo = (plantilla: NombrePlantilla, para: "persona" | "closer", enviar_en: string, extra = ""): CorreoPendiente => ({
    clave: `${plantilla}:${r.id}${extra}`,
    plantilla,
    reserva_id: r.id,
    para,
    enviar_en,
    ...(opciones.motivo ? { motivo: opciones.motivo } : {}),
  });
  if (suceso === "reservada" || suceso === "cambiada") {
    salida.push(nuevo(suceso === "cambiada" ? "cambio" : "confirmacion", "persona", ya));
    if (inicio - 24 * HORA > ahora.getTime() + 30 * MINUTO) salida.push(nuevo("recordatorio_24h", "persona", new Date(inicio - 24 * HORA).toISOString()));
    if (inicio - HORA > ahora.getTime() + 10 * MINUTO) salida.push(nuevo("recordatorio_1h", "persona", new Date(inicio - HORA).toISOString()));
    if (r.closer_id && opciones.closerAvisa !== false) salida.push(nuevo("aviso_closer", "closer", ya, `:${r.closer_id}`));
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
      return r.estado === "reservada" && misma && Date.parse(r.inicio) > ahora.getTime();
    case "recordatorio_24h":
    case "recordatorio_1h":
      return r.estado === "reservada" && misma && Date.parse(r.inicio) > ahora.getTime();
    case "aviso_closer":
      return r.estado === "reservada" && misma && r.closer_id === (datos.closer_programado ?? r.closer_id) && Date.parse(r.inicio) > ahora.getTime();
    case "cancelacion":
      return r.estado === "cancelada";
    case "cancelacion_closer":
      // Cancelada, o pasada a otra persona del equipo (la de antes recibe su aviso).
      return r.estado === "cancelada" || (!!datos.closer_id && r.closer_id !== datos.closer_id);
    case "no_vino":
      return r.resultado === "no_vino" && !datos.otra_futura;
  }
}

// ---------- El envío ----------

export type Envio = { para: string; nombre?: string; asunto: string; texto: string; html: string; responderA?: string | null; clave: string };

export interface Cartero {
  nombre: string;
  enviar(e: Envio): Promise<void>;
}

/** Resend (resend.com): 3.000 correos al mes gratis. RESEND_API_KEY y un remitente de un dominio verificado. */
export function carteroResend(clave: string, remitente: string, pedir: typeof fetch = fetch): Cartero {
  return {
    nombre: "resend",
    async enviar(e) {
      const r = await pedir("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${clave}`, "Content-Type": "application/json", "Idempotency-Key": e.clave.slice(0, 256) },
        body: JSON.stringify({ from: remitente, to: [e.para], subject: e.asunto, html: e.html, text: e.texto, ...(e.responderA ? { reply_to: e.responderA } : {}) }),
      });
      if (!r.ok) throw new Error(`Resend ${r.status}: ${(await r.text().catch(() => "")).slice(0, 300)}`);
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
      const r = await pedir("https://api.brevo.com/v3/smtp/email", {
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
      if (!r.ok) throw new Error(`Brevo ${r.status}: ${(await r.text().catch(() => "")).slice(0, 300)}`);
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

/** El cartero que dicen los secretos: CORREO_PROVEEDOR = resend | brevo | consola (sin él, se elige por la clave). */
export function carteroDeEntorno(env: Record<string, string | undefined>): Cartero | null {
  const remitente = env.CORREO_REMITENTE ?? "";
  const proveedor = env.CORREO_PROVEEDOR ?? (env.RESEND_API_KEY ? "resend" : env.BREVO_API_KEY ? "brevo" : "");
  if (proveedor === "resend" && env.RESEND_API_KEY && remitente) return carteroResend(env.RESEND_API_KEY, remitente);
  if (proveedor === "brevo" && env.BREVO_API_KEY && remitente) return carteroBrevo(env.BREVO_API_KEY, remitente);
  if (proveedor === "consola") return carteroConsola();
  return null;
}
