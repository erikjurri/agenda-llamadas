// Que cada página abierta enseñe siempre las horas de ahora, sin que nadie la recargue. Se vuelven a pedir:
//   · cuando la base avisa de que algo cambió (alguien reservó o canceló, el equipo tocó un horario o una cita de Google Calendar), con
//     Supabase Realtime en producción y con EventSource en el servidor local. El aviso no lleva datos: solo «algo cambió»;
//   · cada cierto rato, por si el aviso en directo se ha cortado o hay más páginas abiertas de las que admite;
//   · al volver a la pestaña o recuperar la conexión.
// Con la pestaña tapada no se pide nada.
import { useEffect, useRef } from "react";

type Filtro = { event: "INSERT"; schema: "public"; table: "agenda_pulso"; filter?: string };

/** Lo mínimo de un cliente de Supabase que hace falta (supabase-js v2). */
export type ClienteRealtime = {
  channel(nombre: string): {
    on(tipo: "postgres_changes", filtro: Filtro, cb: () => void): { subscribe(alCambiarDeEstado?: (estado: string) => void): unknown };
  };
  removeChannel(canal: unknown): unknown;
};

export type FuentePulso = { supabase: ClienteRealtime } | { eventos: string } | null | undefined;

export type OpcionesPulso = {
  /** Para el panel: también lo que solo le interesa a él (una llamada que ya tiene su evento, un «No vino»). */
  todo?: boolean;
};

/** Cuándo se vuelve a pedir, en milisegundos. */
export const RITMO = {
  /** Tras un aviso, un rato al azar entre estos dos: cien páginas abiertas no preguntan en el mismo milisegundo. */
  pronto: [300, 1_000] as const,
  /** La base calla los avisos seguidos durante dos segundos. Pasado ese rato se mira otra vez, por lo que cambió entre medias. */
  repaso: 2_200,
  /** Entre una vez y la siguiente, como poco. */
  minimo: 3_000,
  /** Sin el aviso en directo, cada tanto; con él, de vez en cuando por si alguno se perdió. Más un rato al azar de hasta un tercio. */
  sinAviso: 45_000,
  conAviso: 5 * 60_000,
};

export function escucharCambios(fuente: FuentePulso, alCambiar: () => void, o: OpcionesPulso = {}): () => void {
  let reloj: ReturnType<typeof setTimeout> | null = null;
  /** Cuándo toca la siguiente vez. */
  let toca = Infinity;
  let ultima = -Infinity;
  /** Hasta cuándo puede haber cambios que la base no ha avisado: hay que mirar después. */
  let repasar = 0;
  let enDirecto = false;
  let cortado = false;

  const aLaVista = () => document.visibilityState !== "hidden";
  const pronto = () => Date.now() + RITMO.pronto[0] + Math.random() * (RITMO.pronto[1] - RITMO.pronto[0]);

  /** Pide las horas en ese momento, o antes si ya estaba previsto. */
  const programar = (cuando: number) => {
    const a = Math.max(cuando, ultima + RITMO.minimo);
    if (a >= toca) return;
    if (reloj) clearTimeout(reloj);
    toca = a;
    reloj = setTimeout(mirar, Math.max(0, a - Date.now()));
  };
  const deVezEnCuando = () => {
    const cada = enDirecto && ultima > 0 ? RITMO.conAviso : RITMO.sinAviso;
    programar(Date.now() + cada * (1 + Math.random() / 3));
  };
  const mirar = () => {
    reloj = null;
    toca = Infinity;
    // Con la pestaña tapada no se pide: al volver a ella se piden enseguida (alVolver).
    if (!aLaVista()) return;
    ultima = Date.now();
    if (repasar > ultima) programar(repasar);
    else deVezEnCuando();
    alCambiar();
  };
  const aviso = () => {
    repasar = Date.now() + RITMO.repaso;
    if (aLaVista()) programar(pronto());
  };
  const estado = (conectado: boolean) => {
    const seCorta = enDirecto && !conectado;
    enDirecto = conectado;
    // Lo que cambió mientras estaba cortado no lo avisó nadie.
    if (conectado && cortado && aLaVista()) programar(pronto());
    if (seCorta) deVezEnCuando();
    cortado = !conectado;
  };

  let cerrar: () => void = () => undefined;
  if (fuente && "supabase" in fuente) {
    const canal = fuente.supabase
      .channel(`agenda-pulso-${Math.random().toString(36).slice(2)}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "agenda_pulso", ...(o.todo ? {} : { filter: "tabla=neq.panel" }) }, aviso)
      .subscribe((e) => estado(e === "SUBSCRIBED"));
    cerrar = () => fuente.supabase.removeChannel(canal);
  } else if (fuente) {
    const es = new EventSource(fuente.eventos);
    es.onmessage = (m) => {
      if (o.todo || m.data !== "panel") aviso();
    };
    es.onopen = () => estado(true);
    es.onerror = () => estado(false);
    cerrar = () => es.close();
  }

  const alVolver = () => {
    if (aLaVista()) programar(pronto());
  };
  document.addEventListener("visibilitychange", alVolver);
  window.addEventListener("online", alVolver);
  deVezEnCuando();
  return () => {
    if (reloj) clearTimeout(reloj);
    document.removeEventListener("visibilitychange", alVolver);
    window.removeEventListener("online", alVolver);
    cerrar();
  };
}

/**
 * Lo mismo para un componente de React; con `activo` a false deja de mirar. El canal solo se rehace cuando cambia lo que importa: el
 * cliente de Supabase o la dirección de los eventos. Que la web que la incrusta escriba `pulso={{ supabase }}` (un objeto nuevo en cada
 * render) o que `alCambiar` sea otra función en cada render no cambia de canal.
 */
export function usarPulso(fuente: FuentePulso, alCambiar: () => void, o: OpcionesPulso & { activo?: boolean } = {}): void {
  const ultima = useRef(alCambiar);
  ultima.current = alCambiar;
  const cliente = fuente && "supabase" in fuente ? fuente.supabase : null;
  const eventos = fuente && "eventos" in fuente ? fuente.eventos : null;
  const activo = o.activo ?? true;
  const todo = !!o.todo;
  useEffect(() => {
    if (!activo) return;
    const f: FuentePulso = cliente ? { supabase: cliente } : eventos ? { eventos } : null;
    return escucharCambios(f, () => ultima.current(), { todo });
  }, [cliente, eventos, activo, todo]);
}
