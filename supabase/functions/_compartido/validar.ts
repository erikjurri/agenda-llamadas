// Las reglas de lo que escribe quien reserva. Las mismas en la página y en el servidor: si la página dejara pasar algo
// que el servidor rechaza, la persona solo vería «No hemos podido confirmar».
import { codigoDePais, paisDePrefijo } from "./paises.ts";
import type { Pregunta } from "./tipos.ts";

export const LIMITES = { nombre: 120, email: 254, telefono: 20, respuestaCorta: 300, respuestaLarga: 2000, motivo: 500 } as const;

/** ¿Es un correo al que se puede mandar la invitación? */
export function correoValido(v: string): boolean {
  const t = v.trim();
  const m =
    /^([A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*)@((?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,63})$/.exec(t);
  return t.length <= LIMITES.email && !!m && (m[1]?.length ?? 0) <= 64;
}

/** «+34» o «+1»: el signo más y de 1 a 4 cifras. */
export const prefijoValido = (p: string): boolean => /^\+\d{1,4}$/.test(p.trim());

/** El número sin el prefijo: de 6 a 15 cifras (se admiten espacios, guiones, puntos y paréntesis al escribirlo). */
export function numeroValido(n: string): boolean {
  if (!/^[\d\s().-]*$/.test(n)) return false;
  const cifras = n.replace(/\D/g, "");
  return cifras.length >= 6 && cifras.length <= 15;
}

/** Escrito con el prefijo delante: «+34 …», «(+34) …» o «0034…». */
export const llevaPrefijo = (t: string): boolean => /^[\s(]*(\+|00)/.test(t);

/**
 * Un teléfono escrito entero, partido en prefijo y número. Acepta «+34 600 11 22 33», «(+34) 600…» y «0034600112233», de cualquier país. Sin
 * prefijo, lo deja vacío en lugar de suponer un país. null si no es un teléfono.
 */
export function partirTelefono(t: string): { prefijo: string; numero: string } | null {
  if (!/^[\s(]*\+?[\d\s().-]+$/.test(t)) return null;
  const cifras = t.replace(/\D/g, "");
  if (!llevaPrefijo(t)) return numeroValido(cifras) ? { prefijo: "", numero: cifras } : null;
  const internacional = cifras.replace(/^00/, "");
  const codigo = codigoDePais(internacional);
  if (!codigo) return null;
  const numero = internacional.slice(codigo.length);
  return numeroValido(numero) ? { prefijo: `+${codigo}`, numero } : null;
}

/** Los países en los que el 0 de delante es parte del número y también se marca desde fuera: Italia y algunos más. */
const CON_SU_CERO = ["39", "378", "225", "241", "242"];

/** Sin lo que solo se marca dentro del país: el 0 de delante; en México, el 01, el 044 y el 1 de antes; en Argentina, el 15. */
function sinLoDeDentro(codigo: string, n: string): string {
  if (codigo === "52") return n.replace(/^0*(?:1|44|45)?(?=[2-9]\d{9}$)/, "");
  if (codigo === "54") return n.replace(/^0+/, "").replace(/^9?(11(?=15\d{8}$)|[23]\d\d(?=15\d{7}$)|[23]\d{3}(?=15\d{6}$))15/, "9$1");
  return CON_SU_CERO.includes(codigo) ? n : n.replace(/^0+/, "");
}

/**
 * El número como va detrás de su prefijo, para poder llamar y escribir por WhatsApp. Mucha gente lo escribe como lo marca en su país
 * («0412…» en Venezuela, «044 55…» en México, «011 15…» en Argentina) o repite el prefijo, y así no se llega a nadie.
 */
export function numeroLimpio(prefijo: string, numero: string): string {
  const codigo = prefijo.replace(/\D/g, "");
  const [min, max] = paisDePrefijo(prefijo)?.cifras ?? [0, Infinity];
  const n = sinLoDeDentro(codigo, numero.replace(/\D/g, ""));
  const entero = n.replace(/^0+/, "");
  // Con tantas cifras como caben o más, y empezando por el prefijo de su país, lo de delante es el prefijo escrito sin el «+».
  if (n.length >= max && entero.startsWith(codigo)) {
    const sin = sinLoDeDentro(codigo, entero.slice(codigo.length));
    if (sin.length >= min && sin.length <= max) return sin;
  }
  return n;
}

/** Lo que falla en un teléfono, dicho a quien lo escribe, o null si está bien. */
export function falloDelTelefono(prefijo: string, numero: string): string | null {
  if (!prefijo.trim()) return "Escribe tu número con el prefijo de tu país delante, empezando por +.";
  if (!prefijoValido(prefijo)) return "Elige el prefijo de tu país.";
  if (!numeroValido(numero)) return "Revisa el número: de 6 a 15 cifras, sin el prefijo.";
  const [min, max] = paisDePrefijo(prefijo)?.cifras ?? [6, 15];
  const tiene = numeroLimpio(prefijo, numero).length;
  if (tiene >= min && tiene <= max) return null;
  return `Con el prefijo ${prefijo.trim()} el número tiene ${min === max ? min : max - min === 1 ? `${min} o ${max}` : `de ${min} a ${max}`} cifras, y el tuyo tiene ${tiene}.`;
}

/** «+34» y «600 11 22 33» → «+34 600112233». */
export const telefonoCompleto = (prefijo: string, numero: string): string => `${prefijo.trim()} ${numeroLimpio(prefijo, numero)}`;

/** Un nombre limpio: sin espacios de más ni saltos de línea, y con un tope de largo. */
export const limpiarTexto = (t: string, max: number): string => guardable(t.replace(/\s+/g, " ").trim().slice(0, max));

/** Sin lo que Postgres no puede guardar: el carácter nulo y la mitad suelta de un emoji. */
function guardable(t: string): string {
  return t.replace(/[\p{Cs}\u0000]/gu, "");
}

/**
 * Un nombre de persona: dos letras o más y sin direcciones web. La confirmación y la invitación salen de la cuenta del equipo hacia el
 * correo que se ponga, así que un enlace escrito en el nombre le llegaría a cualquiera como si lo mandara el equipo.
 */
export const nombreValido = (t: string): boolean => t.trim().length >= 2 && !/https?:|www\.|\/\/|[[\]<>{}]/i.test(t);

/** Lo que escribe quien reserva, para lo que le llega a esa persona: sin enlaces, sin etiquetas y sin direcciones que el correo convierta en enlace («premio.xyz»). */
export const sinDirecciones = (t: string): string => t.replace(/(?:https?:\/\/|www\.)\S+/gi, "(enlace)").replace(/[<>]/g, "").replace(/\.(?=\p{L}{2})/gu, ". ");

export type Respuestas = Record<string, string | string[]>;

/**
 * Las respuestas de las preguntas de un evento, comprobadas: solo las preguntas que existen, las opciones que existen
 * (u «Otro: …» si la pregunta lo admite), el largo de cada texto y las obligatorias. Devuelve los errores por pregunta.
 * Con `cambio` (la persona cambia de hora una reserva que ya tenía), nada bloquea: una pregunta obligatoria añadida
 * después de reservar, o una opción que ya no existe, no puede impedir que cambie de hora. Lo que ya no vale se omite.
 */
export function validarRespuestas(preguntas: Pregunta[], entrada: unknown, opciones: { cambio?: boolean } = {}): { respuestas: Respuestas; errores: Record<string, string> } {
  const datos = (entrada && typeof entrada === "object" ? entrada : {}) as Record<string, unknown>;
  const respuestas: Respuestas = {};
  const errores: Record<string, string> = {};
  for (const p of preguntas) {
    const v = datos[p.id];
    const otraValida = (s: string) => p.otro && /^Otro: .+/.test(s) && s.length <= LIMITES.respuestaCorta + 6;
    if (p.tipo === "varias") {
      const lista = (Array.isArray(v) ? v : []).filter((x): x is string => typeof x === "string").map((x) => limpiarTexto(x, LIMITES.respuestaCorta + 6));
      const buenas = [...new Set(lista.filter((x) => p.opciones.includes(x) || otraValida(x)))];
      if (buenas.length) respuestas[p.id] = buenas;
      else if (p.obligatoria) errores[p.id] = "Elige al menos una opción.";
      continue;
    }
    const texto = typeof v === "string" ? (p.tipo === "larga" ? guardable(v.trim().slice(0, LIMITES.respuestaLarga)) : limpiarTexto(v, LIMITES.respuestaCorta + 6)) : "";
    if (p.tipo === "una") {
      if (texto && (p.opciones.includes(texto) || otraValida(texto))) respuestas[p.id] = texto;
      else if (p.obligatoria || texto) errores[p.id] = "Elige una opción.";
      continue;
    }
    if (texto) respuestas[p.id] = texto;
    else if (p.obligatoria) errores[p.id] = "Escribe tu respuesta.";
  }
  return { respuestas, errores: opciones.cambio ? {} : errores };
}

/** Cada pregunta con su respuesta, en el orden del formulario, para el evento de Google, el resumen del CRM y los correos. */
export function lineasRespuestas(preguntas: Pregunta[], respuestas: Respuestas, union = " "): string[] {
  return preguntas
    .filter((p) => respuestas[p.id] !== undefined)
    .map((p) => {
      const r = respuestas[p.id];
      return `${p.texto}${union}${Array.isArray(r) ? r.join(", ") : r}`;
    });
}

/** De dónde viene la persona (las UTM, el identificador del anuncio…): hasta 12 textos cortos con nombres sencillos. */
export function origenDe(v: unknown): Record<string, string> {
  const origen: Record<string, string> = {};
  if (!v || typeof v !== "object") return origen;
  for (const [k, x] of Object.entries(v as Record<string, unknown>).slice(0, 12)) {
    if (/^[a-z_]{1,40}$/.test(k) && typeof x === "string") origen[k] = guardable(x.slice(0, 200));
  }
  return origen;
}

/** Compara la clave recibida con la esperada en un tiempo que no depende de dónde difieren. Sin clave puesta, nunca coincide. */
export function claveCorrecta(recibida: string, esperada: string): boolean {
  if (!esperada || recibida.length !== esperada.length) return false;
  let d = 0;
  for (let i = 0; i < esperada.length; i++) d |= recibida.charCodeAt(i) ^ esperada.charCodeAt(i);
  return d === 0;
}

/** Una clave secreta imposible de adivinar: 24 bytes al azar en base64url (32 caracteres). */
export function claveSecreta(): string {
  const b = new Uint8Array(24);
  crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export const esUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
export const esClaveGestion = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{20,64}$/.test(v);
export const esSlug = (v: unknown): v is string => typeof v === "string" && /^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$/.test(v);
