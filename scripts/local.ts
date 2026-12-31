// La agenda entera en tu ordenador, sin Supabase ni Google: npm run local (y npm run dev en otra terminal).
//   · La base es Postgres (PGlite) con la misma migración, guardada en .local/datos.
//   · Google Calendar es de mentira (en memoria): los eventos y los Meet son inventados. Con los secretos de Google en
//     .env (GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET y GOOGLE_REFRESH_TOKEN) usa tu Google Calendar.
//   · Los correos no salen: se ven en http://localhost:5173/functions/v1/local/correos.
//   · El aviso en directo va por EventSource en /functions/v1/pulso.
// Entra al panel con admin@ejemplo.com (admin) o persona1@ejemplo.com (closer).
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { PGlite } from "@electric-sql/pglite";
import { baseAgenda, rpcSql } from "../supabase/functions/_compartido/base.ts";
import { CacheAgenda } from "../supabase/functions/_compartido/cache.ts";
import { darVuelta } from "../supabase/functions/_compartido/cola.ts";
import { carteroConsola, type Envio } from "../supabase/functions/_compartido/correos.ts";
import { googleCalendar, transporteDeEntorno } from "../supabase/functions/_compartido/google.ts";
import type { Deps } from "../supabase/functions/_compartido/reservar.ts";
import { servidorCorreos, servidorPanel, servidorPublico } from "../supabase/functions/_compartido/servidor.ts";
import { GoogleDeMentira, SEMANA_LABORAL } from "../pruebas/ayuda.ts";

const PUERTO = Number(process.env["PUERTO"] ?? 8787);
const WEB = process.env["AGENDA_WEB"] ?? "http://localhost:5173";

// Los secretos de .env, si existe (sin dependencias: líneas CLAVE=valor).
if (existsSync(".env")) {
  for (const linea of readFileSync(".env", "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(linea);
    if (m && process.env[m[1]!] === undefined) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

mkdirSync(".local", { recursive: true });
const pg = new PGlite(".local/datos");
const migraciones = new URL("../supabase/migrations/", import.meta.url);
for (const migracion of readdirSync(migraciones).filter((n) => n.endsWith(".sql")).sort()) await pg.exec(readFileSync(new URL(migracion, migraciones), "utf8"));
const rpc = rpcSql((sql, params) => pg.query(sql, params) as Promise<{ rows: Record<string, unknown>[] }>);

const transporte = transporteDeEntorno(process.env);
const google = transporte ? googleCalendar(transporte) : new GoogleDeMentira(["negocio@ejemplo.com", "persona1@ejemplo.com", "persona2@ejemplo.com"]);

const enviados: (Envio & { cuando: string })[] = [];
const cartero = carteroConsola((e) => {
  enviados.unshift({ ...e, cuando: new Date().toISOString() });
  enviados.splice(200);
  console.log(`[correo] a ${e.para}: ${e.asunto}`);
});

const deps: Deps = {
  base: baseAgenda(rpc),
  google,
  funciones: `${WEB}/functions/v1`,
  web: WEB,
  ahora: () => new Date(),
  azar: Math.random,
  log: (m, d) => console.log(m, d === undefined ? "" : JSON.stringify(d)),
  cache: new CacheAgenda(),
};

await sembrarSiHaceFalta();

const publico = servidorPublico(deps);
const panel = servidorPanel(deps, { quienEs: async (req) => req.headers.get("x-agenda-local-email"), forma: transporte?.nombre ?? null });
const correos = servidorCorreos(deps, { clave: "local", cartero });

// El aviso en directo: se mira la última fila de agenda_pulso cada segundo y se avisa a las páginas abiertas.
const oyentes = new Set<ServerResponse>();
let ultimoPulso = 0;
setInterval(async () => {
  const { rows } = await pg.query<{ id: number; tabla: string }>("select id::int, tabla from agenda_pulso where id > $1 order by id", [ultimoPulso]);
  if (!rows.length) return;
  ultimoPulso = rows[rows.length - 1]!.id;
  // Lo que solo le interesa al panel va marcado, como en Supabase con el filtro de Realtime.
  const dato = rows.every((r) => r.tabla === "panel") ? "panel" : ultimoPulso;
  for (const o of oyentes) o.write(`data: ${dato}\n\n`);
}, 1000);

// La cola, cada 15 segundos (en Supabase la llama pg_cron cada 20 si hay algo que hacer).
setInterval(() => void darVuelta(deps, cartero).catch((e) => console.error("[cola]", e)), 15_000);

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://localhost:${PUERTO}`);
  const ruta = url.pathname;
  try {
    if (ruta === "/functions/v1/pulso") {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
      res.write(": hola\n\n");
      oyentes.add(res);
      req.on("close", () => oyentes.delete(res));
      return;
    }
    if (ruta === "/functions/v1/local/correos") return verCorreos(res);
    const manejador = ruta.startsWith("/functions/v1/agenda-panel") ? panel : ruta.startsWith("/functions/v1/agenda-correos") ? correos : ruta.startsWith("/functions/v1/agenda") ? publico : null;
    if (!manejador) {
      res.writeHead(404).end("No existe");
      return;
    }
    const respuesta = await manejador(await aRequest(req, url));
    res.writeHead(respuesta.status, Object.fromEntries(respuesta.headers.entries()));
    res.end(Buffer.from(await respuesta.arrayBuffer()));
  } catch (e) {
    console.error(e);
    res.writeHead(500).end("Error");
  }
}).listen(PUERTO, () => {
  console.log(`Agenda local en http://localhost:${PUERTO}/functions/v1 · Google: ${transporte ? "el tuyo" : "de mentira"}`);
  console.log(`Abre ${WEB}/reservar/llamada y ${WEB}/panel (con npm run dev en otra terminal).`);
});

async function aRequest(req: IncomingMessage, url: URL): Promise<Request> {
  const trozos: Buffer[] = [];
  for await (const t of req) trozos.push(t as Buffer);
  const cabeceras = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") cabeceras.set(k, v);
  cabeceras.set("x-forwarded-for", req.socket.remoteAddress ?? "local");
  const conCuerpo = req.method !== "GET" && req.method !== "HEAD";
  return new Request(url, { method: req.method ?? "GET", headers: cabeceras, ...(conCuerpo ? { body: Buffer.concat(trozos) } : {}) });
}

function verCorreos(res: ServerResponse) {
  const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
  const filas = enviados
    .map((e) => `<section><p><b>${esc(e.asunto)}</b><br>Para ${esc(e.para)} · ${esc(e.cuando)}</p><iframe sandbox srcdoc="${esc(e.html)}"></iframe></section>`)
    .join("");
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(
    `<!doctype html><meta charset="utf-8"><title>Correos de la agenda local</title><style>body{font-family:system-ui;max-width:760px;margin:24px auto;padding:0 16px}section{border-bottom:1px solid #ddd;padding:12px 0}iframe{width:100%;height:420px;border:1px solid #eee}</style><h1>Correos enviados (${enviados.length})</h1><p>Se envían cada 15 segundos. Recarga para ver los nuevos.</p>${filas || "<p>Todavía ninguno.</p>"}`,
  );
}

/** La primera vez: el negocio, dos personas, el equipo del panel y un evento de ejemplo. */
async function sembrarSiHaceFalta() {
  const ya = await pg.query<{ n: number }>("select count(*)::int as n from agenda_eventos");
  if ((ya.rows[0]?.n ?? 0) > 0) return;
  await rpc("agenda_ajustes_guardar", { negocio: "Estudio Ejemplo", web: WEB, ruta_reservar: "/reservar", firma: "El equipo de {{negocio}}" });
  await rpc("agenda_equipo_guardar", { email: "admin@ejemplo.com", rol: "admin" });
  await rpc("agenda_equipo_guardar", { email: "persona1@ejemplo.com", rol: "closer" });
  const ids: string[] = [];
  for (const [i, nombre] of ["Ana Ruiz", "Pablo Sanz"].entries()) {
    const r = (await rpc("agenda_closer_guardar", {
      closer: { nombre, email: `persona${i + 1}@ejemplo.com`, calendario: `persona${i + 1}@ejemplo.com`, zona: "Europe/Madrid" },
      horario: { semana: SEMANA_LABORAL },
    })) as { closer: { id: string } };
    ids.push(r.closer.id);
  }
  await rpc("agenda_evento_guardar", {
    evento: {
      slug: "llamada",
      nombre: "Llamada de diagnóstico",
      anfitrion: "Estudio Ejemplo",
      descripcion: "En 45 minutos vemos dónde está tu negocio, qué te frena y el siguiente paso.\n\nTe llegará el enlace de Google Meet al correo.",
      minutos: 45,
      intervalo: 30,
      antelacion_minutos: 120,
      dias_vista: 21,
      margen_despues: 10,
      reparto: "equilibrado",
      zona: "Europe/Madrid",
      preguntas: [
        { id: "reto", texto: "¿Qué quieres resolver en la llamada?", tipo: "larga", opciones: [], otro: false, obligatoria: true },
        { id: "inversion", texto: "¿Cuánto puedes invertir ahora en resolverlo?", tipo: "una", opciones: ["Menos de 1.000 €", "Entre 1.000 y 3.000 €", "Más de 3.000 €"], otro: false, obligatoria: true },
        { id: "como", texto: "¿Cómo nos has conocido?", tipo: "varias", opciones: ["Instagram", "YouTube", "Una recomendación"], otro: true, obligatoria: false },
      ],
      confirmacion: "Antes de la llamada, ten a mano tus cifras del último mes.",
    },
    closers: ids,
  });
  console.log("Datos de ejemplo creados: el evento «llamada» y dos personas.");
}
