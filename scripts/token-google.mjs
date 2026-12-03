// Saca el GOOGLE_REFRESH_TOKEN de la cuenta de Google que conecta la agenda. Se hace una vez.
//   npm run token-google -- TU_CLIENT_ID TU_CLIENT_SECRET
// Antes: en Google Cloud, un cliente OAuth de tipo «Aplicación de escritorio» con la API de Google Calendar activada
// (docs/03-google-calendar.md, paso a paso). El script te da un enlace: ábrelo con la cuenta del negocio, acepta, y
// el token sale aquí. Guárdalo como secreto GOOGLE_REFRESH_TOKEN en Supabase. No lo subas nunca a GitHub.
import { createServer } from "node:http";

const [id, secreto] = process.argv.slice(2);
if (!id || !secreto) {
  console.error("Uso: npm run token-google -- TU_CLIENT_ID TU_CLIENT_SECRET");
  process.exit(1);
}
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
    scope: "https://www.googleapis.com/auth/calendar",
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
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" }).end("Listo. Vuelve a la terminal: ahí está tu GOOGLE_REFRESH_TOKEN.");
    console.log("\nGOOGLE_REFRESH_TOKEN=" + datos.refresh_token + "\n");
    console.log("Guárdalo como secreto en Supabase (o en .env para el servidor local) junto a GOOGLE_CLIENT_ID y GOOGLE_CLIENT_SECRET.");
  }
  servidor.close();
});
servidor.listen(PUERTO, () => {
  console.log("Abre este enlace con la cuenta de Google del negocio y acepta el permiso del calendario:\n");
  console.log(enlace + "\n");
});
