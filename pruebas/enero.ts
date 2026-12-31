// Lo que comparten las pruebas de los días de mucha gente (enero-*.test.ts): la base y el código van con la misma hora, y
// `pasan(minutos)` adelanta los dos relojes.
import { CacheAgenda } from "../supabase/functions/_compartido/cache.ts";
import { darVuelta } from "../supabase/functions/_compartido/cola.ts";
import type { Cartero, Envio } from "../supabase/functions/_compartido/correos.ts";
import { reservar } from "../supabase/functions/_compartido/reservar.ts";
import { AHORA, baseDePrueba, depsDePrueba, GoogleDeMentira, persona, sembrar } from "./ayuda.ts";

export const LUNES_16 = "2026-12-07T15:00:00.000Z";
export const MARTES_10 = "2026-12-08T09:00:00.000Z";
export const MIERCOLES_10 = "2026-12-09T09:00:00.000Z";
export const JUEVES_10 = "2026-12-10T09:00:00.000Z";
export const BASE = "https://prueba.supabase.co/functions/v1";
export const HORA = 3_600_000;

export class Buzon implements Cartero {
  nombre = "prueba";
  enviados: Envio[] = [];
  /** Lo que lanza al mandar, si toca. */
  fallo: ((e: Envio, n: number) => Error | null) | null = null;
  intentos = 0;
  async enviar(e: Envio) {
    this.intentos += 1;
    const x = this.fallo?.(e, this.intentos);
    if (x) throw x;
    this.enviados.push(e);
  }
  a = (para: string) => this.enviados.filter((e) => e.para === para);
}

export async function preparar(o: { personas?: number; evento?: Record<string, unknown> } = {}) {
  const { pg, rpc, reloj, pasan } = await baseDePrueba(AHORA, 0);
  const s = await sembrar(rpc, { personas: o.personas ?? 1, ...(o.evento ? { evento: o.evento } : {}) });
  const google = new GoogleDeMentira(["persona1@ejemplo.com", "persona2@ejemplo.com"]);
  google.reloj = () => reloj().getTime();
  // Lo guardado de Google caduca con el mismo reloj.
  const deps = depsDePrueba(rpc, google, AHORA, { ahora: reloj, cache: new CacheAgenda(() => reloj().getTime()) });
  const buzon = new Buzon();
  const vuelta = () => darVuelta(deps, buzon);
  const hacer = async (i: number, inicio: string) => {
    const r = await reservar(deps, persona(i, inicio));
    if (!r.ok) throw new Error(`no reservó: ${r.motivo}`);
    return r;
  };
  const fila = async (id: string) => (await pg.query<Record<string, unknown>>("select * from agenda_reservas where id = $1", [id])).rows[0]!;
  const correos = async (donde = "true") => (await pg.query<{ plantilla: string; estado: string; intentos: number; error: string | null; para: string }>(`select * from agenda_correos where ${donde} order by creado_en, plantilla`)).rows;
  const hayTrabajo = async () => (await pg.query<{ si: boolean }>("select public.agenda_hay_trabajo() as si")).rows[0]!.si;
  const fallos = async () => (await deps.base.salud()).problemas.map((p) => p.que);
  return { pg, rpc, google, deps, buzon, vuelta, hacer, fila, correos, hayTrabajo, fallos, reloj, pasan, ...s };
}
