// Un servidor se puede cortar en cualquier momento. Aquí se corta después de cada paso que da fuera de su memoria (una consulta a la base,
// una llamada a Google, un correo mandado), en cada cosa que hace la agenda. Al final todo tiene que quedar igual que si no se hubiera
// cortado: la llamada, su evento de Google y quién se entera.
import { describe, expect, it } from "vitest";
import { darVuelta } from "../supabase/functions/_compartido/cola.ts";
import { CacheAgenda } from "../supabase/functions/_compartido/cache.ts";
import type { Cartero, Envio } from "../supabase/functions/_compartido/correos.ts";
import type { Deps } from "../supabase/functions/_compartido/reservar.ts";
import { servidorPanel, servidorPublico } from "../supabase/functions/_compartido/servidor.ts";
import { baseAgenda } from "../supabase/functions/_compartido/base.ts";
import { persona } from "./ayuda.ts";
import { BASE, MARTES_10, MIERCOLES_10, preparar } from "./enero.ts";

type Ctx = Awaited<ReturnType<typeof preparar>>;
type Llamada = { id: string; ev: string; token: string };
const YO = "persona1@ejemplo.com";
const CLIENTE = "cliente1@correo.com";
const MIERCOLES = Date.parse(MIERCOLES_10);

/** Un servidor que se corta después de su paso número `n`. Lo último queda hecho, pero ya no sigue ni contesta. */
function queSeCorta(c: Ctx, n: number) {
  let pasos = 0;
  let corta: () => void = () => undefined;
  const corte = new Promise<"cortado">((r) => (corta = () => r("cortado")));
  const nunca = () => new Promise<never>(() => undefined);
  const paso = <A extends unknown[], R>(f: (...a: A) => Promise<R>) => async (...a: A): Promise<R> => {
    if (pasos >= n) return nunca();
    const r = await f(...a).then((v) => ({ v }), (e: unknown) => ({ e }));
    if (++pasos >= n) {
      corta();
      return nunca();
    }
    if ("e" in r) throw r.e;
    return r.v;
  };
  const google = new Proxy(c.google, {
    get: (g, k) => {
      const f = Reflect.get(g, k) as unknown;
      return typeof f === "function" ? paso((f as (...a: unknown[]) => Promise<unknown>).bind(g)) : f;
    },
  });
  return { deps: { ...c.deps, google, base: baseAgenda(paso(c.rpc)), cache: new CacheAgenda(() => c.reloj().getTime()) } as Deps, cartero: { nombre: "prueba", enviar: paso((e: Envio) => c.buzon.enviar(e)) } as Cartero, corte };
}

type Caso = {
  nombre: string;
  /** Lo que pasa antes, con el servidor entero. */
  antes?: (c: Ctx, a: Llamada) => Promise<void> | void;
  /** Lo que se corta. Devuelve si quien lo hizo ha recibido una respuesta. */
  hace: (s: { deps: Deps; cartero: Cartero }, a: Llamada) => Promise<unknown>;
  /** Quien no recibe respuesta lo vuelve a hacer (la página lo repite sola; en el panel, quien lo pulsó). La cola se repite siempre. */
  repite?: boolean;
  /** Lo que hace después, sin esperar a que la cola termine lo que se quedó a medias. */
  despues?: (s: { deps: Deps; cartero: Cartero }, token: string) => Promise<unknown>;
  /** Lo que tiene que haber recibido quien reservó, y a qué hora está la llamada al final (null: cancelada). */
  recibe: RegExp;
  hora: string | null;
  sinLlamada?: boolean;
  /** Si se corta antes de decirle a quien la atiende que tenía esa llamada, tampoco se le dice que se ha cancelado. */
  equipoPuedeNoSaberlo?: boolean;
};

/** Lo que manda la página de reservar. */
const formulario = (i: number, inicio: string) => {
  const { slug, ...p } = persona(i, inicio);
  return { ...p, evento: slug, web_site: "" };
};
const post = (deps: Deps, ruta: string, cuerpo: unknown) => servidorPublico(deps)(new Request(`${BASE}/agenda${ruta}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(cuerpo) })).then((r) => r.json());
const enPanel = (deps: Deps, accion: string, datos: Record<string, unknown>) =>
  servidorPanel(deps, { quienEs: async () => "admin@ejemplo.com", forma: null })(new Request(`${BASE}/agenda-panel`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accion, ...datos }) })).then((r) => r.json());

const CASOS: Caso[] = [
  { nombre: "reservar", sinLlamada: true, repite: true, hace: (s) => post(s.deps, "/reservar", formulario(1, MARTES_10)), recibe: /^Llamada reservada: martes 8/, hora: MARTES_10 },
  { nombre: "reservar y cancelar enseguida", sinLlamada: true, repite: true, hace: (s) => post(s.deps, "/reservar", formulario(1, MARTES_10)), despues: (s, token) => post(s.deps, "/cancelar", { r: token }), recibe: /cancelad/i, hora: null, equipoPuedeNoSaberlo: true },
  { nombre: "reservar y cambiar la hora enseguida", sinLlamada: true, repite: true, hace: (s) => post(s.deps, "/reservar", formulario(1, MARTES_10)), despues: (s, token) => post(s.deps, "/cambiar", { r: token, inicio: MIERCOLES_10, zona: "Europe/Madrid", clave_envio: "cambio-uno" }), recibe: /cambia de hora: miércoles 9/, hora: MIERCOLES_10 },
  { nombre: "cambiar de hora desde su enlace", repite: true, hace: (s, a) => post(s.deps, "/cambiar", { r: a.token, inicio: MIERCOLES_10, zona: "Europe/Madrid", clave_envio: "cambio-uno" }), recibe: /cambia de hora: miércoles 9/, hora: MIERCOLES_10 },
  { nombre: "cancelar desde su enlace", repite: true, hace: (s, a) => post(s.deps, "/cancelar", { r: a.token, motivo: "Me ha surgido un viaje" }), recibe: /cancelad/i, hora: null },
  { nombre: "cancelar desde el panel", repite: true, hace: (s, a) => enPanel(s.deps, "reserva_cancelar", { id: a.id, motivo: "" }), recibe: /cancelad/i, hora: null },
  { nombre: "cambiar la hora en el panel", repite: true, hace: (s, a) => enPanel(s.deps, "reserva_cambiar_hora", { id: a.id, inicio: MIERCOLES_10 }), recibe: /cambia de hora: miércoles 9/, hora: MIERCOLES_10 },
  { nombre: "la cola, cuando su dueña mueve la llamada en Google", antes: (c, a) => c.google.arrastrar(a.ev, MIERCOLES), hace: (s) => darVuelta(s.deps, s.cartero), recibe: /cambia de hora: miércoles 9/, hora: MIERCOLES_10 },
  { nombre: "la cola, cuando su dueña borra la llamada en Google", antes: (c, a) => c.google.tirar(a.ev), hace: (s) => darVuelta(s.deps, s.cartero), recibe: /cancelad/i, hora: null },
];

async function prueba(caso: Caso, n: number) {
  const c = await preparar();
  await c.rpc("agenda_equipo_guardar", { email: "admin@ejemplo.com", rol: "admin" });
  let a: Llamada = { id: "", ev: "", token: "" };
  if (!caso.sinLlamada) {
    const r = await c.hacer(1, MARTES_10);
    await c.vuelta();
    await c.pasan(10);
    a = { id: r.reserva.id, ev: (await c.fila(r.reserva.id))["google_evento_id"] as string, token: r.token };
  }
  c.buzon.enviados.length = 0;
  await caso.antes?.(c, a);
  const s = queSeCorta(c, n);
  let respuesta: unknown;
  const como = await Promise.race([caso.hace(s, a).then((r) => ((respuesta = r), "contesta" as const)), s.corte]);
  const mandados = c.buzon.enviados.length;
  const entero = { deps: c.deps, cartero: c.buzon as Cartero };
  if (como === "cortado" && caso.repite) respuesta = await caso.hace(entero, a);
  await caso.despues?.(entero, (respuesta as { token: string }).token);
  for (let i = 0; i < 4; i++) {
    await c.pasan(3);
    await c.vuelta();
  }
  const vivas = (await c.pg.query<{ inicio: Date; google_evento_id: string | null; meet_url: string | null; asignacion: string }>("select * from agenda_reservas where estado = 'reservada'")).rows;
  const asuntos = (para: string) => c.buzon.a(para).map((e) => e.asunto);
  const distintos = (para: string) => [...new Set(asuntos(para))];
  const salida = {
    sigue: como === "cortado",
    resultado: {
      vivas: vivas.map((r) => [r.inicio.toISOString(), r.asignacion, c.google.eventos.get(r.google_evento_id ?? "")?.inicio.toISOString() ?? null, !!r.meet_url]),
      eventos: c.google.eventos.size,
      correos: distintos(CLIENTE),
      // Si se corta con un correo ya mandado y sin apuntar, ese puede salir otra vez. Ninguno más.
      sinRepetir: c.buzon.enviados.length - distintos(CLIENTE).length - distintos(YO).length <= (mandados ? 1 : 0),
      equipo: distintos(YO).length,
      quedan: (await c.correos("estado in ('pendiente', 'enviando') and enviar_en <= now()")).length,
      fallos: await c.fallos(),
    },
  };
  await c.pg.close();
  return salida;
}

describe("se corte donde se corte, acaba igual", () => {
  for (const caso of CASOS) {
    it(caso.nombre, { timeout: 400_000 }, async () => {
      const entera = await prueba(caso, Infinity);
      expect(entera.resultado).toEqual({
        vivas: caso.hora ? [[caso.hora, "asignada", caso.hora, true]] : [],
        eventos: caso.hora ? 1 : 0,
        correos: [expect.stringMatching(caso.recibe)],
        sinRepetir: true,
        // Lo que ha hecho ella en su calendario no hace falta decírselo.
        equipo: caso.antes ? 0 : 1,
        quedan: 0,
        fallos: [],
      });
      for (let n = 1; ; n++) {
        const x = await prueba(caso, n);
        if (!x.sigue) break;
        const equipo = caso.equipoPuedeNoSaberlo && x.resultado.equipo === 0 ? 0 : entera.resultado.equipo;
        expect({ corte: n, ...x.resultado }).toEqual({ corte: n, ...entera.resultado, equipo });
      }
    });
  }
});
