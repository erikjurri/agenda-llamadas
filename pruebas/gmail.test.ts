// El envío por Gmail: el correo en formato MIME (con tildes en el asunto y en el texto), la petición a Gmail por el
// conector de Lovable o por el OAuth propio, el reintento cuando caduca el token y qué proveedor se elige según los
// secretos. Ninguna prueba sale a internet: las peticiones van a un fetch de mentira.
import { describe, expect, it } from "vitest";
import {
  API_GMAIL,
  carteroDeEntorno,
  carteroGmail,
  type Envio,
  mensajeMime,
  PASARELA_GMAIL,
  transporteGmailDeEntorno,
} from "../supabase/functions/_compartido/correos.ts";
import type { Transporte } from "../supabase/functions/_compartido/google.ts";

const ENVIO: Envio = {
  para: "ana@ejemplo.com",
  nombre: "Ana López",
  asunto: "Tu llamada del jueves, a las 18:00 (hora de España)",
  texto: "Hola, Ana.\nTu llamada es el jueves. ¿Te viene bien?",
  html: "<p>Hola, Ana.<br>Tu llamada es el jueves. ¿Te viene bien?</p>",
  responderA: "atencion@ejemplo.com",
  clave: "confirmacion:1234-abcd",
};

/** Las partes del MIME, ya descodificadas: [texto, html]. */
function partes(mime: string): string[] {
  const separador = /boundary="([^"]+)"/.exec(mime)![1]!;
  return mime
    .split(`--${separador}`)
    .slice(1, -1)
    .map((p) => Buffer.from(p.split("\r\n\r\n")[1]!.replace(/\r\n/g, ""), "base64").toString("utf8"));
}

type Peticion = { url: string; init: RequestInit };
function fetchDeMentira(respuestas: number[]) {
  const peticiones: Peticion[] = [];
  const pedir = (async (url: string, init: RequestInit) => {
    peticiones.push({ url, init });
    const estado = respuestas.shift() ?? 200;
    return new Response(estado === 200 ? '{"id":"m1"}' : '{"error":"no"}', { status: estado });
  }) as unknown as typeof fetch;
  return { pedir, peticiones };
}

describe("el correo en formato MIME", () => {
  it("lleva el remitente, el destinatario, la respuesta y el asunto con sus tildes codificadas", () => {
    const mime = mensajeMime({ ...ENVIO, asunto: "Tu llamada con Begoña, mañana" }, "Mi Negocio <agenda@ejemplo.com>");
    expect(mime).toContain('From: "Mi Negocio" <agenda@ejemplo.com>');
    expect(mime).toMatch(/^To: =\?UTF-8\?B\?[A-Za-z0-9+/=]+\?= <ana@ejemplo\.com>$/m);
    expect(mime).toContain("Reply-To: atencion@ejemplo.com");
    const asunto = /^Subject: =\?UTF-8\?B\?([A-Za-z0-9+/=]+)\?=$/m.exec(mime)![1]!;
    expect(Buffer.from(asunto, "base64").toString("utf8")).toBe("Tu llamada con Begoña, mañana");
  });

  it("deja el asunto sin codificar si no tiene tildes, y sin From si no hay remitente", () => {
    const mime = mensajeMime({ ...ENVIO, asunto: "Tu llamada del jueves" }, null);
    expect(mime).toContain("Subject: Tu llamada del jueves\r\n");
    expect(mime).not.toMatch(/^From:/m);
  });

  it("un nombre con coma va entre comillas, para que Gmail no lo parta en dos direcciones", () => {
    expect(mensajeMime({ ...ENVIO, nombre: "Smith, John" }, null)).toContain('To: "Smith, John" <ana@ejemplo.com>');
  });

  it("manda el texto y el HTML enteros, con sus tildes", () => {
    const [texto, html] = partes(mensajeMime(ENVIO, null));
    expect(texto).toBe(ENVIO.texto);
    expect(html).toBe(ENVIO.html);
  });

  it("no deja meter cabeceras con saltos de línea en el asunto, el nombre o la dirección", () => {
    const mime = mensajeMime({ ...ENVIO, asunto: "Hola\r\nBcc: otro@ejemplo.com", nombre: "Ana\nBcc: x@ejemplo.com" }, null);
    const cabeceras = mime.split("\r\n\r\n")[0]!;
    expect(cabeceras).not.toMatch(/^Bcc:/m);
    expect(cabeceras.split("\r\n").every((l) => /^[A-Za-z-]+: /.test(l))).toBe(true);
  });
});

describe("el envío por Gmail", () => {
  it("por el conector de Lovable: la pasarela, las dos claves y el mensaje en base64url", async () => {
    const { pedir, peticiones } = fetchDeMentira([200]);
    const t = transporteGmailDeEntorno({ LOVABLE_API_KEY: "lov", GOOGLE_MAIL_API_KEY: "con" })!;
    await carteroGmail(t, null, pedir).enviar(ENVIO);
    expect(peticiones).toHaveLength(1);
    expect(peticiones[0]!.url).toBe(`${PASARELA_GMAIL}/users/me/messages/send`);
    const cabeceras = peticiones[0]!.init.headers as Record<string, string>;
    expect(cabeceras["Authorization"]).toBe("Bearer lov");
    expect(cabeceras["X-Connection-Api-Key"]).toBe("con");
    const { raw } = JSON.parse(peticiones[0]!.init.body as string) as { raw: string };
    expect(raw).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(Buffer.from(raw, "base64url").toString("utf8")).toBe(mensajeMime(ENVIO, null));
  });

  it("si el token caducó (401), pide otro y lo intenta una vez más", async () => {
    const { pedir, peticiones } = fetchDeMentira([401, 200]);
    let olvidado = 0;
    const t: Transporte = { nombre: "oauth", base: API_GMAIL, cabeceras: async () => ({}), olvidarToken: () => void olvidado++ };
    await carteroGmail(t, null, pedir).enviar(ENVIO);
    expect(olvidado).toBe(1);
    expect(peticiones).toHaveLength(2);
  });

  it("un error de Gmail sale con su código, para que la cola sepa si reintentar", async () => {
    const { pedir } = fetchDeMentira([403]);
    const t = transporteGmailDeEntorno({ LOVABLE_API_KEY: "lov", GMAIL_API_KEY: "con" })!;
    await expect(carteroGmail(t, null, pedir).enviar(ENVIO)).rejects.toThrow(/^Gmail 403/);
  });

  it("el tope de envíos de la cuenta (403 de Gmail) sale como 429, para que la cola lo reintente", async () => {
    const t = transporteGmailDeEntorno({ LOVABLE_API_KEY: "lov", GMAIL_API_KEY: "con" })!;
    const pedir = (async () =>
      new Response('{"error":{"code":403,"errors":[{"reason":"dailyLimitExceeded"}]}}', { status: 403 })) as unknown as typeof fetch;
    const error = await carteroGmail(t, null, pedir).enviar(ENVIO).catch((e: Error) => e.message);
    expect(error).toMatch(/^Gmail 429/);
    expect(error).not.toMatch(/\b403\b/);
  });
});

describe("qué proveedor se elige", () => {
  const oauth = { GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secreto", GOOGLE_REFRESH_TOKEN: "token" };

  it("con el conector «Gmail» de Lovable y sin más, sale por Gmail", () => {
    expect(carteroDeEntorno({ LOVABLE_API_KEY: "lov", GOOGLE_MAIL_API_KEY: "con" })?.nombre).toBe("gmail");
  });

  it("Resend o Brevo, si está su clave, van antes que Gmail", () => {
    const env = { LOVABLE_API_KEY: "lov", GOOGLE_MAIL_API_KEY: "con", CORREO_REMITENTE: "agenda@ejemplo.com" };
    expect(carteroDeEntorno({ ...env, RESEND_API_KEY: "re" })?.nombre).toBe("resend");
    expect(carteroDeEntorno({ ...env, BREVO_API_KEY: "br" })?.nombre).toBe("brevo");
  });

  it("CORREO_PROVEEDOR=gmail con el OAuth propio va a la API de Gmail", () => {
    expect(carteroDeEntorno({ CORREO_PROVEEDOR: "gmail", ...oauth })?.nombre).toBe("gmail");
    expect(transporteGmailDeEntorno(oauth)?.base).toBe(API_GMAIL);
  });

  it("con el conector y el OAuth a la vez, gana el conector «Gmail»", () => {
    expect(transporteGmailDeEntorno({ ...oauth, LOVABLE_API_KEY: "lov", GOOGLE_MAIL_API_KEY: "con" })?.base).toBe(PASARELA_GMAIL);
  });

  it("solo con el OAuth del calendario no se elige Gmail sin pedirlo, y sin secretos no hay cartero", () => {
    expect(carteroDeEntorno(oauth)).toBeNull();
    expect(carteroDeEntorno({ CORREO_PROVEEDOR: "gmail" })).toBeNull();
  });
});
