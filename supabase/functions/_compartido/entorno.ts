// Las piezas de la agenda a partir de los secretos (las variables de entorno de las funciones). La lista completa, con
// qué hace cada una, está en .env.example y en docs/02-instalar.md.
import { baseAgenda, type Rpc } from "./base.ts";
import { CacheAgenda } from "./cache.ts";
import { carteroDeEntorno } from "./correos.ts";
import { googleCalendar, transporteDeEntorno } from "./google.ts";
import type { Deps } from "./reservar.ts";

export type Entorno = Record<string, string | undefined>;

/**
 * La clave de servicio de Supabase. Los proyectos nuevos la dan como SUPABASE_SECRET_KEYS (un JSON con claves
 * `sb_secret_…`); los antiguos, como SUPABASE_SERVICE_ROLE_KEY. Primero la nueva y, si no existe, la antigua.
 */
export function claveDeServicio(env: Entorno): string {
  const lista = (env["SUPABASE_SECRET_KEYS"] ?? "").trim();
  if (lista) {
    if (lista.startsWith("sb_secret_")) return lista;
    try {
      const v = JSON.parse(lista);
      if (typeof v === "string" && v) return v;
      if (v && typeof v === "object") {
        const valores = Object.entries(v as Record<string, unknown>).filter(([, x]) => typeof x === "string" && x) as [string, string][];
        const porDefecto = valores.find(([k, x]) => k === "default" && x.startsWith("sb_secret_"));
        const primera = valores.find(([, x]) => x.startsWith("sb_secret_"));
        const elegida = porDefecto ?? primera;
        if (elegida) return elegida[1];
      }
    } catch {
      // Un JSON roto no tumba la función: se cae a la clave antigua.
    }
  }
  return env["SUPABASE_SERVICE_ROLE_KEY"] ?? "";
}

/**
 * Si el origen de una petición está en la lista de AGENDA_ORIGENES. Compara protocolo, host y puerto enteros. Un patrón
 * puede llevar un comodín de subdominio, `https://*.lovable.app`: vale cualquier subdominio de ese dominio (con al menos
 * una etiqueta delante), nunca el dominio raíz ni otro dominio que solo lo contenga en el nombre.
 */
export function origenPermitido(origen: string, patrones: string[]): boolean {
  let o: URL;
  try {
    o = new URL(origen);
  } catch {
    return false;
  }
  // `origin` descarta rutas, credenciales y mayúsculas: si no coincide con lo recibido, el origen venía con añadidos.
  if (o.origin !== origen || o.origin === "null") return false;
  for (const patron of patrones) {
    if (patron === origen) return true;
    const m = /^(https?):\/\/\*\.([^/*:]+)(:\d+)?$/i.exec(patron);
    if (!m) continue;
    const [, protocolo, dominio, puerto] = m;
    if (o.protocol !== `${protocolo!.toLowerCase()}:`) continue;
    if ((puerto ?? "").replace(":", "") !== o.port) continue;
    const sufijo = `.${dominio!.toLowerCase()}`;
    if (o.hostname.length > sufijo.length && o.hostname.endsWith(sufijo)) return true;
  }
  return false;
}

/** Lo que sigue después de contestar. Supabase mantiene viva la función hasta que termina; en otro sitio, sigue mientras viva el proceso. */
export function seguir(tarea: Promise<unknown>): void {
  const nada = tarea.catch(() => undefined);
  (globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } }).EdgeRuntime?.waitUntil?.(nada);
}

/** Lo que dura entre peticiones en el mismo servidor: lo guardado de Google. Una sola por proceso. */
const cache = new CacheAgenda();

export function piezasDeEntorno(env: Entorno, rpc: Rpc) {
  const transporte = transporteDeEntorno(env);
  const funciones = (env["AGENDA_FUNCIONES"] || (env["SUPABASE_URL"] ? `${env["SUPABASE_URL"].replace(/\/$/, "")}/functions/v1` : "")).replace(/\/$/, "");
  const deps: Deps = {
    base: baseAgenda(rpc),
    google: transporte ? googleCalendar(transporte) : null,
    funciones,
    web: (env["AGENDA_WEB"] ?? "").replace(/\/$/, ""),
    ahora: () => new Date(),
    azar: Math.random,
    log: (mensaje, detalle) => (detalle === undefined ? console.log(mensaje) : console.log(mensaje, JSON.stringify(detalle))),
    cache,
    despues: seguir,
  };
  const origenes = (env["AGENDA_ORIGENES"] ?? "")
    .split(",")
    .map((o) => o.trim().replace(/\/$/, ""))
    .filter(Boolean);
  return {
    deps,
    origenes,
    forma: transporte?.nombre ?? null,
    cartero: carteroDeEntorno(env),
    claveCron: env["AGENDA_CRON_CLAVE"] ?? "",
  };
}
