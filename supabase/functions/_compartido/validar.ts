// Las reglas de lo que escribe quien reserva. Las mismas en la página y en el servidor: si la página dejara pasar algo
// que el servidor rechaza, la persona solo vería «No hemos podido confirmar».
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

/** «+34 600 11 22 33» → «+34 600112233». */
export const telefonoCompleto = (prefijo: string, numero: string): string => `${prefijo.trim()} ${numero.replace(/\D/g, "")}`;

/** Un nombre limpio: sin espacios de más ni saltos de línea, y con un tope de largo. */
export const limpiarTexto = (t: string, max: number): string => t.replace(/\s+/g, " ").trim().slice(0, max);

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
    const texto = typeof v === "string" ? (p.tipo === "larga" ? v.trim().slice(0, LIMITES.respuestaLarga) : limpiarTexto(v, LIMITES.respuestaCorta + 6)) : "";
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

/** Las respuestas como líneas «Pregunta: respuesta», en el orden de las preguntas, para el evento y los correos. */
export function lineasRespuestas(preguntas: Pregunta[], respuestas: Respuestas): string[] {
  return preguntas
    .filter((p) => respuestas[p.id] !== undefined)
    .map((p) => {
      const r = respuestas[p.id];
      return `${p.texto} ${Array.isArray(r) ? r.join(", ") : r}`;
    });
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
