// La función del panel del equipo. Cada petición lleva la sesión de Supabase Auth de quien la hace; su correo tiene que
// estar en agenda_equipo (admin o closer). Detalle en docs/06-panel.md.
import { createClient } from "npm:@supabase/supabase-js@2";
import { rpcSupabase } from "../_compartido/base.ts";
import { piezasDeEntorno } from "../_compartido/entorno.ts";
import { servidorPanel } from "../_compartido/servidor.ts";

const env = Deno.env.toObject();
const cliente = createClient(env.SUPABASE_URL!, env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
const p = piezasDeEntorno(env, rpcSupabase(cliente));

async function quienEs(req: Request): Promise<string | null> {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const { data, error } = await cliente.auth.getUser(token);
  // Solo correos confirmados: si el proyecto deja crear cuentas sin confirmar el correo, nadie puede entrar al panel
  // registrándose con el correo de una persona del equipo.
  if (error || !data.user?.email || !data.user.email_confirmed_at) return null;
  return data.user.email.toLowerCase();
}

Deno.serve(servidorPanel(p.deps, { origenes: p.origenes, quienEs, forma: p.forma }));
