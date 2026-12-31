// La cola de correos: qué sale, a quién, con qué texto, qué ya no sale porque la reserva cambió, y qué pasa si el
// proveedor falla. La base usa su propio reloj para saber qué correo toca, así que cada prueba adelanta los correos
// que quiere enviar poniendo su hora de envío en el pasado.
import { beforeEach, describe, expect, it } from "vitest";
import { aHtml, type Cartero, componer, type Envio, nombreDePila, PLANTILLAS, rellenar, variablesDe } from "../supabase/functions/_compartido/correos.ts";
import { cancelar, reservar } from "../supabase/functions/_compartido/reservar.ts";
import { enviarCorreos } from "../supabase/functions/_compartido/servidor.ts";
import { baseDePrueba, depsDePrueba, GoogleDeMentira, persona, sembrar } from "./ayuda.ts";

const AHORA = new Date("2026-12-07T07:00:00Z");
const MARTES_10 = "2026-12-08T09:00:00.000Z";

class Buzon implements Cartero {
  nombre = "prueba";
  enviados: Envio[] = [];
  fallo: string | null = null;
  async enviar(e: Envio) {
    if (this.fallo) throw new Error(this.fallo);
    this.enviados.push(e);
  }
}

let ctx: Awaited<ReturnType<typeof preparar>>;
async function preparar() {
  const { pg, rpc } = await baseDePrueba();
  const s = await sembrar(rpc, { personas: 1 });
  await rpc("agenda_ajustes_guardar", { negocio: "Estudio Ejemplo", responder_a: "hola@ejemplo.com" });
  const google = new GoogleDeMentira(["persona1@ejemplo.com"]);
  const deps = depsDePrueba(rpc, google, AHORA);
  const buzon = new Buzon();
  const tocan = (plantillas: string[]) => pg.query("update agenda_correos set enviar_en = now() - interval '1 second' where plantilla = any($1)", [plantillas]);
  const estados = async () =>
    Object.fromEntries((await pg.query<{ plantilla: string; estado: string }>("select plantilla, estado from agenda_correos order by plantilla")).rows.map((r) => [r.plantilla, r.estado]));
  return { pg, rpc, google, deps, buzon, tocan, estados, ...s };
}

describe("la cola", () => {
  beforeEach(async () => {
    ctx = await preparar();
  });

  it("al reservar salen la confirmación a quien reserva y el aviso a su persona; los recordatorios esperan a su hora", async () => {
    const r = await reservar(ctx.deps, persona(1, MARTES_10));
    if (!r.ok) throw new Error("no reservó");
    await ctx.tocan(["confirmacion", "aviso_closer"]);
    const informe = await enviarCorreos(ctx.deps, ctx.buzon);
    expect(informe).toMatchObject({ enviados: 2, saltados: 0, errores: 0 });
    const conf = ctx.buzon.enviados.find((e) => e.para === "cliente1@correo.com")!;
    expect(conf.asunto).toBe("Llamada reservada: martes 8 de diciembre a las 10:00");
    expect(conf.texto).toContain("Hola, Cliente:\n\nTu llamada está reservada");
    expect(conf.texto).toContain("La haces con Persona 1.");
    expect(conf.texto).toContain(`https://ejemplo.com/reservar/gestionar/${r.token}`);
    expect(conf.texto).toContain("https://prueba.supabase.co/functions/v1/agenda/ics?r=");
    expect(conf.responderA).toBe("hola@ejemplo.com");
    expect(conf.html).toContain("<a href=");
    const aviso = ctx.buzon.enviados.find((e) => e.para === "persona1@ejemplo.com")!;
    expect(aviso.texto).toContain("cliente1@correo.com");
    expect(aviso.texto).toContain("Quiero ordenar mi agenda");
    expect(await ctx.estados()).toMatchObject({ recordatorio_24h: "pendiente", recordatorio_1h: "pendiente" });
    // Una segunda pasada no vuelve a mandar nada.
    expect((await enviarCorreos(ctx.deps, ctx.buzon)).tomados).toBe(0);
  });

  it("los recordatorios de una llamada cancelada ya no salen, y sale la cancelación", async () => {
    const r = await reservar(ctx.deps, persona(1, MARTES_10));
    if (!r.ok) throw new Error("no reservó");
    const c = (await ctx.deps.base.leer({ id: r.reserva.id }))!;
    await cancelar(ctx.deps, c, "persona", "No llego");
    await ctx.tocan(["recordatorio_24h", "recordatorio_1h", "cancelacion", "cancelacion_closer"]);
    const informe = await enviarCorreos(ctx.deps, ctx.buzon);
    expect(informe.saltados).toBe(2);
    expect(ctx.buzon.enviados.map((e) => e.asunto).sort()).toEqual(
      ["Llamada cancelada: Cliente 1, martes 8 de diciembre a las 10:00", "Tu llamada del martes 8 de diciembre está cancelada"].sort(),
    );
    const aviso = ctx.buzon.enviados.find((e) => e.para === "persona1@ejemplo.com")!;
    expect(aviso.texto).toContain("No llego");
    // A quien canceló no se le repite su propio motivo.
    expect(ctx.buzon.enviados.find((e) => e.para === "cliente1@correo.com")!.texto).not.toContain("motivo");
  });

  it("si cancela el equipo, a la persona le llega el motivo; sin motivo, esa línea no sale", async () => {
    const recibe = async (n: number, inicio: string, motivo: string | null) => {
      const r = await reservar(ctx.deps, persona(n, inicio));
      if (!r.ok) throw new Error("no reservó");
      await cancelar(ctx.deps, (await ctx.deps.base.leer({ id: r.reserva.id }))!, "equipo", motivo);
      await ctx.tocan(["cancelacion"]);
      await enviarCorreos(ctx.deps, ctx.buzon);
      return ctx.buzon.enviados.find((e) => e.para === `cliente${n}@correo.com`)!.texto;
    };
    expect(await recibe(1, MARTES_10, "Estoy enferma y prefiero darte la llamada entera otro día")).toContain("El motivo: Estoy enferma y prefiero darte la llamada entera otro día");
    expect(await recibe(2, "2026-12-08T10:00:00.000Z", null)).not.toContain("motivo");
  });

  it("un recordatorio programado para una hora que después cambió no sale; sale el de la hora nueva", async () => {
    const a = await reservar(ctx.deps, persona(1, MARTES_10));
    if (!a.ok) throw new Error("no reservó");
    const c = (await ctx.deps.base.leer({ id: a.reserva.id }))!;
    const b = await reservar(ctx.deps, { ...persona(1, "2026-12-09T09:00:00.000Z"), clave_envio: "cambio" }, c);
    if (!b.ok) throw new Error("no cambió");
    await ctx.pg.query("update agenda_correos set enviar_en = now() - interval '1 second' where plantilla in ('recordatorio_24h', 'cambio')");
    await enviarCorreos(ctx.deps, ctx.buzon);
    const asuntos = ctx.buzon.enviados.map((e) => e.asunto);
    expect(asuntos.filter((x) => x.startsWith("Mañana")).length).toBeLessThanOrEqual(1);
    expect(asuntos).toContain("Tu llamada cambia de hora: miércoles 9 de diciembre a las 10:00");
    const saltados = (await ctx.pg.query<{ estado: string; reserva_id: string }>("select estado, reserva_id from agenda_correos where plantilla = 'recordatorio_24h'")).rows;
    expect(saltados.find((x) => x.reserva_id === a.reserva.id)?.estado).toBe("saltado");
  });

  it("si la atiende la misma persona, su aviso dice «Cambio de hora» con la hora de ahora y la de antes", async () => {
    const a = await reservar(ctx.deps, persona(1, MARTES_10));
    if (!a.ok) throw new Error("no reservó");
    const c = (await ctx.deps.base.leer({ id: a.reserva.id }))!;
    const b = await reservar(ctx.deps, { ...persona(1, "2026-12-09T09:00:00.000Z"), clave_envio: "cambio" }, c);
    if (!b.ok) throw new Error("no cambió");
    await ctx.pg.query("update agenda_correos set enviar_en = now() - interval '1 second' where para = 'closer'");
    await enviarCorreos(ctx.deps, ctx.buzon);
    // El «Llamada nueva» de la primera hora no había salido todavía: ya no vale, así que solo le llega el cambio.
    expect(ctx.buzon.enviados.map((e) => e.asunto)).toEqual(["Cambio de hora: Cliente 1, miércoles 9 de diciembre a las 10:00"]);
    const texto = ctx.buzon.enviados[0]!.texto;
    expect(texto).toContain("Ahora es el miércoles 9 de diciembre, de 10:00 a 10:45");
    expect(texto).toContain("Antes era el martes 8 de diciembre, de 10:00 a 10:45");
    expect(texto).toContain("cliente1@correo.com");
  });

  it("si el proveedor falla, el correo se reintenta más tarde; si el error es del correo, no", async () => {
    const r = await reservar(ctx.deps, persona(1, MARTES_10));
    if (!r.ok) throw new Error("no reservó");
    await ctx.tocan(["confirmacion"]);
    ctx.buzon.fallo = "Resend 503: ocupado";
    expect((await enviarCorreos(ctx.deps, ctx.buzon)).errores).toBe(1);
    const fila = (await ctx.pg.query<{ estado: string; intentos: number; reintento: boolean }>("select estado, intentos, enviar_en > now() as reintento from agenda_correos where plantilla = 'confirmacion'")).rows[0]!;
    expect(fila).toEqual({ estado: "pendiente", intentos: 1, reintento: true });

    await ctx.tocan(["confirmacion"]);
    ctx.buzon.fallo = "Resend 422: el correo no es válido";
    await enviarCorreos(ctx.deps, ctx.buzon);
    expect((await ctx.estados())["confirmacion"]).toBe("error");
  });

  it("una plantilla apagada en el evento no sale, y una cambiada sale con su texto", async () => {
    await ctx.rpc("agenda_evento_guardar", {
      evento: {
        id: ctx.evento.id,
        correos: {
          aviso_closer: { activo: false },
          confirmacion: { asunto: "Nos vemos el {{fecha}}", texto: "Hola, {{nombre}}:\n\nTe esperamos el {{cuando}}.\n\n[Cambiar]({{enlace_gestion}})" },
        },
      },
    });
    await reservar(ctx.deps, persona(1, MARTES_10));
    await ctx.tocan(["confirmacion", "aviso_closer"]);
    const informe = await enviarCorreos(ctx.deps, ctx.buzon);
    expect(informe).toMatchObject({ enviados: 1, saltados: 1 });
    expect(ctx.buzon.enviados[0]!.asunto).toBe("Nos vemos el martes 8 de diciembre");
    expect(ctx.buzon.enviados[0]!.texto).toContain("Te esperamos el martes 8 de diciembre, de 10:00 a 10:45 (hora de España).");
  });

  it("«No vino» manda su correo media hora después, salvo que haya reservado otra", async () => {
    const r = await reservar(ctx.deps, persona(1, MARTES_10));
    if (!r.ok) throw new Error("no reservó");
    await ctx.pg.query("update agenda_reservas set resultado = 'no_vino' where id = $1", [r.reserva.id]);
    await ctx.deps.base.encolar([{ clave: `no_vino:${r.reserva.id}`, plantilla: "no_vino", reserva_id: r.reserva.id, para: "persona", enviar_en: new Date(AHORA.getTime() - 3_600_000).toISOString(), datos: {} }]);
    await enviarCorreos(ctx.deps, ctx.buzon);
    expect(ctx.buzon.enviados.some((e) => e.asunto.includes("vuelve a reservar") || e.texto.includes("/reservar/llamada"))).toBe(true);
  });
});

describe("las plantillas", () => {
  it("una línea con una variable vacía no sale; con «?» sale sin ella", () => {
    expect(rellenar("Hola, {{nombre}}.\nLa haces con {{closer}}.\nAdiós{{con_closer?}}.", { nombre: "Ana", closer: "", con_closer: "" })).toBe("Hola, Ana.\nAdiós.");
  });

  it("el HTML escapa lo que escribe quien reserva", () => {
    const html = aHtml("Hola, <script>alert(1)</script>:\n\n[Cambiar](https://ejemplo.com/a?b=1&c=2)");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain('href="https://ejemplo.com/a?b=1&amp;c=2"');
  });

  it("el nombre de pila sale con la primera en mayúscula", () => {
    expect(nombreDePila("  ana maría lópez ")).toBe("Ana");
    expect(nombreDePila("ÁLVARO")).toBe("Álvaro");
    expect(["ANA-MARÍA RUIZ", "j.carlos", "O'CONNOR", "mª josé", "عائشة محمد", "  "].map(nombreDePila)).toEqual(["Ana-María", "J.Carlos", "O'Connor", "Mª", "عائشة", ""]);
  });

  it("todas las plantillas por defecto se rellenan sin dejar ninguna variable sin resolver", () => {
    const v = variablesDe({
      reserva: {
        id: "00000000-0000-0000-0000-000000000000",
        inicio: MARTES_10,
        fin: "2026-12-08T09:45:00.000Z",
        zona: "America/Bogota",
        nombre: "Cliente Uno",
        email: "cliente1@correo.com",
        telefono: "+57 3001234567",
        respuestas: { reto: "Ordenar la agenda" },
        meet_url: "https://meet.google.com/abc-defg-hij",
        gestion_token: "token-de-prueba-xxxxxxxxxxxxxxxx",
      } as never,
      evento: { nombre: "Llamada de diagnóstico", slug: "llamada", minutos: 45, preguntas: [{ id: "reto", texto: "¿Qué quieres resolver?", tipo: "larga", opciones: [], otro: false, obligatoria: true }], ubicacion: "meet", ubicacion_detalle: "", zona: "Europe/Madrid" } as never,
      closer: { nombre: "Persona 1", enlace_propio: null, zona: "Europe/Madrid" } as never,
      ajustes: { negocio: "Estudio Ejemplo", web: "https://ejemplo.com", ruta_reservar: "/reservar", firma: "El equipo de {{negocio}}" } as never,
      enlaces: { web: "https://ejemplo.com", ruta_reservar: "/reservar", funciones: "https://prueba.supabase.co/functions/v1" },
      motivo: "Un imprevisto",
    });
    for (const nombre of Object.keys(PLANTILLAS) as (keyof typeof PLANTILLAS)[]) {
      const c = componer(nombre, v, null, "#1f5a96");
      expect(c, nombre).not.toBeNull();
      expect(c!.asunto + c!.texto, nombre).not.toMatch(/\{\{|\}\}/);
    }
    // En la zona de quien reserva: las 10:00 de Madrid son las 4 am en Bogotá.
    expect(componer("confirmacion", v, null)!.texto).toContain("de 4 am a 4:45 am (hora de Colombia)");
  });

  it("en el aviso a la closer, cada pregunta lleva su respuesta debajo y lo que escribe la persona no se vuelve un enlace", () => {
    const pregunta = (id: string, texto: string) => ({ id, texto, tipo: "larga", opciones: [], otro: false, obligatoria: true });
    const v = variablesDe({
      reserva: {
        id: "00000000-0000-0000-0000-000000000000",
        inicio: MARTES_10,
        fin: "2026-12-08T09:45:00.000Z",
        zona: "Europe/Madrid",
        nombre: "Ana [pulsa aquí](https://malo.ejemplo)",
        email: "cliente1@correo.com",
        telefono: "+34 600112233",
        respuestas: { reto: "Entra [aquí](https://malo.ejemplo)", meta: "Una pareja estable" },
        gestion_token: "token-de-prueba-xxxxxxxxxxxxxxxx",
      } as never,
      evento: { nombre: "Llamada", slug: "llamada", minutos: 45, preguntas: [pregunta("reto", "¿Qué te pasa?"), pregunta("meta", "¿Qué quieres?")], ubicacion: "meet", ubicacion_detalle: "", zona: "Europe/Madrid" } as never,
      closer: { nombre: "Persona 1", enlace_propio: null, zona: "Europe/Madrid" } as never,
      ajustes: { negocio: "Estudio Ejemplo", web: "https://ejemplo.com", ruta_reservar: "/reservar", firma: "" } as never,
      enlaces: { web: "https://ejemplo.com", ruta_reservar: "/reservar", funciones: "https://prueba.supabase.co/functions/v1" },
    });
    const c = componer("aviso_closer", v, null)!;
    expect(c.texto).toContain("\n\n¿Qué quieres?\nUna pareja estable");
    expect(c.html).not.toContain(">aquí</a>");
    expect(c.html).not.toContain(">pulsa aquí</a>");
  });
});
