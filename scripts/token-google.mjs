// Saca el permiso de la cuenta de Google que conecta la agenda. Se hace una vez para el calendario y, si los correos salen por Gmail, otra
// para el correo:
//   npm run token-google -- TU_CLIENT_ID TU_CLIENT_SECRET           → GOOGLE_REFRESH_TOKEN
//   npm run token-google -- TU_CLIENT_ID TU_CLIENT_SECRET --gmail   → GOOGLE_REFRESH_TOKEN_CORREO
// Van aparte porque Google retira los permisos que incluyen Gmail cuando la cuenta cambia de contraseña: así las llamadas siguen entrando
// en el calendario aunque haya que volver a conectar el correo.
// Antes: en Google Cloud, un cliente OAuth de tipo «Aplicación de escritorio» con la API de Google Calendar activada, y
// la de Gmail si usas --gmail (docs/03-google-calendar.md y docs/05-correos.md). El script te da un enlace: ábrelo con
// la cuenta del negocio, acepta, y el token sale aquí. Guárdalo como secreto en Supabase. No lo subas nunca a GitHub.
import { createServer } from "node:http";

const argumentos = process.argv.slice(2);
const conGmail = argumentos.includes("--gmail");
const [id, secreto] = argumentos.filter((a) => a !== "--gmail");
if (!id || !secreto) {
  console.error("Uso: npm run token-google -- TU_CLIENT_ID TU_CLIENT_SECRET [--gmail]");
  process.exit(1);
}
// El permiso de Gmail deja enviar correos desde la cuenta, y no deja leer ni borrar nada.
const permisos = [conGmail ? "https://www.googleapis.com/auth/gmail.send" : "https://www.googleapis.com/auth/calendar"];
const secretoDeSupabase = conGmail ? "GOOGLE_REFRESH_TOKEN_CORREO" : "GOOGLE_REFRESH_TOKEN";
const PUERTO = 53682;
const vuelta = `http://localhost:${PUERTO}`;
const enlace =
  "https://accounts.google.com/o/oauth2/v2/auth?" +
  new URLSearchParams({
    client_id: id,
    redirect_uri: vuelta,
    response_type: "code",
    access_type: "offline",
    prompt: "consent",
    scope: permisos.join(" "),
  });

const servidor = createServer(async (req, res) => {
  const codigo = new URL(req.url ?? "/", vuelta).searchParams.get("code");
  if (!codigo) {
    res.writeHead(400).end("Falta el código. Vuelve a abrir el enlace de la terminal.");
    return;
  }
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code: codigo, client_id: id, client_secret: secreto, redirect_uri: vuelta, grant_type: "authorization_code" }),
  });
  const datos = await r.json();
  if (!datos.refresh_token) {
    res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" }).end("Google no ha dado el token. Mira la terminal.");
    console.error("Google ha contestado:", datos);
  } else {
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" }).end(`Listo. Vuelve a la terminal: ahí está tu ${secretoDeSupabase}.`);
    console.log(`\n${secretoDeSupabase}=${datos.refresh_token}\n`);
    console.log("Guárdalo como secreto en Supabase (o en .env para el servidor local) junto a GOOGLE_CLIENT_ID y GOOGLE_CLIENT_SECRET.");
    // Google deja desmarcar cada permiso en la pantalla de aceptar: se avisa si falta alguno.
    const dados = String(datos.scope ?? "").split(" ");
    for (const p of permisos) {
      if (!dados.includes(p)) {
        console.warn(`\nOjo: no se ha aceptado el permiso ${p}. Vuelve a ejecutar el script y deja marcadas todas las casillas.`);
      }
    }
  }
  servidor.close();
});
servidor.listen(PUERTO, () => {
  console.log(
    conGmail
      ? "Abre este enlace con la cuenta de Google del negocio y acepta el permiso de enviar correos:\n"
      : "Abre este enlace con la cuenta de Google del negocio y acepta el permiso del calendario:\n",
  );
  console.log(enlace + "\n");
});
