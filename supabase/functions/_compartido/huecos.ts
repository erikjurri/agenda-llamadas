// Los huecos del calendario: qué eventos de Google Calendar abren horas y qué avisos le salen a su dueña. Cálculo puro, sin
// red ni base de datos.
//
// Un evento abre hueco si se llama como dice el ajuste (por defecto «Hueco libre»), está marcado como «Libre» y tiene hora de
// inicio y de fin. Sin un evento así no se ofrece ninguna hora.
import type { Tramo } from "./disponibilidad.ts";
import { MINUTO } from "./tiempo.ts";

/** Cómo se llama el evento que abre hueco si el ajuste está vacío. */
export const NOMBRE_HUECO = "Hueco libre";

/** Un evento del calendario que se llama, o casi se llama, como el hueco. De los demás no se guarda nada. */
export type EventoHueco = Tramo & {
  titulo: string;
  /** «igual»: se llama así. «parecido»: casi («Hueco libr», «Hueco libre tarde»); no abre hueco y el panel lo avisa. */
  nombre: "igual" | "parecido";
  /** Marcado como «Libre» en Google (transparency: transparent). */
  libre: boolean;
  /** Evento de todo el día: Google los marca «Libre» él solo, así que no abren hueco (ofrecería llamadas de madrugada). */
  todo_el_dia: boolean;
};

/** Un título sin lo que no cuenta al comparar: mayúsculas, tildes, espacios, signos y emojis. */
export const normalizarTitulo = (s: string): string =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");

/** ¿Se pasa de una palabra a la otra cambiando, quitando o añadiendo una sola letra? */
function aUnaLetra(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  let fa = a.length;
  let fb = b.length;
  while (fa > i && fb > i && a[fa - 1] === b[fb - 1]) {
    fa--;
    fb--;
  }
  return fa - i <= 1 && fb - i <= 1;
}

/** Si un evento se llama como el hueco («igual»), casi («parecido») o de otra manera (null). */
export function parecidoAlHueco(titulo: string | null | undefined, nombre: string): EventoHueco["nombre"] | null {
  const t = normalizarTitulo(titulo ?? "");
  const n = normalizarTitulo(nombre) || normalizarTitulo(NOMBRE_HUECO);
  if (!t) return null;
  if (t === n) return "igual";
  if (t.includes(n) || (n.length >= 5 && aUnaLetra(t, n))) return "parecido";
  return null;
}

/** ¿Abre hueco este evento? */
export const abreHueco = (e: EventoHueco): boolean => e.nombre === "igual" && e.libre && !e.todo_el_dia && e.fin > e.inicio;

/** Junta los tramos que se pisan o se tocan: dos huecos pegados valen como uno solo. */
export function unirTramos(tramos: readonly Tramo[]): Tramo[] {
  const juntos: Tramo[] = [];
  for (const t of [...tramos].sort((a, b) => a.inicio - b.inicio)) {
    const ultimo = juntos[juntos.length - 1];
    if (ultimo && t.inicio <= ultimo.fin) ultimo.fin = Math.max(ultimo.fin, t.fin);
    else juntos.push({ inicio: t.inicio, fin: t.fin });
  }
  return juntos;
}

export type AvisoHueco = {
  tipo: "ocupado" | "todo_el_dia" | "nombre" | "corto";
  titulo: string;
  /** Cuándo es el primero y cuántos hay iguales (un evento que se repite da un solo aviso). */
  inicio: string;
  veces: number;
  /** Lo que pasa y cómo se arregla, en palabras. */
  texto: string;
};

/**
 * Los eventos que su dueña creyó que abrían hueco y no lo abren, cada uno con su arreglo. `minutos` es lo que dura su llamada
 * más corta (null si todavía no atiende ninguna).
 */
export function avisosDeHuecos(eventos: readonly EventoHueco[], nombre: string, minutos: number | null, ahora: number): AvisoHueco[] {
  const porClave = new Map<string, AvisoHueco>();
  const apuntar = (tipo: AvisoHueco["tipo"], e: EventoHueco, texto: string) => {
    const clave = `${tipo}|${e.titulo}`;
    const ya = porClave.get(clave);
    if (ya) ya.veces += 1;
    else porClave.set(clave, { tipo, titulo: e.titulo, inicio: new Date(e.inicio).toISOString(), veces: 1, texto });
  };
  const porVenir = eventos.filter((e) => e.fin > ahora).sort((a, b) => a.inicio - b.inicio);
  const unidos = unirTramos(porVenir.filter(abreHueco));
  for (const e of porVenir) {
    if (e.nombre === "parecido") {
      apuntar("nombre", e, `Este evento se llama «${e.titulo}» y no abre horas. Ponle de nombre solo «${nombre}».`);
    } else if (e.todo_el_dia) {
      apuntar("todo_el_dia", e, "Este evento es de todo el día y no abre horas. Quita «Todo el día» y ponle la hora de inicio y la de fin.");
    } else if (!e.libre) {
      apuntar("ocupado", e, "Este evento está marcado como «Ocupado» y no abre horas. Ábrelo en Google Calendar y cambia «Ocupado» por «Libre».");
    } else if (minutos !== null) {
      const entero = unidos.find((t) => t.inicio <= e.inicio && e.fin <= t.fin) ?? e;
      if (entero.fin - entero.inicio < minutos * MINUTO) {
        apuntar("corto", e, `Este hueco dura ${Math.round((entero.fin - entero.inicio) / MINUTO)} minutos y tu llamada más corta, ${minutos}. Alárgalo para que quepa.`);
      }
    }
  }
  return [...porClave.values()].sort((a, b) => a.inicio.localeCompare(b.inicio));
}
