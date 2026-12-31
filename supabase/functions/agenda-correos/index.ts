// La cola: correos, lo que se quedó a medias con Google y lo que se toca en Google Calendar. La llama pg_cron cada 20 segundos si hay algo
// que hacer, con la cabecera x-agenda-clave (supabase/cron.sql), y la propia agenda después de cada reserva. Detalle en docs/05-correos.md.
import { createClient } from "npm:@supabase/supabase-js@2";
import { rpcSupabase } from "../_compartido/base.ts";
import { claveDeServicio, piezasDeEntorno, seguir } from "../_compartido/entorno.ts";
import { servidorCorreos } from "../_compartido/servidor.ts";

const env = Deno.env.toObject();
const cliente = createClient(env.SUPABASE_URL!, claveDeServicio(env), { auth: { persistSession: false, autoRefreshToken: false } });
const p = piezasDeEntorno(env, rpcSupabase(cliente));
const atender = servidorCorreos(p.deps, { origenes: p.origenes, clave: p.claveCron, cartero: p.cartero });

Deno.serve((req) => {
  const respuesta = atender(req);
  // Quien la llama deja de esperar a los pocos segundos. La vuelta sigue hasta el final.
  seguir(respuesta);
  return respuesta;
});
