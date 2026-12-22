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
//
// Cuando las horas salen del Google Calendar de cada persona (`abiertos`), no hay rejilla: un hueco de 16:15 a 18:00 da las
// 16:15 y, desde ahí, una hora cada `intervalo`.
import { unirTramos } from "./huecos.ts";
import { aUtc, claveDiaEn, DIA, diaMas, fechaLocal, MAX_DIAS_VISTA, MINUTO, minutosDe, zonaValida } from "./tiempo.ts";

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
  /**
   * Los huecos que esta persona abre en su Google Calendar, cada evento por separado. Si vienen, mandan sobre la semana y las
   * fechas: solo se reserva dentro de ellos, y sus horas empiezan donde empieza cada evento.
   */
  abiertos?: Tramo[];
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
  const medianoche = (f: { anio: number; mes: number; dia: number }) => aUtc(f.anio, f.mes, f.dia, 0, 0, h.zona).getTime();
  let f = diaMas(primero, 0);
  let inicioDia = medianoche(f);
  for (let i = 0; i < MAX_DIAS_VISTA + 40; i++) {
    if (inicioDia > hasta) break;
    const siguiente = diaMas(primero, i + 1);
    const inicioSiguiente = medianoche(siguiente);
    // Un día de 24 horas justas (casi todos): las horas son la medianoche más los minutos. El día que cambia el reloj
    // (23 o 25 horas) se calcula hora a hora.
    const normal = inicioSiguiente - inicioDia === DIA;
    for (const franja of franjasDelDia(h, f.clave, f.semana)) {
      const ini = minutosDe(franja.desde);
      const fin = minutosDe(franja.hasta);
      if (ini === null || fin === null || fin <= ini) continue;
      tramos.push(
        normal
          ? { inicio: inicioDia + ini * MINUTO, fin: inicioDia + fin * MINUTO }
          : {
              inicio: aUtc(f.anio, f.mes, f.dia, Math.floor(ini / 60), ini % 60, h.zona).getTime(),
              fin: aUtc(f.anio, f.mes, f.dia, Math.floor(fin / 60), fin % 60, h.zona).getTime(),
            },
      );
    }
    f = siguiente;
    inicioDia = inicioSiguiente;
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
  const dias = Math.min(MAX_DIAS_VISTA, Math.max(1, reglas.dias_vista));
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
  const zonaEvento = zonaValida(reglas.zona) ? reglas.zona : "Europe/Madrid";
  // Una zona que no existe (guardada a mano en la base) no tumba las horas de todos: esa persona usa la del evento.
  const zonaDe = new Map(equipo.map((h) => [h.closer_id, zonaValida(h.zona) ? h.zona : zonaEvento]));
  const diaDe = new Map<string, (ms: number) => string>();
  const claveDia = (zona: string) => {
    let f = diaDe.get(zona);
    if (!f) diaDe.set(zona, (f = claveDiaEn(zona)));
    return f;
  };
  const llamadas = new Map<string, { llamada: Tramo; bloqueo: Tramo }[]>();
  const porDia = new Map<string, number>();
  const delEventoPorDia = new Map<string, number>();
  const sinPersona = new Map<string, number>();
  for (const r of reservas) {
    const inicio = Date.parse(r.inicio);
    const fin = Date.parse(r.fin);
    if (Number.isNaN(inicio) || Number.isNaN(fin)) continue;
    if (r.evento_id === reglas.id) {
      const dia = claveDia(zonaEvento)(inicio);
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
    const k = `${r.closer_id}|${claveDia(zonaDe.get(r.closer_id) ?? zonaEvento)(inicio)}`;
    porDia.set(k, (porDia.get(k) ?? 0) + 1);
  }

  // Por persona, todo ordenado una vez: las horas se recorren de menor a mayor, así que cada una avanza con su puntero en
  // vez de repasar todos sus tramos en cada hora (con 365 días y una hora cada 5 minutos eran millones de comparaciones).
  const personas = equipo.map((h) => ({
    h,
    zona: zonaDe.get(h.closer_id)!,
    tramos: h.abiertos ? unirTramos(h.abiertos) : tramosDe({ ...h, zona: zonaDe.get(h.closer_id)! }, v.inicio - DIA, v.fin + DIA),
    ocupado: juntarOcupado(ocupado.get(h.closer_id) ?? []),
    llamadas: llamadas.get(h.closer_id) ?? [],
    iTramo: 0,
    iOcupado: 0,
    // Las llamadas que ya tiene en el día en que se está mirando (se recalcula solo al cambiar de día).
    dia: "",
    delDia: 0,
    claveDia: claveDia(zonaDe.get(h.closer_id)!),
  }));

  const candidatas: number[] = [];
  // Los huecos del calendario: desde el principio de cada uno (redondeado a los 5 minutos siguientes), una hora cada paso.
  const saltos = paso * MINUTO;
  for (const h of equipo) {
    for (const a of h.abiertos ?? []) {
      const primera = Math.ceil(a.inicio / (5 * MINUTO)) * 5 * MINUTO;
      const saltadas = Math.max(0, Math.ceil((v.inicio - primera) / saltos));
      for (let t = primera + saltadas * saltos; t < a.fin && t < v.fin; t += saltos) candidatas.push(t);
    }
  }
  // La rejilla del negocio, desde el día de antes (por las zonas que van por detrás) hasta el final de la ventana. Solo hace
  // falta para quien va por su horario de la semana.
  const conRejilla = equipo.some((h) => !h.abiertos);
  const hoy = fechaLocal(new Date(v.inicio), zonaEvento);
  const dias = Math.ceil((v.fin - v.inicio) / DIA) + 1;
  const inicios = [];
  for (let i = -1; conRejilla && i <= dias + 1; i++) {
    const f = diaMas(hoy, i);
    inicios.push({ f, ms: aUtc(f.anio, f.mes, f.dia, 0, 0, zonaEvento).getTime() });
  }
  for (let k = 0; k + 1 < inicios.length; k++) {
    const { f, ms } = inicios[k]!;
    // Día de 24 horas justas: la rejilla es la medianoche más cada paso. El día que cambia el reloj, hora local a hora local.
    if (inicios[k + 1]!.ms - ms === DIA) {
      for (let m = 0; m < 24 * 60; m += paso) candidatas.push(ms + m * MINUTO);
    } else {
      for (let m = 0; m < 24 * 60; m += paso) candidatas.push(aUtc(f.anio, f.mes, f.dia, Math.floor(m / 60), m % 60, zonaEvento).getTime());
    }
  }
  const vistas = new Set<number>();
  const diaEvento = claveDia(zonaEvento);

  for (const t of candidatas.sort((a, b) => a - b)) {
    if (vistas.has(t) || t < v.inicio || t >= v.fin) continue;
    vistas.add(t);
    if (reglas.tope_dia && (delEventoPorDia.get(diaEvento(t)) ?? 0) >= reglas.tope_dia) continue;
    const llamada = { inicio: t, fin: t + dur };
    const conMargen = { inicio: t - reglas.margen_antes * MINUTO, fin: t + dur + reglas.margen_despues * MINUTO };
    const libres: string[] = [];
    for (const p of personas) {
      // El último tramo de su horario que ya empezó: la llamada tiene que caber entera en él.
      while (p.iTramo + 1 < p.tramos.length && p.tramos[p.iTramo + 1]!.inicio <= llamada.inicio) p.iTramo++;
      const tramo = p.tramos[p.iTramo];
      if (!tramo || !(tramo.inicio <= llamada.inicio && llamada.fin <= tramo.fin)) continue;
      if (p.h.tope_dia) {
        const dia = p.claveDia(t);
        if (dia !== p.dia) {
          p.dia = dia;
          p.delDia = porDia.get(`${p.h.closer_id}|${dia}`) ?? 0;
        }
        if (p.delDia >= p.h.tope_dia) continue;
      }
      // Lo ocupado, el primer tramo que aún no ha terminado: si empieza antes de que acabe la llamada con sus márgenes, pisa.
      while (p.iOcupado < p.ocupado.length && p.ocupado[p.iOcupado]!.fin <= conMargen.inicio) p.iOcupado++;
      const o = p.ocupado[p.iOcupado];
      if (o && o.inicio < conMargen.fin) continue;
      if (p.llamadas.some((x) => pisa(llamada, x.bloqueo) || pisa(conMargen, x.llamada))) continue;
      libres.push(p.h.closer_id);
    }
    if (libres.length === 0) continue;
    const hora = new Date(t).toISOString();
    if (libres.length > (sinPersona.get(hora) ?? 0)) salida.set(hora, libres);
  }
  return salida;
}

/** Los tramos ocupados de Google, ordenados y con los que se pisan unidos (los que solo se tocan siguen separados). */
function juntarOcupado(tramos: readonly Tramo[]): Tramo[] {
  const juntos: Tramo[] = [];
  for (const t of [...tramos].sort((a, b) => a.inicio - b.inicio)) {
    const ultimo = juntos[juntos.length - 1];
    if (ultimo && t.inicio < ultimo.fin) ultimo.fin = Math.max(ultimo.fin, t.fin);
    else juntos.push({ ...t });
  }
  return juntos;
}

export type DiaLibre = { dia: string; huecos: string[] };

/** Las horas agrupadas por día de una zona, en orden. Cada hora una vez. */
export function porDias(libres: ReadonlyMap<string, string[]>, zona: string): DiaLibre[] {
  const dias = new Map<string, string[]>();
  const claveDia = claveDiaEn(zona);
  for (const h of [...libres.keys()].sort()) {
    const d = claveDia(Date.parse(h));
    const lista = dias.get(d);
    if (lista) lista.push(h);
    else dias.set(d, [h]);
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
