// Cuentas de fechas y zonas horarias, sin dependencias: las usan el servidor (Deno), las pruebas (Node) y el servidor
// local. Todo se calcula con Intl, que ya trae las reglas del horario de verano de cada país.

export const MINUTO = 60_000;
export const HORA = 3_600_000;
export const DIA = 86_400_000;

// Crear un Intl.DateTimeFormat es caro: se crea uno por zona y se reutiliza. Con cien personas abriendo la agenda a la
// vez se nota.
const RELOJES = new Map<string, Intl.DateTimeFormat>();
const CALENDARIOS = new Map<string, Intl.DateTimeFormat>();

function reloj(zona: string): Intl.DateTimeFormat {
  let f = RELOJES.get(zona);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: zona,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    RELOJES.set(zona, f);
  }
  return f;
}

function calendario(zona: string): Intl.DateTimeFormat {
  let f = CALENDARIOS.get(zona);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", { timeZone: zona, year: "numeric", month: "2-digit", day: "2-digit", weekday: "short" });
    CALENDARIOS.set(zona, f);
  }
  return f;
}

/** Diferencia en milisegundos entre la hora local de `zona` y UTC en ese instante. */
function desfase(ms: number, zona: string): number {
  const partes = reloj(zona).formatToParts(new Date(ms));
  const v = (t: string) => Number(partes.find((p) => p.type === t)?.value);
  return Date.UTC(v("year"), v("month") - 1, v("day"), v("hour") % 24, v("minute"), v("second")) - Math.floor(ms / 1000) * 1000;
}

/**
 * El instante UTC de una hora local en `zona`. Dos pasadas: la primera da el desfase aproximado y la segunda lo corrige
 * cuando la hora cae cerca de un cambio de horario. Una hora que no existe (las 02:30 del día que se adelanta el reloj)
 * sale una hora más tarde, como hacen los relojes.
 */
export function aUtc(anio: number, mes: number, dia: number, hora: number, minuto: number, zona: string): Date {
  const local = Date.UTC(anio, mes - 1, dia, hora, minuto);
  let utc = local - desfase(local, zona);
  utc = local - desfase(utc, zona);
  return new Date(utc);
}

export type FechaLocal = { anio: number; mes: number; dia: number; semana: number; clave: string };

/** La fecha local (año, mes, día y día de la semana, 1 = lunes … 7 = domingo) de un instante en `zona`. */
export function fechaLocal(d: Date, zona: string): FechaLocal {
  const f = calendario(zona).formatToParts(d);
  const v = (t: string) => f.find((p) => p.type === t)?.value ?? "";
  const semana = ({ Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 } as Record<string, number>)[v("weekday")] ?? 1;
  return { anio: Number(v("year")), mes: Number(v("month")), dia: Number(v("day")), semana, clave: `${v("year")}-${v("month")}-${v("day")}` };
}

/** Un día de calendario contado desde otro (n días después; n negativo, antes). */
export function diaMas(base: { anio: number; mes: number; dia: number }, n: number): FechaLocal {
  // Cuenta de calendario pura: no hace falta Intl (es la parte que más se repite al calcular una ventana larga).
  const d = new Date(Date.UTC(base.anio, base.mes - 1, base.dia + n, 12));
  const anio = d.getUTCFullYear();
  const mes = d.getUTCMonth() + 1;
  const dia = d.getUTCDate();
  const dos = (x: number) => String(x).padStart(2, "0");
  return { anio, mes, dia, semana: d.getUTCDay() || 7, clave: `${String(anio).padStart(4, "0")}-${dos(mes)}-${dos(dia)}` };
}

/**
 * La clave AAAA-MM-DD del día local de un instante en `zona`, sin llamar a Intl en cada instante: se guarda el día en que
 * se está (de su medianoche local a la siguiente) y solo se recalcula al salir de él. Para recorrer miles de instantes.
 */
export function claveDiaEn(zona: string): (ms: number) => string {
  let ini = 0;
  let fin = -1;
  let clave = "";
  return (ms) => {
    if (ms >= ini && ms < fin) return clave;
    const f = fechaLocal(new Date(ms), zona);
    clave = f.clave;
    const s = diaMas(f, 1);
    ini = aUtc(f.anio, f.mes, f.dia, 0, 0, zona).getTime();
    fin = aUtc(s.anio, s.mes, s.dia, 0, 0, zona).getTime();
    // Una medianoche que no existe en esa zona (el reloj salta a la 01:00) se corre una hora: no se fía del tramo.
    if (fin <= ms || fechaLocal(new Date(fin - 1), zona).clave !== clave) fin = ms + 1;
    return clave;
  };
}

/** Los días hacia delante que se pueden ofrecer como máximo (lo que admite `dias_vista`). */
export const MAX_DIAS_VISTA = 365;

/** «18:30» → 1110 minutos desde las 00:00. «24:00» vale (fin del día). Lo demás, null. */
export function minutosDe(hhmm: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (min > 59) return null;
  const v = h * 60 + min;
  return v >= 0 && v <= 24 * 60 ? v : null;
}

/** ¿Es una zona horaria que conoce el sistema, como «America/Bogota»? */
export function zonaValida(zona: string | null | undefined): zona is string {
  if (!zona || zona.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zona });
    return true;
  } catch {
    return false;
  }
}

/** «18:00» de un instante en una zona, con reloj de 24 horas. Para calcular; lo que se lee en pantalla sale de `horaLocal`. */
export const horaEn = (iso: string | Date, zona: string): string =>
  new Date(iso).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: zona });

/** ¿En esa zona se dicen las horas con am y pm? En toda América sí; en España y el resto de Europa, de 0 a 24. */
const conAmPm = (zona: string) => /^(America\/|Pacific\/(Honolulu|Easter)$)/.test(zona);

/** La hora como se escribe en el país de quien la lee: «13:00» en España y «1 pm» o «4:30 pm» en Latinoamérica. */
export function horaLocal(iso: string | Date, zona: string): string {
  const h24 = horaEn(iso, zona);
  if (!conAmPm(zona)) return h24;
  const h = Number(h24.slice(0, 2)) % 24;
  const min = h24.slice(3, 5);
  return `${h % 12 || 12}${min === "00" ? "" : `:${min}`} ${h < 12 ? "am" : "pm"}`;
}

/** «a las 1 pm» se dice «a la 1 pm», y «a las 01:30», «a la 01:30». */
export const conSuArticulo = (texto: string): string => texto.replace(/\blas (?=(?:1(?::\d{2})? [ap]m|0?1:\d{2})\b)/g, "la ");

/** «jueves 4 de diciembre» (con el año si se pide) de un instante en una zona. */
export function fechaEn(iso: string | Date, zona: string, conAnio = false): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("es-ES", { timeZone: zona, weekday: "long", day: "numeric", month: "long", year: "numeric" })
      .formatToParts(new Date(iso))
      .map((x) => [x.type, x.value]),
  );
  return `${p["weekday"]} ${p["day"]} de ${p["month"]}${conAnio ? ` de ${p["year"]}` : ""}`;
}
