// Qué horas se ofrecen y quién está libre en cada una. Cálculo puro: sin base de datos ni red, así se prueba entero.
//
// Una hora se ofrece si al menos una persona del evento está libre en ella, y se ofrece una sola vez aunque haya tres
// libres. Una persona está libre a una hora si:
//   1. la llamada entera cabe dentro de una de sus franjas (su horario de la semana o el de esa fecha, en SU zona),
//   2. no pisa nada ocupado de su Google Calendar, con los márgenes de antes y de después del evento,
//   3. no pisa ninguna de sus reservas (de este evento o de otro), con los márgenes de las dos,
//   4. y no ha llegado a su máximo de llamadas de ese día.
// Las horas salen de una sola rejilla en la zona del negocio: cada `intervalo` minutos desde las 00:00 (sin intervalo,
// cada duración). Así tres personas libres a las 18:00 dan una sola «18:00», aunque cada una dé sus horas en su país.
import { aUtc, DIA, diaMas, fechaLocal, MINUTO, minutosDe } from "./tiempo.ts";

export type Franja = { desde: string; hasta: string };

/**
 * El horario de una persona, en su zona horaria: la semana (1 = lunes … 7 = domingo) y las fechas con otras horas. Una
 * fecha manda sobre la semana; una fecha sin franjas es «ese día no». Sin semana, solo valen las fechas.
 */
export type Horario = {
  closer_id: string;
  zona: string;
  semana: { dia: number; franjas: Franja[] }[];
  fechas: { fecha: string; franjas: Franja[] }[];
  /** Máximo de llamadas al día de esta persona, sumando todos los eventos. null: sin máximo. */
  tope_dia?: number | null;
};

/** Las reglas de un evento que deciden las horas. */
export type ReglasEvento = {
  id: string;
  /** La zona del negocio: la de la rejilla y la del máximo de llamadas del evento por día. */
  zona: string;
  /** Duración de la llamada, en minutos. */
  minutos: number;
  /** Cada cuántos minutos empieza una hora. null: la duración. */
  intervalo: number | null;
  /** Antelación mínima, en minutos. */
  antelacion_minutos: number;
  /** Cuántos días hacia delante: una ventana que se mueve, de `dias_vista` × 24 horas desde ahora. */
  dias_vista: number;
  /** Primer y último momento en que se puede reservar (opcionales), por ejemplo los días de un lanzamiento. */
  desde?: string | null;
  hasta?: string | null;
  margen_antes: number;
  margen_despues: number;
  /** Máximo de llamadas de este evento por día, sumando a todo el equipo. null: sin máximo. */
  tope_dia?: number | null;
};

/** Un tramo de tiempo, en milisegundos desde 1970. */
export type Tramo = { inicio: number; fin: number };

/** Una reserva que todavía cuenta: la hora, la persona que la atiende y los márgenes de su evento. */
export type ReservaViva = {
  id?: string;
  inicio: string;
  fin: string;
  closer_id: string | null;
  evento_id: string;
  margen_antes?: number;
  margen_despues?: number;
};

export const pisa = (a: Tramo, b: Tramo): boolean => a.inicio < b.fin && b.inicio < a.fin;

/** Las franjas de una persona en un día (clave AAAA-MM-DD y día de la semana 1-7). */
export function franjasDelDia(h: Horario, clave: string, semana: number): Franja[] {
  const fecha = h.fechas.find((f) => f.fecha === clave);
  if (fecha) return fecha.franjas;
  return h.semana.find((d) => d.dia === semana)?.franjas ?? [];
}

/**
 * Las franjas de una persona entre dos momentos, como tramos exactos, pasadas desde su zona. Las que se tocan se
 * juntan: de 22:00 a 24:00 y de 00:00 a 02:00 del día siguiente son un solo tramo, y una franja de 16:00 a 21:00 en
 * Caracas son de 21:00 a 02:00 en Madrid sin ningún problema.
 */
export function tramosDe(h: Horario, desde: number, hasta: number): Tramo[] {
  const primero = fechaLocal(new Date(desde - DIA), h.zona);
  const tramos: Tramo[] = [];
  for (let i = 0; i < 400; i++) {
    const f = diaMas(primero, i);
    if (aUtc(f.anio, f.mes, f.dia, 0, 0, h.zona).getTime() > hasta) break;
    for (const franja of franjasDelDia(h, f.clave, f.semana)) {
      const ini = minutosDe(franja.desde);
      const fin = minutosDe(franja.hasta);
      if (ini === null || fin === null || fin <= ini) continue;
      tramos.push({
        inicio: aUtc(f.anio, f.mes, f.dia, Math.floor(ini / 60), ini % 60, h.zona).getTime(),
        fin: aUtc(f.anio, f.mes, f.dia, Math.floor(fin / 60), fin % 60, h.zona).getTime(),
      });
    }
  }
  tramos.sort((a, b) => a.inicio - b.inicio);
  const juntos: Tramo[] = [];
  for (const t of tramos) {
    const ultimo = juntos[juntos.length - 1];
    if (ultimo && t.inicio <= ultimo.fin) ultimo.fin = Math.max(ultimo.fin, t.fin);
    else juntos.push({ ...t });
  }
  return juntos.filter((t) => t.fin > desde && t.inicio < hasta);
}

/** La ventana en que se ofrecen horas: desde la antelación mínima (o `desde`) hasta los días hacia delante (o `hasta`). */
export function ventana(reglas: ReglasEvento, ahora: Date): Tramo {
  const dias = Math.min(365, Math.max(1, reglas.dias_vista));
  let inicio = ahora.getTime() + Math.max(0, reglas.antelacion_minutos) * MINUTO;
  let fin = ahora.getTime() + dias * DIA;
  const desde = reglas.desde ? Date.parse(reglas.desde) : NaN;
  const hasta = reglas.hasta ? Date.parse(reglas.hasta) : NaN;
  if (!Number.isNaN(desde)) inicio = Math.max(inicio, desde);
  if (!Number.isNaN(hasta)) fin = Math.min(fin, hasta);
  return { inicio, fin };
}

/**
 * Para cada hora que se puede ofrecer (ISO en UTC), las personas libres en ella, cada una una sola vez. `ocupado` es lo
 * ocupado de Google de cada persona; `reservas`, las reservas que ocupan horas (las de todos los eventos de esas personas y
 * las de este evento que se quedaron sin persona, que restan un sitio en su hora exacta).
 */
export function libresPorHora(
  reglas: ReglasEvento,
  ahora: Date,
  equipo: Horario[],
  ocupado: ReadonlyMap<string, Tramo[]>,
  reservas: ReservaViva[],
): Map<string, string[]> {
  const dur = reglas.minutos * MINUTO;
  const paso = Math.max(5, reglas.intervalo ?? reglas.minutos);
  const v = ventana(reglas, ahora);
  const salida = new Map<string, string[]>();
  if (v.fin <= v.inicio || equipo.length === 0) return salida;

  // Las reservas de cada persona: la llamada y su bloqueo (la llamada con los márgenes de su evento), y cuántas tiene
  // cada día en su zona.
  const zonaDe = new Map(equipo.map((h) => [h.closer_id, h.zona]));
  const llamadas = new Map<string, { llamada: Tramo; bloqueo: Tramo }[]>();
  const porDia = new Map<string, number>();
  const delEventoPorDia = new Map<string, number>();
  const sinPersona = new Map<string, number>();
  for (const r of reservas) {
    const inicio = Date.parse(r.inicio);
    const fin = Date.parse(r.fin);
    if (Number.isNaN(inicio) || Number.isNaN(fin)) continue;
    if (r.evento_id === reglas.id) {
      const dia = fechaLocal(new Date(inicio), reglas.zona).clave;
      delEventoPorDia.set(dia, (delEventoPorDia.get(dia) ?? 0) + 1);
    }
    if (!r.closer_id) {
      if (r.evento_id === reglas.id) {
        const k = new Date(inicio).toISOString();
        sinPersona.set(k, (sinPersona.get(k) ?? 0) + 1);
      }
      continue;
    }
    const lista = llamadas.get(r.closer_id) ?? [];
    lista.push({
      llamada: { inicio, fin },
      bloqueo: { inicio: inicio - (r.margen_antes ?? 0) * MINUTO, fin: fin + (r.margen_despues ?? 0) * MINUTO },
    });
    llamadas.set(r.closer_id, lista);
    const k = `${r.closer_id}|${fechaLocal(new Date(inicio), zonaDe.get(r.closer_id) ?? reglas.zona).clave}`;
    porDia.set(k, (porDia.get(k) ?? 0) + 1);
  }

  const tramos = new Map(equipo.map((h) => [h.closer_id, tramosDe(h, v.inicio - DIA, v.fin + DIA)]));

  // La rejilla del negocio, desde el día de antes (por las zonas que van por detrás) hasta el final de la ventana.
  const hoy = fechaLocal(new Date(v.inicio), reglas.zona);
  const dias = Math.ceil((v.fin - v.inicio) / DIA) + 1;
  const candidatas: number[] = [];
  for (let i = -1; i <= dias; i++) {
    const f = diaMas(hoy, i);
    for (let m = 0; m < 24 * 60; m += paso) candidatas.push(aUtc(f.anio, f.mes, f.dia, Math.floor(m / 60), m % 60, reglas.zona).getTime());
  }
  const vistas = new Set<number>();

  for (const t of candidatas.sort((a, b) => a - b)) {
    if (vistas.has(t) || t < v.inicio || t >= v.fin) continue;
    vistas.add(t);
    if (reglas.tope_dia && (delEventoPorDia.get(fechaLocal(new Date(t), reglas.zona).clave) ?? 0) >= reglas.tope_dia) continue;
    const llamada = { inicio: t, fin: t + dur };
    const conMargen = { inicio: t - reglas.margen_antes * MINUTO, fin: t + dur + reglas.margen_despues * MINUTO };
    const libres: string[] = [];
    for (const h of equipo) {
      if (!(tramos.get(h.closer_id) ?? []).some((x) => x.inicio <= llamada.inicio && llamada.fin <= x.fin)) continue;
      if (h.tope_dia && (porDia.get(`${h.closer_id}|${fechaLocal(new Date(t), h.zona).clave}`) ?? 0) >= h.tope_dia) continue;
      if ((ocupado.get(h.closer_id) ?? []).some((o) => pisa(conMargen, o))) continue;
      if ((llamadas.get(h.closer_id) ?? []).some((o) => pisa(llamada, o.bloqueo) || pisa(conMargen, o.llamada))) continue;
      libres.push(h.closer_id);
    }
    const quitar = sinPersona.get(new Date(t).toISOString()) ?? 0;
    if (libres.length > quitar) salida.set(new Date(t).toISOString(), libres);
  }
  return salida;
}

export type DiaLibre = { dia: string; huecos: string[] };

/** Las horas agrupadas por día de una zona, en orden. Cada hora una vez. */
export function porDias(libres: ReadonlyMap<string, string[]>, zona: string): DiaLibre[] {
  const dias = new Map<string, string[]>();
  for (const h of [...libres.keys()].sort()) {
    const d = fechaLocal(new Date(h), zona).clave;
    dias.set(d, [...(dias.get(d) ?? []), h]);
  }
  return [...dias.entries()].map(([dia, huecos]) => ({ dia, huecos }));
}

export type Reparto = "azar" | "equilibrado";

/**
 * A quién le toca una reserva entre las personas libres. «azar»: una cualquiera, como Calendly. «equilibrado»: la que
 * tiene menos reservas por venir de este evento (y, si empatan, al azar), para que el reparto quede parejo.
 */
export function ordenDeReparto(libres: readonly string[], reparto: Reparto, cuenta: ReadonlyMap<string, number>, azar: () => number): string[] {
  const barajadas = [...libres];
  for (let i = barajadas.length - 1; i > 0; i--) {
    const j = Math.min(i, Math.floor(azar() * (i + 1)));
    [barajadas[i], barajadas[j]] = [barajadas[j]!, barajadas[i]!];
  }
  if (reparto === "equilibrado") barajadas.sort((a, b) => (cuenta.get(a) ?? 0) - (cuenta.get(b) ?? 0));
  return barajadas;
}

/** Cuántas reservas por venir tiene cada persona en este evento: lo que usa el reparto «equilibrado». */
export function reservasPorPersona(reservas: ReservaViva[], evento: string, ahora: Date): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of reservas) {
    if (!r.closer_id || r.evento_id !== evento || Date.parse(r.inicio) < ahora.getTime()) continue;
    m.set(r.closer_id, (m.get(r.closer_id) ?? 0) + 1);
  }
  return m;
}
