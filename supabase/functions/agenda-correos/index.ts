// La cola de correos: la llama pg_cron cada minuto con la cabecera x-agenda-clave (docs/05-correos.md). Manda los que ya
// tocan y salta los que ya no valen (una reserva cancelada no recibe su recordatorio).
import { createClient } from "npm:@supabase/supabase-js@2";
import { rpcSupabase } from "../_compartido/base.ts";
import { piezasDeEntorno } from "../_compartido/entorno.ts";
import { servidorCorreos } from "../_compartido/servidor.ts";

const env = Deno.env.toObject();
const cliente = createClient(env.SUPABASE_URL!, env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
const p = piezasDeEntorno(env, rpcSupabase(cliente));

Deno.serve(servidorCorreos(p.deps, { origenes: p.origenes, clave: p.claveCron, cartero: p.cartero }));
