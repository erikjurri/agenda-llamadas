// Lo que comparten las pruebas: una base Postgres en memoria (PGlite) con la migración entera, un Google
// Calendar de mentira y unas dependencias con el reloj y el azar fijos.
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { baseAgenda, rpcSql, type Rpc } from "../supabase/functions/_compartido/base.ts";
import { CacheAgenda } from "../supabase/functions/_compartido/cache.ts";
import { ErrorGoogle, type EntradaLista, type EventoNuevo, type GoogleCalendar } from "../supabase/functions/_compartido/google.ts";
import type { Deps } from "../supabase/functions/_compartido/reservar.ts";

export const MIGRACION_1 = readFileSync(new URL("../supabase/migrations/20261204000000_agenda.sql", import.meta.url), "utf8");
export const MIGRACION_2 = readFileSync(new URL("../supabase/migrations/20261206000000_arreglos_revision.sql", import.meta.url), "utf8");

export async function baseDePrueba(): Promise<{ pg: PGlite; rpc: Rpc }> {
  const pg = new PGlite();
  await pg.exec(MIGRACION_1);
  await pg.exec(MIGRACION_2);
  return { pg, rpc: rpcSql((sql, params) => pg.query(sql, params) as Promise<{ rows: Record<string, unknown>[] }>) };
}

export type EventoGoogle = EventoNuevo & { id: string; calendario: string; meet_url: string | null };

/** Un Google Calendar en memoria. `ocupadoExtra` simula citas personales; `fallar` hace que todo lance. */
export class GoogleDeMentira implements GoogleCalendar {
  eventos = new Map<string, EventoGoogle>();
  ocupadoExtra = new Map<string, { inicio: number; fin: number }[]>();
  calendarios: EntradaLista[] = [];
  fallar: false | "todo" | "crear" = false;
  llamadas = { lista: 0, ocupado: 0, crear: 0, borrar: 0, mover: 0 };
  borrados: string[] = [];

  constructor(calendarios: string[] = []) {
    this.calendarios = calendarios.map((id, i) => ({ id, summary: id, primary: i === 0, accessRole: "writer" }));
  }
  private comprobar(que: "todo" | "crear") {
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
        .filter((t) => t.fin > desde.getTime() && t.inicio < hasta.getTime());
      salida.set(id, { tramos, error: null });
    }
    return salida;
  }
  async crearEvento(calendario: string, e: EventoNuevo) {
    this.llamadas.crear += 1;
    this.comprobar("crear");
    const id = `ev${e.peticion.replace(/-/g, "")}`;
    const ya = this.eventos.get(id);
    if (ya) return { id, meet_url: ya.meet_url };
    const meet_url = e.meet ? `https://meet.google.com/${id.slice(2, 5)}-${id.slice(5, 9)}-${id.slice(9, 12)}` : null;
    this.eventos.set(id, { ...e, id, calendario, meet_url });
    return { id, meet_url };
  }
  async borrarEvento(_calendario: string, id: string) {
    this.llamadas.borrar += 1;
    this.comprobar("todo");
    if (!this.eventos.delete(id)) throw new ErrorGoogle("No existe", 410);
    this.borrados.push(id);
  }
  async inicioEvento(_calendario: string, id: string) {
    return this.eventos.get(id)?.inicio.getTime() ?? null;
  }
  async moverEvento(_calendario: string, id: string, inicio: Date, fin: Date, _zona?: string, _avisar?: boolean, descripcion?: string) {
    this.llamadas.mover += 1;
    this.comprobar("todo");
    const e = this.eventos.get(id);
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

/** Crea un evento y dos personas del equipo que lo atienden. Devuelve sus ids. */
export async function sembrar(rpc: Rpc, opciones: { personas?: number; evento?: Record<string, unknown>; zonaPersona?: string[] } = {}) {
  await rpc("agenda_ajustes_guardar", { negocio: "Estudio Ejemplo", web: "https://ejemplo.com", firma: "El equipo de {{negocio}}" });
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
  numero: `600 000 ${String(i).padStart(3, "0")}`,
  zona: "Europe/Madrid",
  respuestas: { reto: "Quiero ordenar mi agenda", presupuesto: "Más de 1.000 €" },
  clave_envio: `envio-${i}`,
});
