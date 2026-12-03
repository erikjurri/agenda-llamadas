// Las piezas de la agenda a partir de los secretos (las variables de entorno de las funciones). La lista completa, con
// qué hace cada una, está en .env.example y en docs/02-instalar.md.
import { baseAgenda, type Rpc } from "./base.ts";
import { CacheAgenda } from "./cache.ts";
import { carteroDeEntorno } from "./correos.ts";
import { googleCalendar, transporteDeEntorno } from "./google.ts";
import type { Deps } from "./reservar.ts";

export type Entorno = Record<string, string | undefined>;

/** Lo que dura entre peticiones en el mismo servidor: lo guardado de Google. Una sola por proceso. */
const cache = new CacheAgenda();

export function piezasDeEntorno(env: Entorno, rpc: Rpc) {
  const transporte = transporteDeEntorno(env);
  const funciones = (env.AGENDA_FUNCIONES || (env.SUPABASE_URL ? `${env.SUPABASE_URL.replace(/\/$/, "")}/functions/v1` : "")).replace(/\/$/, "");
  const deps: Deps = {
    base: baseAgenda(rpc),
    google: transporte ? googleCalendar(transporte) : null,
    funciones,
    web: (env.AGENDA_WEB ?? "").replace(/\/$/, ""),
    ahora: () => new Date(),
    azar: Math.random,
    log: (mensaje, detalle) => (detalle === undefined ? console.log(mensaje) : console.log(mensaje, JSON.stringify(detalle))),
    cache,
  };
  const origenes = (env.AGENDA_ORIGENES ?? "")
    .split(",")
    .map((o) => o.trim().replace(/\/$/, ""))
    .filter(Boolean);
  return {
    deps,
    origenes,
    forma: transporte?.nombre ?? null,
    cartero: carteroDeEntorno(env),
    claveCron: env.AGENDA_CRON_CLAVE ?? "",
  };
}
