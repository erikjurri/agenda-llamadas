// Lo que comparten las pruebas: una base Postgres en memoria (PGlite) con la migración entera, un Google
// Calendar de mentira y unas dependencias con el reloj y el azar fijos.
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { baseAgenda, rpcSql, type Rpc } from "../supabase/functions/_compartido/base.ts";
import { CacheAgenda } from "../supabase/functions/_compartido/cache.ts";
import { ErrorGoogle, idEvento, type EntradaLista, type EventoNuevo, type EventoTocado, type GoogleCalendar, type HuecosLeidos, PERMISO_RETIRADO } from "../supabase/functions/_compartido/google.ts";
import { parecidoAlHueco } from "../supabase/functions/_compartido/huecos.ts";
import type { Deps } from "../supabase/functions/_compartido/reservar.ts";

export const MIGRACION_1 = readFileSync(new URL("../supabase/migrations/20261204000000_agenda.sql", import.meta.url), "utf8");
export const MIGRACION_2 = readFileSync(new URL("../supabase/migrations/20261206000000_arreglos_revision.sql", import.meta.url), "utf8");
export const MIGRACION_3 = readFileSync(new URL("../supabase/migrations/20261222000000_arreglos_diciembre.sql", import.meta.url), "utf8");
export const MIGRACION_4 = readFileSync(new URL("../supabase/migrations/20261231000000_arreglos_mucha_gente.sql", import.meta.url), "utf8");

/** El reloj de las pruebas: lunes 7 de diciembre de 2026, a las 8:00 de Madrid. */
export const AHORA = new Date("2026-12-07T07:00:00Z");

/**
 * La base de las pruebas vive en la misma fecha que el resto del código: now() y current_date salen de un reloj que
 * empieza en AHORA. Sin esto, las pruebas dejan de pasar en cuanto el calendario de verdad adelanta a la fecha fija.
 */
export const conReloj = (sql: string): string => sql.replace(/\bnow\(\)/g, "public.reloj_de_prueba()").replace(/\bcurrent_date\b/g, "public.reloj_de_prueba()::date");

export async function baseDePrueba(ahora: Date = AHORA, atraso = 10 * 60_000): Promise<{ pg: PGlite; rpc: Rpc; reloj: () => Date; pasan: (minutos: number) => Promise<void> }> {
  const pg = new PGlite();
  // De serie, diez minutos antes que el código: un correo recién programado para «ahora» no sale hasta que la prueba lo dice.
  let desfase = Date.now() - ahora.getTime() + atraso;
  const ponerReloj = () => pg.exec(`create or replace function public.reloj_de_prueba() returns timestamptz language sql stable as $$ select transaction_timestamp() - interval '${desfase} milliseconds' $$;`);
  await ponerReloj();
  // También las consultas sueltas de las pruebas («enviar_en = now()») van con ese reloj.
  const exec = pg.exec.bind(pg);
  const query = pg.query.bind(pg);
  pg.exec = ((sql: string, o?: never) => exec(conReloj(sql), o)) as typeof pg.exec;
  pg.query = ((sql: string, p?: unknown[], o?: never) => query(conReloj(sql), p, o)) as typeof pg.query;
  await pg.exec(MIGRACION_1);
  await pg.exec(MIGRACION_2);
  await pg.exec(MIGRACION_3);
  await pg.exec(MIGRACION_4);
  return {
    pg,
    rpc: rpcSql((sql, params) => pg.query(sql, params) as Promise<{ rows: Record<string, unknown>[] }>),
    /** La hora de la base, para que el código vaya con la misma: corre sola y se adelanta con `pasan`. */
    reloj: () => new Date(Date.now() - desfase),
    pasan: async (minutos: number) => {
      desfase -= minutos * 60_000;
      await ponerReloj();
    },
  };
}

export type EventoGoogle = EventoNuevo & { id: string; calendario: string; meet_url: string | null };

/** Un evento que su dueña ha puesto a mano en su calendario. Sin `libre`, queda «Ocupado», como los crea Google. */
export type Cita = { calendario: string; titulo: string; inicio: number; fin: number; libre?: boolean; todo_el_dia?: boolean };

/** Un Google Calendar en memoria. `ocupadoExtra` simula citas personales; `fallar` hace que todo lance. */
export class GoogleDeMentira implements GoogleCalendar {
  eventos = new Map<string, EventoGoogle>();
  ocupadoExtra = new Map<string, { inicio: number; fin: number }[]>();
  /** Lo que cada una tiene puesto a mano en su calendario: los eventos de hueco, libres u ocupados, y cualquier otra cita. */
  citas: Cita[] = [];
  /** Calendarios cuyos eventos no se pueden leer, con su error. */
  fallarHuecos = new Map<string, { error: string; pasajero: boolean }>();
  calendarios: EntradaLista[] = [];
  /** «permiso»: la cuenta le ha retirado el permiso a la agenda. */
  fallar: false | "todo" | "crear" | "borrar" | "permiso" = false;
  /** Los eventos se crean, pero la sala de Meet tarda en estar. */
  salaTarda = false;
  llamadas = { lista: 0, ocupado: 0, huecos: 0, crear: 0, borrar: 0, mover: 0, cambios: 0 };
  borrados: string[] = [];
  /** Lo que se ha tocado en Google Calendar, para `cambios`. */
  private tocados = new Map<string, { calendario: string; borrado: boolean; tocado: number }>();
  private respuestas = new Map<string, string>();
  /** La hora de Google. */
  reloj: () => number = () => AHORA.getTime();

  constructor(calendarios: string[] = []) {
    this.calendarios = calendarios.map((id, i) => ({ id, summary: id, primary: i === 0, accessRole: "writer" }));
  }
  /** Su dueña arrastra una llamada a otra hora (o le cambia la duración), hace `hace` milisegundos. */
  arrastrar(id: string, inicio: number, minutos = 45, hace = 5 * 60_000) {
    const e = this.eventos.get(id)!;
    e.inicio = new Date(inicio);
    e.fin = new Date(inicio + minutos * 60_000);
    this.tocar(id, e.calendario, false, hace);
  }
  /** Su dueña la borra de su calendario. */
  tirar(id: string, hace = 5 * 60_000) {
    const { calendario } = this.eventos.get(id)!;
    this.eventos.delete(id);
    this.tocar(id, calendario, true, hace);
  }
  /** Su dueña la pasa a otro calendario suyo: del de antes sale como borrada. */
  pasarA(id: string, calendario: string) {
    const e = this.eventos.get(id)!;
    this.tocar(id, e.calendario, true, 5 * 60_000);
    e.calendario = calendario;
  }
  /** Quien reservó contesta a la invitación. */
  contestar(id: string, respuesta: string) {
    this.respuestas.set(id, respuesta);
    this.tocar(id, this.eventos.get(id)!.calendario, false, 0);
  }
  /** Cualquier otra cita que aparece en un calendario. */
  apuntarCita(calendario: string, inicio: number, minutos: number) {
    this.citas.push({ calendario, titulo: "Dentista", inicio, fin: inicio + minutos * 60_000 });
    this.tocar(`cita${this.citas.length}`, calendario, false, 0);
  }
  private tocar(id: string, calendario: string, borrado: boolean, hace: number) {
    this.tocados.set(id, { calendario, borrado, tocado: this.reloj() - hace });
  }
  async cambios(calendario: string, desde: Date): Promise<EventoTocado[]> {
    this.llamadas.cambios += 1;
    this.comprobar("todo");
    return [...this.tocados]
      .filter(([, t]) => t.calendario === calendario && t.tocado >= desde.getTime())
      .map(([id, t]) => {
        const e = t.borrado ? undefined : this.eventos.get(id);
        const invitado = e?.invitado ? [{ email: e.invitado.email, respuesta: this.respuestas.get(id) ?? "needsAction" }] : [];
        return { id, borrado: t.borrado, inicio: e?.inicio.getTime() ?? null, fin: e?.fin.getTime() ?? null, tocado: t.tocado, invitados: invitado };
      });
  }
  async salaDe(_calendario: string, id: string) {
    this.comprobar("todo");
    const e = this.eventos.get(id);
    if (!e || this.salaTarda) return null;
    e.meet_url ??= `https://meet.google.com/${id.slice(2, 5)}-tard-${id.slice(9, 12)}`;
    return e.meet_url;
  }
  private comprobar(que: "todo" | "crear" | "borrar") {
    if (this.fallar === "permiso") throw new ErrorGoogle("Google ha retirado el permiso (prueba)", 400, PERMISO_RETIRADO);
    if (this.fallar === "todo" || this.fallar === que) throw new ErrorGoogle("Google no contesta (prueba)", 503);
  }
  async lista() {
    this.llamadas.lista += 1;
    this.comprobar("todo");
    return this.calendarios;
  }
  async ocupado(ids: string[], desde: Date, hasta: Date) {
    this.llamadas.ocupado += 1;
    this.comprobar("todo");
    const salida = new Map<string, { tramos: { inicio: number; fin: number }[]; error: string | null }>();
    for (const id of ids) {
      const tramos = [...this.eventos.values()]
        .filter((e) => e.calendario.toLowerCase() === id.toLowerCase())
        .map((e) => ({ inicio: e.inicio.getTime(), fin: e.fin.getTime() }))
        .concat(this.ocupadoExtra.get(id) ?? [])
        .concat(this.citas.filter((c) => c.calendario === id && !c.libre).map((c) => ({ inicio: c.inicio, fin: c.fin })))
        .filter((t) => t.fin > desde.getTime() && t.inicio < hasta.getTime());
      salida.set(id, { tramos, error: null });
    }
    return salida;
  }
  async huecos(ids: string[], desde: Date, hasta: Date, nombre: string) {
    this.llamadas.huecos += 1;
    const salida = new Map<string, HuecosLeidos>();
    for (const id of ids) {
      const fallo = this.fallar === "todo" ? { error: "Google no contesta (prueba)", pasajero: true } : this.fallarHuecos.get(id);
      if (fallo) {
        salida.set(id, { eventos: [], ...fallo });
        continue;
      }
      const eventos = this.citas
        .filter((c) => c.calendario === id && c.fin > desde.getTime() && c.inicio < hasta.getTime())
        .flatMap((c) => {
          const parecido = parecidoAlHueco(c.titulo, nombre);
          return parecido ? [{ inicio: c.inicio, fin: c.fin, titulo: c.titulo, nombre: parecido, libre: c.libre === true, todo_el_dia: c.todo_el_dia === true }] : [];
        });
      salida.set(id, { eventos, error: null, pasajero: false });
    }
    return salida;
  }
  /** El id de un evento es de su calendario: si otro calendario ya tiene uno con el mismo, este se guarda con su calendario delante. */
  private clave(calendario: string, id: string): string {
    const suya = `${calendario.toLowerCase()} ${id}`;
    const e = this.eventos.get(id);
    return this.eventos.has(suya) || (e && e.calendario.toLowerCase() !== calendario.toLowerCase()) ? suya : id;
  }
  async crearEvento(calendario: string, e: EventoNuevo) {
    this.llamadas.crear += 1;
    this.comprobar("crear");
    const id = idEvento(e.peticion);
    const clave = this.clave(calendario, id);
    const ya = this.eventos.get(clave);
    if (ya) return { id, meet_url: ya.meet_url };
    const meet_url = e.meet && !this.salaTarda ? `https://meet.google.com/${id.slice(2, 5)}-${id.slice(5, 9)}-${id.slice(9, 12)}` : null;
    this.eventos.set(clave, { ...e, id, calendario, meet_url });
    return { id, meet_url };
  }
  async borrarEvento(calendario: string, id: string) {
    this.llamadas.borrar += 1;
    this.comprobar("borrar");
    if (!this.eventos.delete(this.clave(calendario, id))) throw new ErrorGoogle("No existe", 410);
    this.borrados.push(id);
  }
  async inicioEvento(calendario: string, id: string) {
    const e = this.eventos.get(this.clave(calendario, id));
    return e && e.calendario.toLowerCase() === calendario.toLowerCase() ? e.inicio.getTime() : null;
  }
  async moverEvento(calendario: string, id: string, inicio: Date, fin: Date, _zona?: string, _avisar?: boolean, descripcion?: string) {
    this.llamadas.mover += 1;
    this.comprobar("todo");
    const e = this.eventos.get(this.clave(calendario, id));
    if (!e) throw new ErrorGoogle("No existe", 404);
    e.inicio = inicio;
    e.fin = fin;
    if (descripcion !== undefined) e.descripcion = descripcion;
  }
}

/** Un azar que se repite: siempre la misma secuencia. */
export function azarFijo(semilla = 7): () => number {
  let x = semilla;
  return () => {
    x = (x * 1103515245 + 12345) % 2 ** 31;
    return x / 2 ** 31;
  };
}

export function depsDePrueba(rpc: Rpc, google: GoogleCalendar | null, ahora: Date, extra: Partial<Deps> = {}): Deps & { registro: string[] } {
  const registro: string[] = [];
  return {
    base: baseAgenda(rpc),
    google,
    funciones: "https://prueba.supabase.co/functions/v1",
    web: "https://ejemplo.com",
    ahora: () => ahora,
    azar: azarFijo(),
    log: (m, d) => registro.push(d === undefined ? m : `${m} ${JSON.stringify(d)}`),
    cache: new CacheAgenda(() => ahora.getTime()),
    registro,
    ...extra,
  };
}

/** Las franjas de lunes a viernes, de 9:00 a 14:00 y de 16:00 a 20:00. */
export const SEMANA_LABORAL = [1, 2, 3, 4, 5].map((dia) => ({
  dia,
  franjas: [
    { desde: "09:00", hasta: "14:00" },
    { desde: "16:00", hasta: "20:00" },
  ],
}));

/**
 * Crea un evento y dos personas del equipo que lo atienden. Devuelve sus ids. Las horas salen del horario del panel, salvo con
 * `huecos_por: "calendario"`, con las horas sacadas de los eventos de cada calendario.
 */
export async function sembrar(
  rpc: Rpc,
  opciones: { personas?: number; evento?: Record<string, unknown>; zonaPersona?: string[]; huecos_por?: "calendario" | "horario" } = {},
) {
  await rpc("agenda_ajustes_guardar", {
    negocio: "Estudio Ejemplo",
    web: "https://ejemplo.com",
    firma: "El equipo de {{negocio}}",
    huecos_por: opciones.huecos_por ?? "horario",
  });
  const ids: string[] = [];
  const n = opciones.personas ?? 2;
  for (let i = 0; i < n; i++) {
    const r = (await rpc("agenda_closer_guardar", {
      closer: {
        nombre: `Persona ${i + 1}`,
        email: `persona${i + 1}@ejemplo.com`,
        calendario: `persona${i + 1}@ejemplo.com`,
        zona: opciones.zonaPersona?.[i] ?? "Europe/Madrid",
      },
      horario: { semana: SEMANA_LABORAL },
    })) as { ok: boolean; closer: { id: string }; error?: string };
    if (!r.ok) throw new Error(r.error);
    ids.push(r.closer.id);
  }
  const ev = (await rpc("agenda_evento_guardar", {
    evento: {
      slug: "llamada",
      nombre: "Llamada de diagnóstico",
      anfitrion: "Equipo Ejemplo",
      minutos: 45,
      intervalo: 30,
      antelacion_minutos: 120,
      dias_vista: 14,
      zona: "Europe/Madrid",
      preguntas: [
        { id: "reto", texto: "¿Qué quieres resolver?", tipo: "larga", opciones: [], otro: false, obligatoria: true },
        { id: "presupuesto", texto: "¿Cuánto puedes invertir?", tipo: "una", opciones: ["Menos de 1.000 €", "Más de 1.000 €"], otro: false, obligatoria: true },
      ],
      ...opciones.evento,
    },
    closers: ids,
  })) as { ok: boolean; evento: { id: string; slug: string }; error?: string };
  if (!ev.ok) throw new Error(ev.error);
  return { evento: ev.evento, personas: ids };
}

export const persona = (i: number, inicio: string) => ({
  slug: "llamada",
  inicio,
  nombre: `Cliente ${i}`,
  email: `cliente${i}@correo.com`,
  prefijo: "+34",
  numero: `600 ${String(i).padStart(6, "0")}`,
  zona: "Europe/Madrid",
  respuestas: { reto: "Quiero ordenar mi agenda", presupuesto: "Más de 1.000 €" },
  clave_envio: `envio-${i}`,
});
