// La función del panel del equipo. Cada petición lleva la sesión de Supabase Auth de quien la hace; su correo tiene que
// estar en agenda_equipo (admin o closer). Detalle en docs/06-panel.md.
import { createClient } from "npm:@supabase/supabase-js@2";
import { rpcSupabase } from "../_compartido/base.ts";
import { claveDeServicio, piezasDeEntorno } from "../_compartido/entorno.ts";
import { servidorPanel } from "../_compartido/servidor.ts";

const env = Deno.env.toObject();
const cliente = createClient(env.SUPABASE_URL!, claveDeServicio(env), { auth: { persistSession: false, autoRefreshToken: false } });
const p = piezasDeEntorno(env, rpcSupabase(cliente));

async function quienEs(req: Request): Promise<{ email: string; usuario_id: string } | null> {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const { data, error } = await cliente.auth.getUser(token);
  // Solo correos confirmados, y con el id del usuario: la base comprueba que es la cuenta que se ató a ese correo al darlo
  // de alta en el equipo. Así, aunque el proyecto confirme los correos solos al registrarse, una cuenta nueva creada con el
  // correo de una persona del equipo no entra.
  if (error || !data.user?.email || !data.user.email_confirmed_at) return null;
  return { email: data.user.email.toLowerCase(), usuario_id: data.user.id };
}

/**
 * Al dar de alta a una persona del equipo, ata su correo a su usuario: si ya tiene cuenta, esa; si no, la crea sin
 * contraseña (entra con el enlace por correo o con Google), para que nadie más pueda quedarse ese correo antes que ella.
 */
async function vincular(email: string): Promise<string | null> {
  const creada = await cliente.auth.admin.createUser({ email, email_confirm: true });
  if (creada.data.user?.id) return creada.data.user.id;
  for (let pagina = 1; pagina <= 20; pagina++) {
    const { data, error } = await cliente.auth.admin.listUsers({ page: pagina, perPage: 200 });
    if (error) return null;
    const hallada = data.users.find((u) => u.email?.toLowerCase() === email && u.email_confirmed_at);
    if (hallada) return hallada.id;
    if (data.users.length < 200) return null;
  }
  return null;
}

Deno.serve(servidorPanel(p.deps, { origenes: p.origenes, quienEs, vincular, forma: p.forma }));
