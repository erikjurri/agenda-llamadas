// La conexión de la agenda con tu proyecto: la api y el aviso en directo, listos para importar.
//   import { api, pulso } from "@/agenda/conexion";
//
// En un proyecto de Lovable Cloud cambia la línea de createClient por la del cliente que ya tiene el proyecto:
//   import { supabase } from "@/integrations/supabase/client";
// así el panel usa la misma sesión que el resto de la web.
import { createClient } from "@supabase/supabase-js";
import { crearApi } from "./api.ts";
import type { FuentePulso } from "./pulso.ts";

const env = import.meta.env as Record<string, string | undefined>;
const URL_SUPABASE = env["VITE_SUPABASE_URL"] ?? "";
const CLAVE_PUBLICA = env["VITE_SUPABASE_PUBLISHABLE_KEY"] ?? env["VITE_SUPABASE_ANON_KEY"] ?? "";
/** Con el servidor local (npm run local) no hay Supabase: todo va a /functions/v1 de la misma web. */
const LOCAL = env["VITE_AGENDA_LOCAL"] === "1" || !URL_SUPABASE;

export const supabase = LOCAL ? null : createClient(URL_SUPABASE, CLAVE_PUBLICA);

export const api = crearApi({
  funciones: LOCAL ? "/functions/v1" : `${URL_SUPABASE}/functions/v1`,
  claveAnon: LOCAL ? undefined : CLAVE_PUBLICA,
  sesion: async () => (supabase ? ((await supabase.auth.getSession()).data.session?.access_token ?? null) : null),
  correoLocal: () => (LOCAL && typeof localStorage !== "undefined" ? localStorage.getItem("agenda-local-email") : null),
});

export const pulso: FuentePulso = supabase ? { supabase } : { eventos: "/functions/v1/pulso" };
export const esLocal = LOCAL;
