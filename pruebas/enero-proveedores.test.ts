// Cómo se habla con Google Calendar y con el correo cuando van lentos, frenan, fallan o retiran el permiso. Ninguna prueba sale a internet:
// las peticiones van a un fetch de mentira.
import { describe, expect, it } from "vitest";
import { carteroBrevo, carteroGmail, carteroResend, type Envio, ErrorCorreo, tipoDeFallo, transporteGmailDeEntorno } from "../supabase/functions/_compartido/correos.ts";
import { ErrorGoogle, type EventoNuevo, googleCalendar, PERMISO_RETIRADO, type Transporte, transporteOAuth } from "../supabase/functions/_compartido/google.ts";

type Respuesta = { estado?: number; cuerpo?: unknown; cabeceras?: Record<string, string> } | "nunca" | "corte";
type Peticion = { metodo: string; url: string; cuerpo: Record<string, unknown> | null };

/** Un internet de mentira: contesta por orden, y la última respuesta se repite. */
function internet(respuestas: Respuesta[]) {
  const pedidas: Peticion[] = [];
  const pedir = async (url: string, init: RequestInit): Promise<Response> => {
    const texto = typeof init.body === "string" ? init.body : "";
    pedidas.push({ metodo: init.method ?? "GET", url, cuerpo: texto.startsWith("{") ? (JSON.parse(texto) as Record<string, unknown>) : null });
    const r = respuestas.length > 1 ? respuestas.shift()! : respuestas[0]!;
    if (r === "corte") throw new Error("se cortó la conexión");
    if (r === "nunca") return new Promise((_, mal) => init.signal?.addEventListener("abort", () => mal(new Error("abortada"))));
    return new Response(r.estado === 204 ? null : JSON.stringify(r.cuerpo ?? {}), { status: r.estado ?? 200, headers: r.cabeceras ?? {} });
  };
  return { pedir, pedidas };
}

const transporte: Transporte = { nombre: "lovable", base: "https://google.test", cabeceras: async () => ({}) };
const RAPIDO = { pausa: 1, pausaMaxima: 5, frenoMaximo: 5, tiempo: 400 };
const error = (estado: number, reason: string): Respuesta => ({ estado, cuerpo: { error: { code: estado, errors: [{ reason }] } } });
const EVENTO: EventoNuevo = {
  titulo: "Sesión",
  descripcion: "…",
  inicio: new Date("2026-12-08T09:00:00Z"),
  fin: new Date("2026-12-08T09:45:00Z"),
  zona: "Europe/Madrid",
  invitado: { email: "ana@ejemplo.com", nombre: "Ana" },
  meet: true,
  lugar: null,
  avisar: true,
  peticion: "3f2a0000-0000-4000-8000-000000000001",
} as EventoNuevo;
const CREADO = { id: "3f2a0000000040008000000000000001", hangoutLink: "https://meet.google.com/abc-defg-hij", start: { dateTime: "2026-12-08T09:00:00Z" } };

describe("Google Calendar lento o que frena", () => {
  it("si frena por ir deprisa, espera y lo vuelve a intentar, también con un 403", async () => {
    const i = internet([error(403, "rateLimitExceeded"), error(403, "userRateLimitExceeded"), error(429, "rateLimitExceeded"), { cuerpo: { items: [] } }]);
    expect(await googleCalendar(transporte, i.pedir, RAPIDO).lista()).toEqual([]);
    expect(i.pedidas).toHaveLength(4);
  });

  it("un 403 por no tener permiso no se reintenta", async () => {
    const i = internet([error(403, "forbidden")]);
    await expect(googleCalendar(transporte, i.pedir, RAPIDO).lista()).rejects.toMatchObject({ estado: 403, razon: "forbidden" });
    expect(i.pedidas).toHaveLength(1);
  });

  it("con un plazo, deja de esperar cuando se cumple, haga lo que haga Google", async () => {
    const google = googleCalendar(transporte, internet(["nunca"]).pedir, { ...RAPIDO, tiempo: 8_000 });
    const empieza = Date.now();
    await expect(google.conPlazo!(300).lista()).rejects.toThrow(/sin respuesta/);
    expect(Date.now() - empieza).toBeLessThan(1_500);
    // El plazo es para todo lo que se pida con él, también si frena una y otra vez.
    const frena = googleCalendar(transporte, internet([error(429, "rateLimitExceeded")]).pedir, { pausa: 100, frenos: 50 });
    const otra = Date.now();
    await expect(frena.conPlazo!(500).lista()).rejects.toMatchObject({ estado: 429 });
    expect(Date.now() - otra).toBeLessThan(1_500);
  });

  it("también cuenta lo que tarda en renovar el permiso", async () => {
    const t = transporteOAuth({ clientId: "a", clientSecret: "b", refreshToken: "c" }, internet(["nunca"]).pedir);
    const empieza = Date.now();
    await expect(googleCalendar(t, internet([{}]).pedir).conPlazo!(300).lista()).rejects.toThrow();
    expect(Date.now() - empieza).toBeLessThan(1_500);
  });
});

describe("el permiso de Google", () => {
  it("retirado, se dice y no se insiste", async () => {
    const i = internet([{ estado: 400, cuerpo: { error: "invalid_grant" } }]);
    const google = googleCalendar(transporteOAuth({ clientId: "a", clientSecret: "b", refreshToken: "c" }, i.pedir), i.pedir, RAPIDO);
    await expect(google.lista()).rejects.toMatchObject({ estado: 401, razon: PERMISO_RETIRADO });
    expect(i.pedidas).toHaveLength(1);
  });

  it("un token caducado se renueva una vez y la petición sale", async () => {
    let tokens = 0;
    const pedir = async (url: string, init: RequestInit) => {
      if (url.includes("oauth2")) return new Response(JSON.stringify({ access_token: `t${++tokens}`, expires_in: 3600 }));
      const bueno = new Headers(init.headers).get("Authorization") === "Bearer t2";
      return bueno ? new Response(JSON.stringify({ items: [{ id: "x", accessRole: "owner" }] })) : new Response("{}", { status: 401 });
    };
    const google = googleCalendar(transporteOAuth({ clientId: "a", clientSecret: "b", refreshToken: "c" }, pedir), pedir, RAPIDO);
    expect(await google.lista()).toHaveLength(1);
    expect(tokens).toBe(2);
  });

  it("cien peticiones a la vez sin token piden uno solo", async () => {
    let tokens = 0;
    const pedir = async (url: string) => {
      if (!url.includes("oauth2")) return new Response(JSON.stringify({ items: [] }));
      tokens += 1;
      await new Promise((r) => setTimeout(r, 20));
      return new Response(JSON.stringify({ access_token: "t", expires_in: 3600 }));
    };
    const google = googleCalendar(transporteOAuth({ clientId: "a", clientSecret: "b", refreshToken: "c" }, pedir), pedir, RAPIDO);
    await Promise.all(Array.from({ length: 100 }, () => google.lista()));
    expect(tokens).toBe(1);
  });
});

describe("crear el evento de una llamada", () => {
  it("con el tope de invitaciones de la cuenta, el evento y su sala se crean igual, sin invitar", async () => {
    const i = internet([error(403, "quotaExceeded"), { cuerpo: CREADO }]);
    expect(await googleCalendar(transporte, i.pedir, RAPIDO).crearEvento("yo", EVENTO)).toEqual({ id: CREADO.id, meet_url: CREADO.hangoutLink });
    expect(i.pedidas.map((p) => (p.cuerpo!["attendees"] as unknown[]).length)).toEqual([1, 0]);
    expect(i.pedidas[1]!.url).toContain("sendUpdates=none");
  });

  it("si se corta después de crearlo, encuentra el que hizo y no crea otro", async () => {
    const i = internet(["corte", { estado: 409 }, { cuerpo: CREADO }]);
    expect(await googleCalendar(transporte, i.pedir, RAPIDO).crearEvento("yo", EVENTO)).toEqual({ id: CREADO.id, meet_url: CREADO.hangoutLink });
    expect(i.pedidas.map((p) => p.metodo)).toEqual(["POST", "POST", "GET"]);
    expect(new Set(i.pedidas.filter((p) => p.cuerpo).map((p) => p.cuerpo!["id"])).size).toBe(1);
  });

  it("si el que encuentra está a la hora de antes, lo pone a la de ahora", async () => {
    const i = internet([{ estado: 409 }, { cuerpo: { ...CREADO, start: { dateTime: "2026-12-07T09:00:00Z" } } }, { cuerpo: CREADO }]);
    await googleCalendar(transporte, i.pedir, RAPIDO).crearEvento("yo", EVENTO);
    expect(i.pedidas[2]).toMatchObject({ metodo: "PATCH", cuerpo: { start: { dateTime: "2026-12-08T09:00:00.000Z" } } });
  });

  it("si la sala de Meet no está todavía, lo dice sin enlace; la cola la pide otra vez si Google no pudo crearla", async () => {
    const pendiente = { ...CREADO, hangoutLink: undefined, conferenceData: { createRequest: { status: { statusCode: "pending" } } } };
    const i = internet([{ cuerpo: pendiente }]);
    const google = googleCalendar(transporte, i.pedir, RAPIDO);
    expect(await google.crearEvento("yo", EVENTO)).toEqual({ id: CREADO.id, meet_url: null });
    // Todavía en camino: se espera, sin pedir otra.
    expect(await google.salaDe!("yo", CREADO.id)).toBeNull();
    expect(i.pedidas.some((p) => p.metodo === "PATCH")).toBe(false);
    const fallida = { ...pendiente, conferenceData: { createRequest: { status: { statusCode: "failure" } } } };
    const j = internet([{ cuerpo: fallida }, { cuerpo: CREADO }]);
    expect(await googleCalendar(transporte, j.pedir, RAPIDO).salaDe!("yo", CREADO.id)).toBe(CREADO.hangoutLink);
    expect(j.pedidas[1]!.metodo).toBe("PATCH");
  });
});

describe("leer lo que ha cambiado", () => {
  it("pide también lo borrado, desde esa hora y en todas sus páginas", async () => {
    const i = internet([
      { cuerpo: { nextPageToken: "p2", items: [{ id: "a", status: "confirmed", updated: "2026-12-07T08:00:00Z", start: { dateTime: "2026-12-08T10:00:00+01:00" }, end: { dateTime: "2026-12-08T10:45:00+01:00" }, attendees: [{ email: "yo@ejemplo.com", self: true }, { email: "Ana@Ejemplo.com", responseStatus: "declined" }] }] } },
      { cuerpo: { items: [{ id: "b", status: "cancelled", updated: "2026-12-07T08:05:00Z" }] } },
    ]);
    const cambios = await googleCalendar(transporte, i.pedir, RAPIDO).cambios!("yo@ejemplo.com", new Date("2026-12-07T07:00:00Z"));
    expect(cambios).toEqual([
      { id: "a", borrado: false, inicio: Date.parse("2026-12-08T09:00:00Z"), fin: Date.parse("2026-12-08T09:45:00Z"), tocado: Date.parse("2026-12-07T08:00:00Z"), invitados: [{ email: "ana@ejemplo.com", respuesta: "declined" }] },
      { id: "b", borrado: true, inicio: null, fin: null, tocado: Date.parse("2026-12-07T08:05:00Z"), invitados: [] },
    ]);
    const u = new URL(i.pedidas[1]!.url);
    expect(Object.fromEntries(u.searchParams)).toMatchObject({ showDeleted: "true", updatedMin: "2026-12-07T07:00:00.000Z", pageToken: "p2" });
  });
});

describe("por qué no sale un correo", () => {
  const ENVIO: Envio = { para: "ana@ejemplo.com", asunto: "Hola", texto: "Hola", html: "<p>Hola</p>", clave: "confirmacion:1" };
  const falla = async (cartero: { enviar(e: Envio): Promise<void> }) => {
    const e = await cartero.enviar(ENVIO).then(
      () => null,
      (x: unknown) => x,
    );
    if (!(e instanceof ErrorCorreo)) throw new Error(`no lanzó un ErrorCorreo: ${String(e)}`);
    return { tipo: e.tipo, tras: e.tras };
  };
  const gmail = (r: Respuesta, reloj?: () => number) => carteroGmail(transporte, null, internet([r]).pedir as typeof fetch, reloj);

  it("Gmail: el tope del día dice hasta cuándo; el de ritmo pasa enseguida", async () => {
    const reloj = () => Date.parse("2026-12-07T10:00:00Z");
    const delDia = { estado: 429, cuerpo: { error: { code: 429, message: "User-rate limit exceeded.  Retry after 2026-12-07T14:30:00.000Z (Mail sending)" } } };
    expect(await falla(gmail(delDia, reloj))).toEqual({ tipo: "tope", tras: 4.5 * 3_600_000 });
    expect(await falla(gmail(error(403, "dailyLimitExceeded")))).toEqual({ tipo: "tope", tras: 3_600_000 });
    expect(await falla(gmail(error(429, "rateLimitExceeded")))).toEqual({ tipo: "tope", tras: 30_000 });
    expect(await falla(gmail(error(403, "userRateLimitExceeded")))).toEqual({ tipo: "tope", tras: 30_000 });
  });

  it("Gmail: sin permiso para todos, una dirección mala para uno y un fallo suyo para repetir", async () => {
    expect((await falla(gmail(error(403, "insufficientPermissions")))).tipo).toBe("permiso");
    expect((await falla(gmail(error(401, "authError")))).tipo).toBe("permiso");
    expect((await falla(gmail({ estado: 400, cuerpo: { error: { message: "Mail service not enabled", errors: [{ reason: "failedPrecondition" }] } } }))).tipo).toBe("permiso");
    expect((await falla(gmail({ estado: 400, cuerpo: { error: { message: "Invalid To header", errors: [{ reason: "invalidArgument" }] } } }))).tipo).toBe("definitivo");
    expect((await falla(gmail({ estado: 503 }))).tipo).toBe("pasajero");
    expect((await falla(gmail("corte"))).tipo).toBe("pasajero");
  });

  it("Gmail: si han retirado el permiso, el fallo es de permiso y no de ese correo", async () => {
    const i = internet([{ estado: 400, cuerpo: { error: "invalid_grant" } }]);
    const t = transporteOAuth({ clientId: "a", clientSecret: "b", refreshToken: "c" }, i.pedir);
    expect((await falla(carteroGmail(t, null, i.pedir as typeof fetch))).tipo).toBe("permiso");
    // Y un corte al renovarlo se repite más tarde.
    const j = internet(["corte"]);
    expect((await falla(carteroGmail(transporteOAuth({ clientId: "a", clientSecret: "b", refreshToken: "c" }, j.pedir), null, j.pedir as typeof fetch))).tipo).toBe("pasajero");
  });

  it("Resend y Brevo", async () => {
    const resend = (r: Respuesta) => carteroResend("k", "Agenda <a@b.com>", internet([r]).pedir as typeof fetch);
    const brevo = (r: Respuesta) => carteroBrevo("k", "Agenda <a@b.com>", internet([r]).pedir as typeof fetch);
    expect(await falla(resend({ estado: 429, cuerpo: { name: "daily_quota_exceeded" } }))).toEqual({ tipo: "tope", tras: 3_600_000 });
    expect(await falla(resend({ estado: 429, cuerpo: { name: "rate_limit_exceeded" }, cabeceras: { "retry-after": "2" } }))).toEqual({ tipo: "tope", tras: 2_000 });
    expect((await falla(resend({ estado: 403 }))).tipo).toBe("permiso");
    expect((await falla(resend({ estado: 422 }))).tipo).toBe("definitivo");
    expect((await falla(brevo({ estado: 402, cuerpo: { code: "not_enough_credits" } }))).tipo).toBe("tope");
    expect((await falla(brevo({ estado: 500 }))).tipo).toBe("pasajero");
  });

  it("un cartero que solo da un texto se entiende por su código", () => {
    expect(tipoDeFallo(new Error("SMTP 404: no existe"))).toBe("definitivo");
    expect(tipoDeFallo(new Error("no contesta"))).toBe("pasajero");
    expect(tipoDeFallo(new ErrorGoogle("x", 500))).toBe("pasajero");
  });

  it("los correos pueden llevar su propio permiso, aparte del calendario", async () => {
    const usados: string[] = [];
    const pedir: typeof fetch = async (_, init) => {
      usados.push(new URLSearchParams(String(init?.body)).get("refresh_token") ?? "");
      return new Response(JSON.stringify({ access_token: "t", expires_in: 3600 }));
    };
    const env = { GOOGLE_CLIENT_ID: "a", GOOGLE_CLIENT_SECRET: "b", GOOGLE_REFRESH_TOKEN: "calendario" };
    await transporteGmailDeEntorno({ ...env, GOOGLE_REFRESH_TOKEN_CORREO: "correo" }, pedir)!.cabeceras();
    await transporteGmailDeEntorno(env, pedir)!.cabeceras();
    expect(usados).toEqual(["correo", "calendario"]);
  });
});
