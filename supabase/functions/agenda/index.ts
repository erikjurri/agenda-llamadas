// La función pública de la agenda: horas, reservar, cambiar, cancelar, el .ics y la salud. Sin sesión (verify_jwt = false en
// supabase/config.toml): la usa cualquiera que abra la página de reservar. Detalle en docs/04-como-funciona.md.
import { createClient } from "npm:@supabase/supabase-js@2";
import { rpcSupabase } from "../_compartido/base.ts";
import { empujon } from "../_compartido/cola.ts";
import { claveDeServicio, piezasDeEntorno, seguir } from "../_compartido/entorno.ts";
import { servidorPublico } from "../_compartido/servidor.ts";

const env = Deno.env.toObject();
const cliente = createClient(env.SUPABASE_URL!, claveDeServicio(env), { auth: { persistSession: false, autoRefreshToken: false } });
const p = piezasDeEntorno(env, rpcSupabase(cliente));
const empujar = empujon(p.deps);

// La cola se pone en marcha después de contestar: quien reserva no la espera.
Deno.serve(servidorPublico(p.deps, { origenes: p.origenes, empujar: (ya) => seguir(empujar(ya)) }));
