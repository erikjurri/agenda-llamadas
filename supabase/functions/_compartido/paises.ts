// Países: su prefijo de teléfono, su zona horaria habitual y cómo se nombran. Sirve para el campo del teléfono, para
// avisar cuando alguien elige una hora en una zona y su teléfono es de un país con otra hora, y para escribir «hora de
// España» o «hora de Colombia» en los correos y en la invitación.

export type Pais = {
  /** Código ISO de dos letras. */
  codigo: string;
  nombre: string;
  prefijo: string;
  /** La zona habitual (en los países con varias, la de la capital). */
  zona: string;
  /** Otras zonas del país que valen igual para el aviso. */
  otras?: string[];
  /** Cifras del número sin el prefijo, móvil o fijo: mínimo y máximo. */
  cifras?: [number, number];
};

export const PAISES: readonly Pais[] = [
  { codigo: "ES", nombre: "España", prefijo: "+34", zona: "Europe/Madrid", otras: ["Atlantic/Canary", "Africa/Ceuta"], cifras: [9, 9] },
  { codigo: "MX", nombre: "México", prefijo: "+52", zona: "America/Mexico_City", otras: ["America/Cancun", "America/Merida", "America/Monterrey", "America/Chihuahua", "America/Mazatlan", "America/Hermosillo", "America/Tijuana", "America/Bahia_Banderas", "America/Matamoros", "America/Ciudad_Juarez", "America/Ojinaga"], cifras: [10, 10] },
  { codigo: "AR", nombre: "Argentina", prefijo: "+54", zona: "America/Argentina/Buenos_Aires", otras: ["America/Buenos_Aires", "America/Argentina/Cordoba", "America/Argentina/Mendoza", "America/Argentina/Salta", "America/Argentina/Tucuman", "America/Argentina/Ushuaia"], cifras: [10, 11] },
  { codigo: "CO", nombre: "Colombia", prefijo: "+57", zona: "America/Bogota", cifras: [10, 10] },
  { codigo: "CL", nombre: "Chile", prefijo: "+56", zona: "America/Santiago", otras: ["America/Punta_Arenas"], cifras: [9, 9] },
  { codigo: "PE", nombre: "Perú", prefijo: "+51", zona: "America/Lima", cifras: [8, 9] },
  { codigo: "VE", nombre: "Venezuela", prefijo: "+58", zona: "America/Caracas", cifras: [10, 10] },
  { codigo: "EC", nombre: "Ecuador", prefijo: "+593", zona: "America/Guayaquil", cifras: [8, 9] },
  { codigo: "UY", nombre: "Uruguay", prefijo: "+598", zona: "America/Montevideo", cifras: [8, 9] },
  { codigo: "PY", nombre: "Paraguay", prefijo: "+595", zona: "America/Asuncion", cifras: [8, 9] },
  { codigo: "BO", nombre: "Bolivia", prefijo: "+591", zona: "America/La_Paz", cifras: [8, 8] },
  { codigo: "CR", nombre: "Costa Rica", prefijo: "+506", zona: "America/Costa_Rica", cifras: [8, 8] },
  { codigo: "DO", nombre: "República Dominicana", prefijo: "+1", zona: "America/Santo_Domingo", cifras: [10, 10] },
  { codigo: "GT", nombre: "Guatemala", prefijo: "+502", zona: "America/Guatemala", cifras: [8, 8] },
  { codigo: "PA", nombre: "Panamá", prefijo: "+507", zona: "America/Panama", cifras: [7, 8] },
  { codigo: "SV", nombre: "El Salvador", prefijo: "+503", zona: "America/El_Salvador", cifras: [8, 8] },
  { codigo: "HN", nombre: "Honduras", prefijo: "+504", zona: "America/Tegucigalpa", cifras: [8, 8] },
  { codigo: "NI", nombre: "Nicaragua", prefijo: "+505", zona: "America/Managua", cifras: [8, 8] },
  { codigo: "PR", nombre: "Puerto Rico", prefijo: "+1", zona: "America/Puerto_Rico", cifras: [10, 10] },
  { codigo: "CU", nombre: "Cuba", prefijo: "+53", zona: "America/Havana", cifras: [8, 8] },
  { codigo: "US", nombre: "Estados Unidos", prefijo: "+1", zona: "America/New_York", otras: ["America/Chicago", "America/Denver", "America/Phoenix", "America/Los_Angeles", "America/Anchorage", "Pacific/Honolulu", "America/Detroit", "America/Indiana/Indianapolis"], cifras: [10, 10] },
  { codigo: "CA", nombre: "Canadá", prefijo: "+1", zona: "America/Toronto", otras: ["America/Vancouver", "America/Edmonton", "America/Winnipeg", "America/Halifax", "America/St_Johns", "America/Montreal"], cifras: [10, 10] },
  { codigo: "BR", nombre: "Brasil", prefijo: "+55", zona: "America/Sao_Paulo", cifras: [10, 11] },
  { codigo: "PT", nombre: "Portugal", prefijo: "+351", zona: "Europe/Lisbon", otras: ["Atlantic/Madeira", "Atlantic/Azores"], cifras: [9, 9] },
  { codigo: "AD", nombre: "Andorra", prefijo: "+376", zona: "Europe/Andorra", cifras: [6, 9] },
  { codigo: "FR", nombre: "Francia", prefijo: "+33", zona: "Europe/Paris", cifras: [9, 9] },
  { codigo: "IT", nombre: "Italia", prefijo: "+39", zona: "Europe/Rome", cifras: [8, 11] },
  { codigo: "DE", nombre: "Alemania", prefijo: "+49", zona: "Europe/Berlin", cifras: [8, 12] },
  { codigo: "GB", nombre: "Reino Unido", prefijo: "+44", zona: "Europe/London", cifras: [9, 10] },
  { codigo: "IE", nombre: "Irlanda", prefijo: "+353", zona: "Europe/Dublin", cifras: [7, 9] },
  { codigo: "CH", nombre: "Suiza", prefijo: "+41", zona: "Europe/Zurich", cifras: [9, 9] },
  { codigo: "BE", nombre: "Bélgica", prefijo: "+32", zona: "Europe/Brussels", cifras: [8, 9] },
  { codigo: "NL", nombre: "Países Bajos", prefijo: "+31", zona: "Europe/Amsterdam", cifras: [9, 9] },
];

const LUGARES_SUELTOS: Record<string, string> = {
  "Atlantic/Canary": "Canarias",
  "America/Los_Angeles": "Los Ángeles",
  "America/Chicago": "Chicago",
  "America/Denver": "Denver",
  "America/Phoenix": "Phoenix",
  "America/Vancouver": "Vancouver",
};

/** El país de un código ISO («ES»), o null. */
export const paisDe = (codigo: string | null | undefined): Pais | null => PAISES.find((p) => p.codigo === codigo) ?? null;

/** El país más probable de un prefijo («+34»). Los que comparten prefijo (+1) devuelven el primero de la lista. */
export const paisDePrefijo = (prefijo: string): Pais | null => PAISES.find((p) => p.prefijo === prefijo.trim()) ?? null;

/**
 * El prefijo con el que empieza un número escrito entero, sin el «+»: «46701234567» es del 46. Vale para cualquier país del mundo, esté o no en
 * la lista: hay dos prefijos de una cifra, unos cuantos de dos, y todos los demás son de tres. null si no empieza por ninguno.
 */
export const codigoDePais = (cifras: string): string | null => /^(?:[17]|2[07]|3[0-469]|4[013-9]|5[1-8]|6[0-6]|8[1246]|9[0-58]|[2-9]\d\d)/.exec(cifras)?.[0] ?? null;

/** Cómo se nombra una zona en los textos: «España», «Colombia», «Canarias»… o la ciudad de su nombre. */
export function lugarDeZona(zona: string): string {
  const pais = PAISES.find((p) => p.zona === zona);
  return pais?.nombre ?? LUGARES_SUELTOS[zona] ?? (zona.split("/").pop() ?? zona).replace(/_/g, " ");
}

/** El país de una zona, si la zona es la habitual o una de las suyas. */
export function paisDeZona(zona: string): Pais | null {
  return PAISES.find((p) => p.zona === zona || p.otras?.includes(zona)) ?? null;
}
