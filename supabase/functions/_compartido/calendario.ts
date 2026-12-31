// Añadir la llamada a un calendario: el archivo .ics (Apple, Outlook y cualquier otro) y los enlaces de Google
// Calendar y de Outlook. Y la línea «Tu llamada: …» en la zona de quien reserva.
import { lugarDeZona } from "./paises.ts";
import { fechaEn, horaLocal } from "./tiempo.ts";

/** Un texto de .ics (RFC 5545): barra, punto y coma, coma y saltos de línea, escapados. */
const textoDeIcs = (t: string) => t.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");

/** Las líneas de un .ics miden como mucho 75 bytes; lo que sigue va en otra línea que empieza con un espacio. */
function doblarIcs(linea: string): string {
  const cod = new TextEncoder();
  const partes: string[] = [];
  let actual = "";
  let bytes = 0;
  for (const c of linea) {
    const n = cod.encode(c).length;
    if (bytes + n > (partes.length ? 74 : 75)) {
      partes.push(actual);
      actual = "";
      bytes = 0;
    }
    actual += c;
    bytes += n;
  }
  partes.push(actual);
  return partes.join("\r\n ");
}

const utc = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

export type DatosCalendario = {
  uid: string;
  dominio: string;
  titulo: string;
  inicio: Date;
  fin: Date;
  detalles?: string | null;
  lugar?: string | null;
  /** Cancelada: el .ics lleva STATUS:CANCELLED y el calendario la quita. */
  cancelada?: boolean;
};

/** El archivo .ics de la llamada, con un aviso 15 minutos antes. */
export function textoIcs(d: DatosCalendario): string {
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//agenda-llamadas//ES",
    "CALSCALE:GREGORIAN",
    `METHOD:${d.cancelada ? "CANCEL" : "PUBLISH"}`,
    "BEGIN:VEVENT",
    `UID:${d.uid}@${d.dominio}`,
    `DTSTAMP:${utc(new Date())}`,
    `DTSTART:${utc(d.inicio)}`,
    `DTEND:${utc(d.fin)}`,
    `SUMMARY:${textoDeIcs(d.titulo)}`,
    ...(d.detalles ? [`DESCRIPTION:${textoDeIcs(d.detalles)}`] : []),
    ...(d.lugar ? [`LOCATION:${textoDeIcs(d.lugar)}`] : []),
    `STATUS:${d.cancelada ? "CANCELLED" : "CONFIRMED"}`,
    ...(d.cancelada ? [] : ["BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:Recordatorio", "TRIGGER:-PT15M", "END:VALARM"]),
    "END:VEVENT",
    "END:VCALENDAR",
  ]
    .map(doblarIcs)
    .join("\r\n");
}

/** Cómo se llama la llamada en el calendario de quien reserva. Si el nombre del evento ya dice con quién es, no se repite. */
export const tituloLlamada = (evento: string, closer: string | null | undefined): string =>
  closer && !evento.toLowerCase().includes(closer.toLowerCase()) ? `${evento} con ${closer}` : evento;

/** Los enlaces para añadir la llamada a Google Calendar y a Outlook. */
export function enlacesCalendario(e: { titulo: string; inicio: string | Date; fin: string | Date; detalles: string; lugar: string | null }): {
  google: string;
  outlook: string;
} {
  const inicio = new Date(e.inicio);
  const fin = new Date(e.fin);
  const g = new URLSearchParams({ action: "TEMPLATE", text: e.titulo, dates: `${utc(inicio)}/${utc(fin)}`, details: e.detalles, ...(e.lugar ? { location: e.lugar } : {}) });
  const o = new URLSearchParams({
    path: "/calendar/action/compose",
    rru: "addevent",
    subject: e.titulo,
    startdt: inicio.toISOString(),
    enddt: fin.toISOString(),
    body: e.detalles,
    ...(e.lugar ? { location: e.lugar } : {}),
  });
  return {
    google: `https://calendar.google.com/calendar/render?${g.toString()}`,
    outlook: `https://outlook.live.com/calendar/0/deeplink/compose?${o.toString()}`,
  };
}

/** «jueves 4 de diciembre, de 18:00 a 18:45 (hora de España)» o «…, de 1 pm a 1:45 pm (hora de Colombia)», en la zona en la que reservó. */
export function cuandoEn(inicio: string | Date, fin: string | Date, zona: string): string {
  return `${fechaEn(inicio, zona)}, de ${horaLocal(inicio, zona)} a ${horaLocal(fin, zona)} (hora de ${lugarDeZona(zona)})`;
}

/** «Tu llamada: jueves 4 de diciembre, de 1 pm a 1:45 pm (hora de Colombia)»: la primera línea del evento de Google,
 * porque Google enseña la hora en la zona de quien organiza. */
export const lineaTuLlamada = (inicio: string | Date, fin: string | Date, zona: string): string => `Tu llamada: ${cuandoEn(inicio, fin, zona)}`;
