// Lo que dice cada bloque plegado del editor de un evento, para no tener que abrirlo.
import { NOMBRES_PLANTILLAS } from "../../../supabase/functions/_compartido/correos.ts";
import { lugarDeZona } from "../../../supabase/functions/_compartido/paises.ts";
import type { PlantillaEditada, Ubicacion } from "../../../supabase/functions/_compartido/tipos.ts";

const unir = (partes: (string | false | null | undefined)[]): string => partes.filter(Boolean).join(" · ");

/** El texto cortado a `max` caracteres por el final de una palabra, con «…» si no cabe. */
function recortar(texto: string, max: number): string {
  const limpio = texto.trim();
  return limpio.length > max ? `${limpio.slice(0, max).replace(/[\s,.;:]+\S*$/, "")}…` : limpio;
}

/** «Ana Ruiz, Lucía Sanz y Marta Gil». */
function lista(nombres: readonly string[]): string {
  return nombres.length < 2 ? (nombres[0] ?? "") : `${nombres.slice(0, -1).join(", ")} y ${nombres[nombres.length - 1]}`;
}

/** «Llamada de valoración · Acepta llamadas». */
export const resumenBasico = (e: { nombre: string; activo: boolean }): string => unir([e.nombre.trim() || "Sin nombre", e.activo ? "Acepta llamadas" : "No acepta llamadas"]);

function margenes(antes: number, despues: number): string {
  if (!antes && !despues) return "Sin margen entre llamadas";
  if (antes && despues) return antes === despues ? `Margen de ${antes} min antes y después` : `Margen de ${antes} min antes y ${despues} min después`;
  return antes ? `Margen de ${antes} min antes` : `Margen de ${despues} min después`;
}

/** «30 min · Aviso de 2 h · Próximos 21 días · Sin máximo al día · Margen de 10 min después · Hora de España». */
export function resumenHoras(e: {
  minutos: number;
  antelacion_horas: string;
  dias_vista: number;
  dias_vista_max?: string;
  tope_dia: string;
  margen_antes: number;
  margen_despues: number;
  zona: string;
  desde: string;
  hasta: string;
}): string {
  const aviso = Number(e.antelacion_horas || 0);
  return unir([
    `${e.minutos} min`,
    aviso > 0 ? `Aviso de ${String(aviso).replace(".", ",")} h` : "Sin aviso mínimo",
    e.dias_vista === 1 ? "Solo las próximas 24 horas" : `Próximos ${e.dias_vista} días`,
    Number(e.dias_vista_max || 0) > e.dias_vista && `Hasta ${e.dias_vista_max} si se llenan`,
    e.tope_dia ? `Máximo ${e.tope_dia} al día` : "Sin máximo al día",
    margenes(e.margen_antes, e.margen_despues),
    `Hora de ${lugarDeZona(e.zona)}`,
    (e.desde || e.hasta) && "Con fechas de apertura o cierre",
  ]);
}

const LUGARES: Record<Ubicacion, string> = { meet: "Google Meet", enlace: "Enlace fijo", telefono: "Por teléfono", presencial: "En persona" };
const TELEFONO = { obligatorio: "Teléfono obligatorio", opcional: "Teléfono opcional", no: "Sin teléfono" } as const;

/** «Google Meet · Teléfono obligatorio · 5 preguntas · Una llamada por persona». */
export function resumenFormulario(e: { ubicacion: Ubicacion; telefono: keyof typeof TELEFONO; preguntas: readonly unknown[]; una_por_persona: boolean }): string {
  const n = e.preguntas.length;
  return unir([LUGARES[e.ubicacion], TELEFONO[e.telefono], n === 0 ? "Sin preguntas" : n === 1 ? "1 pregunta" : `${n} preguntas`, e.una_por_persona && "Una llamada por persona"]);
}

/** La primera línea del texto de la confirmación, y si lleva a otra página. */
export function resumenDespues(e: { confirmacion: string; redirigir_url: string; invitar_google: boolean }): string {
  const linea = e.confirmacion.split("\n").find((l) => l.trim());
  return unir([linea ? `«${recortar(linea, 70)}»` : "Sin texto en la confirmación", e.redirigir_url.trim() && "Lleva a tu página de gracias", e.invitar_google ? "Google invita a quien reserva" : "Sin invitación de Google"]);
}

/** «Ana Ruiz y Lucía Sanz», o «4 personas» si no caben sus nombres. */
export function resumenPersonas(elegidas: readonly { nombre: string; activo: boolean }[]): string {
  const activas = elegidas.filter((c) => c.activo);
  if (activas.length === 0) return elegidas.length ? "Nadie recibe llamadas ahora" : "Nadie todavía";
  return activas.length > 3 ? `${activas.length} personas` : lista(activas.map((c) => c.nombre));
}

/** «Se envían los 9 · 2 con tu texto». */
export function resumenCorreos(correos: Readonly<Record<string, PlantillaEditada>>): string {
  const total = NOMBRES_PLANTILLAS.length;
  const apagados = NOMBRES_PLANTILLAS.filter((n) => correos[n]?.activo === false).length;
  const cambiados = NOMBRES_PLANTILLAS.filter((n) => correos[n]?.texto || correos[n]?.asunto).length;
  return unir([apagados === 0 ? `Se envían los ${total}` : apagados === total ? "Todos apagados" : `Se envían ${total - apagados} de ${total}`, cambiados > 0 && `${cambiados} con tu texto`]);
}
