// La función pública de la agenda: horas, reservar, cambiar, cancelar y el .ics. Sin sesión (verify_jwt = false en
// supabase/config.toml): la usa cualquiera que abra la página de reservar. Detalle en docs/04-como-funciona.md.
import { createClient } from "npm:@supabase/supabase-js@2";
import { rpcSupabase } from "../_compartido/base.ts";
import { claveDeServicio, piezasDeEntorno } from "../_compartido/entorno.ts";
import { servidorPublico } from "../_compartido/servidor.ts";

const env = Deno.env.toObject();
const cliente = createClient(env.SUPABASE_URL!, claveDeServicio(env), { auth: { persistSession: false, autoRefreshToken: false } });
const p = piezasDeEntorno(env, rpcSupabase(cliente));

Deno.serve(servidorPublico(p.deps, { origenes: p.origenes }));
