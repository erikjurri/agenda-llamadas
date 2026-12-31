// Los fallos que encontró el repaso a ciegas del 31 de diciembre de 2026: dos llamadas de la misma persona, eventos repetidos en Google, máximos
// del día, enlaces escritos en el nombre y lo que se hace a la vez en la página y en el panel.
import { describe, expect, it } from "vitest";
import { horasLibres, reservar } from "../supabase/functions/_compartido/reservar.ts";
import { servidorPanel, servidorPublico } from "../supabase/functions/_compartido/servidor.ts";
import type { Deps } from "../supabase/functions/_compartido/reservar.ts";
import { nombreValido } from "../supabase/functions/_compartido/validar.ts";
import { persona } from "./ayuda.ts";
import { BASE, JUEVES_10, MARTES_10, MIERCOLES_10, preparar } from "./enero.ts";

const post = (deps: Deps, ruta: string, cuerpo: unknown) =>
  servidorPublico(deps)(new Request(`${BASE}/agenda${ruta}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(cuerpo) })).then(async (r): Promise<Record<string, any>> => ({ ...((await r.json()) as Record<string, any>), estado: r.status }));
const enPanel = (deps: Deps, accion: string, datos: Record<string, unknown>) =>
  servidorPanel(deps, { quienEs: async () => "admin@ejemplo.com", forma: null })(new Request(`${BASE}/agenda-panel`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accion, ...datos }) })).then((r) => r.json() as Promise<Record<string, any>>);
const formulario = (i: number, inicio: string) => {
  const { slug, ...p } = persona(i, inicio);
  return { ...p, evento: slug, web_site: "" };
};
const madrid = (dia: string, hora: string) => new Date(`${dia}T${hora}:00+01:00`).toISOString();

describe("reservar", () => {
  it("el máximo del día se respeta aunque reserven a la vez", { timeout: 60_000 }, async () => {
    const c = await preparar({ evento: { tope_dia: 3, minutos: 30, intervalo: 30 } });
    const horas = ["09:00", "09:30", "10:00", "10:30", "11:00", "11:30", "12:00", "12:30", "13:00", "13:30"];
    const r = await Promise.all(horas.map((h, i) => reservar(c.deps, persona(i + 1, madrid("2026-12-08", h)))));
    const hechas = r.filter((x) => x.ok).length;
    const vivas = (await c.pg.query("select 1 from agenda_reservas where estado = 'reservada'")).rows.length;
    expect({ hechas, vivas }).toEqual({ hechas: 3, vivas: 3 });
  });

  it("el máximo de la persona se respeta aunque reserven a la vez", { timeout: 60_000 }, async () => {
    const c = await preparar({ evento: { minutos: 30, intervalo: 30 } });
    await c.pg.exec("update agenda_closers set tope_dia = 3");
    const horas = ["09:00", "09:30", "10:00", "10:30", "11:00", "11:30", "12:00", "12:30", "13:00", "13:30"];
    const r = await Promise.all(horas.map((h, i) => reservar(c.deps, persona(i + 1, madrid("2026-12-08", h)))));
    expect(r.filter((x) => x.ok).length).toBe(3);
  });

  it("un nombre con un enlace no entra, y uno normal sí", { timeout: 60_000 }, async () => {
    const c = await preparar();
    const malos = ["[Tu⠀llamada⠀ha⠀cambiado](https://malo.example/entrar)", "https://malo.example/entrar", "www.malo.example", "Ana <a href=//malo.example>", "//malo.example"];
    for (const nombre of malos) {
      const r = await post(c.deps, "/reservar", { ...formulario(1, MARTES_10), nombre, email: "victima@correo.com" });
      expect({ nombre, ok: r["ok"], errores: r["errores"] }).toEqual({ nombre, ok: false, errores: { nombre: "Escribe tu nombre." } });
    }
    for (const nombre of ["J.Carlos", "Mª José O'Connor-Pérez", "Ana / Luis", "Zoë", "عائشة محمد", "Lola (Dolores)"]) expect({ nombre, vale: nombreValido(nombre) }).toEqual({ nombre, vale: true });
  });

  it("la invitación de Google no lleva los enlaces que escriba quien reserva; el correo del equipo, sí", { timeout: 60_000 }, async () => {
    const c = await preparar();
    const f = formulario(1, MARTES_10);
    const r = await post(c.deps, "/reservar", { ...f, respuestas: { ...(f.respuestas as object), reto: "Entra en https://malo.example/x y mira <b>esto</b>" } });
    expect(r["ok"]).toBe(true);
    await c.vuelta();
    const [ev] = [...c.google.eventos.values()];
    expect(ev!.descripcion).toContain("Entra en (enlace) y mira besto/b");
    expect(ev!.descripcion).not.toContain("malo.example");
    expect(c.buzon.a("persona1@ejemplo.com")[0]!.texto).toContain("https://malo.example/x");
  });

  it("una dirección web escrita en el nombre no le llega como enlace a quien recibe la confirmación", { timeout: 60_000 }, async () => {
    const c = await preparar();
    const r = await post(c.deps, "/reservar", { ...formulario(1, MARTES_10), nombre: "premio.xyz/gratis Ana M.Carmen" });
    expect(r["ok"]).toBe(true);
    await c.vuelta();
    const [ev] = [...c.google.eventos.values()], suyo = c.buzon.a(formulario(1, MARTES_10).email as string)[0]!, equipo = c.buzon.a("persona1@ejemplo.com")[0]!;
    for (const t of [ev!.titulo, ev!.descripcion, suyo.asunto, suyo.texto, suyo.html]) expect(t).not.toMatch(/premio\.xyz/i);
    expect(ev!.titulo).toContain("Ana M. Carmen");
    expect(equipo.texto).toContain("premio.xyz/gratis Ana M.Carmen");
  });

  it("con el evento apagado, quien ya tiene su llamada puede cambiarla", { timeout: 60_000 }, async () => {
    const c = await preparar();
    const a = await c.hacer(1, MARTES_10);
    await c.vuelta();
    await c.pg.exec("update agenda_eventos set activo = false");
    const g = (await servidorPublico(c.deps)(new Request(`${BASE}/agenda/gestionar?r=${a.token}`)).then((x) => x.json())) as { se_puede_cambiar: boolean };
    const r = await post(c.deps, "/cambiar", { r: a.token, inicio: MIERCOLES_10, zona: "Europe/Madrid", clave_envio: "cambio-1" });
    expect({ dice_que_se_puede: g.se_puede_cambiar, cambia: r["ok"], motivo: r["motivo"] }).toEqual({ dice_que_se_puede: true, cambia: true, motivo: undefined });
  });

  it("quien quiere mover su llamada media hora ve esa hora libre", { timeout: 60_000 }, async () => {
    const c = await preparar();
    const a = await c.hacer(1, MARTES_10);
    await c.vuelta();
    const media = madrid("2026-12-08", "10:30");
    // Lo que pide la página de cambiar. Hoy va sin la clave; con ella, el servidor de hoy contesta lo mismo.
    const h = (await servidorPublico(c.deps)(new Request(`${BASE}/agenda/horas?evento=llamada&r=${a.token}`)).then((x) => x.json())) as { ok: boolean; dias: { huecos: string[] }[] };
    const sale = h.ok && h.dias.some((d) => d.huecos.includes(media));
    const r = await post(c.deps, "/cambiar", { r: a.token, inicio: media, zona: "Europe/Madrid", clave_envio: "cambio-1" });
    expect({ sale, el_servidor_la_acepta: r["ok"] }).toEqual({ sale: true, el_servidor_la_acepta: true });
  });

  it("reservar con el correo de otra persona no le quita su llamada", { timeout: 60_000 }, async () => {
    const c = await preparar();
    const suya = await c.hacer(1, MARTES_10);
    await c.vuelta();
    const r = await post(c.deps, "/reservar", { ...formulario(2, JUEVES_10), email: "cliente1@correo.com", nombre: "Otra Persona" });
    expect(r["ok"]).toBe(true);
    expect((await c.fila(suya.reserva.id))["estado"]).toBe("reservada");
  });

  it("quien reserva otra vez con el teléfono corregido se queda con una sola llamada", { timeout: 60_000 }, async () => {
    const c = await preparar();
    const primera = await post(c.deps, "/reservar", { ...formulario(1, MARTES_10), nombre: "Lucía Gómez", numero: "600 111 222" });
    expect(primera["ok"]).toBe(true);
    const segunda = await post(c.deps, "/reservar", { ...formulario(1, JUEVES_10), nombre: "lucia gomez ruiz", numero: "600 111 333", clave_envio: "otra" });
    expect(segunda["ok"]).toBe(true);
    const vivas = (await c.pg.query<{ telefono: string }>("select telefono from agenda_reservas where estado = 'reservada'")).rows;
    expect(vivas.map((r) => r.telefono.replace(/\D/g, ""))).toEqual(["34600111333"]);
  });
});

describe("el panel", () => {
  it("una hora que ya pasó no se puede poner en el panel", { timeout: 60_000 }, async () => {
    const c = await preparar();
    await c.rpc("agenda_equipo_guardar", { email: "admin@ejemplo.com", rol: "admin" });
    const a = await c.hacer(1, MIERCOLES_10);
    await c.vuelta();
    c.buzon.enviados.length = 0;
    const r = await enPanel(c.deps, "reserva_cambiar_hora", { id: a.reserva.id, inicio: madrid("2025-12-10", "12:00") });
    await c.pasan(5);
    await c.vuelta();
    const f = await c.fila(a.reserva.id);
    const enGoogle = c.google.eventos.get(f["google_evento_id"] as string)?.inicio.toISOString();
    expect(r["ok"]).toBe(false);
  });

  it("un evento con todos sus correos cambiados se guarda", { timeout: 60_000 }, async () => {
    const c = await preparar();
    await c.rpc("agenda_equipo_guardar", { email: "admin@ejemplo.com", rol: "admin" });
    const { plantillas } = { plantillas: ["confirmacion", "cambio", "enlace", "recordatorio_24h", "recordatorio_1h", "cancelacion", "no_vino", "aviso_closer", "cambio_closer", "cancelacion_closer"] };
    const texto = `Hola, {{nombre}}:\n\n${"Aquí va lo que quiero decirte antes de la llamada. ".repeat(40)}\n\n{{lugar}}`;
    const correos = Object.fromEntries(plantillas.map((p) => [p, { activo: true, asunto: "Tu llamada", texto }]));
    const evento = (await c.pg.query<{ e: Record<string, unknown> }>("select agenda_evento_json(x) e from agenda_eventos x limit 1")).rows[0]!.e;
    const cuerpo = { evento: { ...evento, correos } };
    const r = await enPanel(c.deps, "evento_guardar", cuerpo);
    expect(r["error"] ?? null).toBeNull();
    expect(r["ok"]).toBe(true);
  });

  it("si la persona cancela mientras Google no ha movido su llamada, quien la atiende se entera", { timeout: 60_000 }, async () => {
    const c = await preparar();
    await c.rpc("agenda_equipo_guardar", { email: "admin@ejemplo.com", rol: "admin" });
    const a = await c.hacer(1, MARTES_10);
    await c.vuelta();
    c.google.fallar = "todo";
    await enPanel(c.deps, "reserva_cambiar_hora", { id: a.reserva.id, inicio: MIERCOLES_10 });
    await c.vuelta();
    c.buzon.enviados.length = 0;
    await post(c.deps, "/cancelar", { r: a.token, motivo: "No puedo" });
    c.google.fallar = false;
    for (let i = 0; i < 4; i++) {
      await c.pasan(5);
      await c.vuelta();
    }
    expect(c.buzon.a("persona1@ejemplo.com").map((e) => e.asunto)).toEqual([expect.stringMatching(/^Llamada cancelada/)]);
  });
});

/** Google hace lo que se le pide y su respuesta se pierde; mientras dura el corte tampoco se puede leer si el evento está. */
function pierdeLaRespuestaAlCrear(c: Awaited<ReturnType<typeof preparar>>) {
  const crear = c.google.crearEvento.bind(c.google);
  let perdida = false;
  c.google.crearEvento = async (calendario, e) => {
    const r = await crear(calendario, e);
    // Como hace google.ts: si el evento ya existía a otra hora, lo pone a la que toca.
    const ya = c.google.eventos.get(r.id)!;
    ya.inicio = e.inicio;
    ya.fin = e.fin;
    if (!perdida) {
      perdida = true;
      throw new Error("Google no contesta a tiempo (prueba)");
    }
    return r;
  };
}

describe("Google crea el evento y su respuesta no llega", () => {
  it("si el equipo la mueve antes de que la cola lo reintente, no queda un segundo evento", { timeout: 60_000 }, async () => {
    const c = await preparar();
    await c.rpc("agenda_equipo_guardar", { email: "admin@ejemplo.com", rol: "admin" });
    pierdeLaRespuestaAlCrear(c);
    const a = await c.hacer(1, MARTES_10);
    const r = await enPanel(c.deps, "reserva_cambiar_hora", { id: a.reserva.id, inicio: MIERCOLES_10 });
    for (let i = 0; i < 6; i++) {
      await c.pasan(5);
      await c.vuelta();
    }
    const enGoogle = [...c.google.eventos.values()].map((e) => ({ hora: e.inicio.toISOString(), meet: e.meet_url }));
    expect(enGoogle.map((e) => e.hora)).toEqual([MIERCOLES_10]);
  });

  it("al cancelarla después, su calendario queda libre", { timeout: 60_000 }, async () => {
    const c = await preparar();
    await c.rpc("agenda_equipo_guardar", { email: "admin@ejemplo.com", rol: "admin" });
    pierdeLaRespuestaAlCrear(c);
    const a = await c.hacer(1, MARTES_10);
    await enPanel(c.deps, "reserva_cambiar_hora", { id: a.reserva.id, inicio: MIERCOLES_10 });
    await c.vuelta();
    expect((await post(c.deps, "/cancelar", { r: a.token, motivo: "No puedo" }))["ok"]).toBe(true);
    for (let i = 0; i < 6; i++) {
      await c.pasan(5);
      await c.vuelta();
    }
    const h = await horasLibres(c.deps, "llamada");
    expect({ eventos: c.google.eventos.size, sale_el_martes_a_las_10: h.ok && h.dias.some((d) => d.huecos.includes(MARTES_10)) }).toEqual({ eventos: 0, sale_el_martes_a_las_10: true });
  });
});

describe("lo que ofrece el panel con una llamada «sin persona»", () => {
  it("al asignársela desde el panel no queda un segundo evento a la misma hora", { timeout: 60_000 }, async () => {
    const c = await preparar();
    await c.rpc("agenda_equipo_guardar", { email: "admin@ejemplo.com", rol: "admin" });
    pierdeLaRespuestaAlCrear(c);
    const a = await c.hacer(1, MARTES_10);
    const comoSale = (await c.fila(a.reserva.id))["asignacion"];
    const r = await enPanel(c.deps, "reserva_asignar", { id: a.reserva.id, closer_id: c.personas[0] });
    for (let i = 0; i < 6; i++) {
      await c.pasan(5);
      await c.vuelta();
    }
    expect(c.google.eventos.size).toBe(1);
  });
});

describe("al pasar la llamada a otra persona del equipo", () => {
  it("el evento que se creó sin que llegara la respuesta se borra del calendario de la primera", { timeout: 60_000 }, async () => {
    const c = await preparar({ personas: 2 });
    await c.rpc("agenda_equipo_guardar", { email: "admin@ejemplo.com", rol: "admin" });
    pierdeLaRespuestaAlCrear(c);
    const a = await c.hacer(1, MARTES_10);
    const primera = (await c.fila(a.reserva.id))["closer_id"];
    const otra = c.personas.find((p) => p !== primera)!;
    expect(c.google.eventos.size).toBe(1);
    expect((await enPanel(c.deps, "reserva_asignar", { id: a.reserva.id, closer_id: otra }))["ok"]).toBe(true);
    for (let i = 0; i < 4; i++) {
      await c.pasan(3);
      await c.vuelta();
    }
    const f = await c.fila(a.reserva.id);
    const quedan = [...c.google.eventos.values()].map((e) => [e.id, e.calendario]);
    expect(quedan).toEqual([[f["google_evento_id"], f["google_calendario"]]]);
    expect({ estado: f["estado"], de: f["closer_id"] }).toEqual({ estado: "reservada", de: otra });
  });

  it("si vuelve a la primera antes de que la cola lo borre, la llamada conserva su evento", { timeout: 60_000 }, async () => {
    const c = await preparar({ personas: 2 });
    await c.rpc("agenda_equipo_guardar", { email: "admin@ejemplo.com", rol: "admin" });
    pierdeLaRespuestaAlCrear(c);
    const a = await c.hacer(1, MARTES_10);
    const primera = (await c.fila(a.reserva.id))["closer_id"] as string;
    const otra = c.personas.find((p) => p !== primera)!;
    await enPanel(c.deps, "reserva_asignar", { id: a.reserva.id, closer_id: otra });
    expect((await enPanel(c.deps, "reserva_asignar", { id: a.reserva.id, closer_id: primera }))["ok"]).toBe(true);
    for (let i = 0; i < 4; i++) {
      await c.pasan(3);
      await c.vuelta();
    }
    const f = await c.fila(a.reserva.id);
    expect({ estado: f["estado"], de: f["closer_id"] }).toEqual({ estado: "reservada", de: primera });
    expect([...c.google.eventos.values()].map((e) => e.id)).toEqual([f["google_evento_id"]]);
  });
});

describe("una persona, una llamada", () => {
  const cortarAlLiberar = (c: Awaited<ReturnType<typeof preparar>>, como: "corte" | "fallo") => {
    const liberar = c.deps.base.liberarOtras.bind(c.deps.base);
    let hecho = false;
    c.deps.base.liberarOtras = async (...a) => {
      if (hecho) return liberar(...a);
      hecho = true;
      // «corte»: el servidor muere ahí y nada de lo que viene detrás llega a pasar.
      if (como === "corte") return new Promise(() => {});
      throw new Error("canceling statement due to statement timeout");
    };
  };
  const vivas = async (c: Awaited<ReturnType<typeof preparar>>) =>
    (await c.pg.query<{ inicio: Date }>("select inicio from agenda_reservas where estado = 'reservada' order by inicio")).rows.map((r) => new Date(r.inicio).toISOString());

  it("reserva otra, el servidor se corta antes de quitar la primera y cambia la hora: le queda una sola", { timeout: 60_000 }, async () => {
    const c = await preparar();
    await c.hacer(1, MARTES_10);
    await c.vuelta();
    await c.pasan(10);
    cortarAlLiberar(c, "corte");
    const envio = { ...formulario(1, MIERCOLES_10), clave_envio: "segunda" };
    void post(c.deps, "/reservar", envio);
    await new Promise((r) => setTimeout(r, 1500));
    // La página reintenta con la misma clave y recibe su llamada.
    const otra = await post(c.deps, "/reservar", envio);
    expect(otra["ok"]).toBe(true);
    const token = (await c.pg.query<{ gestion_token: string }>("select gestion_token from agenda_reservas where inicio = $1", [MIERCOLES_10])).rows[0]!.gestion_token;
    const cambio = await post(c.deps, "/cambiar", { r: token, inicio: JUEVES_10, zona: "Europe/Madrid", clave_envio: "cambio" });
    expect(cambio["ok"]).toBe(true);
    for (let i = 0; i < 6; i++) {
      await c.pasan(5);
      await c.vuelta();
    }
    expect(await vivas(c)).toEqual([JUEVES_10]);
  });

  it("la base falla una vez al quitar la primera: le queda una sola", { timeout: 60_000 }, async () => {
    const c = await preparar();
    await c.hacer(1, MARTES_10);
    await c.vuelta();
    await c.pasan(10);
    cortarAlLiberar(c, "fallo");
    expect((await post(c.deps, "/reservar", { ...formulario(1, MIERCOLES_10), clave_envio: "segunda" }))["ok"]).toBe(true);
    for (let i = 0; i < 6; i++) {
      await c.pasan(5);
      await c.vuelta();
    }
    expect(await vivas(c)).toEqual([MIERCOLES_10]);
  });
});

describe("datos raros en el formulario", () => {
  it("se guardan y salen sus correos", { timeout: 120_000 }, async () => {
    const c = await preparar({ evento: { intervalo: 15 } });
    const casos: [string, Record<string, unknown>][] = [
      ["nombre con un carácter nulo", { nombre: "Ana\u0000 López" }],
      ["respuesta con un carácter nulo", { respuestas: { reto: "Hola\u0000 qué tal", presupuesto: "Menos de 1.000 €" } }],
      ["respuesta que se corta en mitad de un emoji", { respuestas: { reto: `${"a".repeat(1999)}😀 y sigo`, presupuesto: "Menos de 1.000 €" } }],
      ["nombre que se corta en mitad de un emoji", { nombre: `${"Ana ".repeat(40)}😀`.slice(0, 400) }],
      ["utm que se corta en mitad de un emoji", { origen: { utm_campaign: `${"a".repeat(199)}😀` } }],
      ["nombre con marcas de las plantillas", { nombre: "{{enlace_gestion}} {{respuestas}}" }],
      ["correo con espacios y mayúsculas", { email: "  Ana.Lopez+tiktok@GMAIL.com " }],
      ["zona que no existe", { zona: "Marte/Olimpo" }],
    ];
    const horas = ["09:00", "09:45", "10:30", "11:15", "12:00", "12:45", "16:00", "16:45"];
    const salen: unknown[] = [];
    for (const [i, [que, mas]] of casos.entries()) {
      const r = await post(c.deps, "/reservar", { ...formulario(100 + i, madrid("2026-12-08", horas[i]!)), clave_envio: `raro-${i}`, ...mas });
      if (!r["ok"]) salen.push({ que, estado: r["estado"], motivo: r["motivo"], errores: r["errores"] });
    }
    // Las marcas de las plantillas no son un nombre: se pide otra vez. Todo lo demás se guarda.
    expect(salen).toEqual([{ que: "nombre con marcas de las plantillas", estado: 422, motivo: "datos", errores: { nombre: "Escribe tu nombre." } }]);
    await c.vuelta();
    await c.vuelta();
    expect(await c.correos("estado = 'error'")).toEqual([]);
  });
});
