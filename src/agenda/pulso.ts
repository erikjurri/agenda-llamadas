// Enterarse al momento de que la agenda cambió (alguien reservó o canceló, o el equipo cambió un horario) para volver a
// pedir las horas. Con Supabase Realtime en producción y con EventSource en el servidor local. El aviso no lleva datos:
// solo «algo cambió». Cada página espera un rato al azar (de 0,3 a 1 segundo) antes de volver a pedir, para que cien
// páginas abiertas no pidan las horas en el mismo milisegundo.

/** Lo mínimo de un cliente de Supabase que hace falta (supabase-js v2). */
export type ClienteRealtime = {
  channel(nombre: string): {
    on(tipo: "postgres_changes", filtro: { event: "INSERT"; schema: "public"; table: "agenda_pulso" }, cb: () => void): { subscribe(): unknown };
  };
  removeChannel(canal: unknown): unknown;
};

export type FuentePulso = { supabase: ClienteRealtime } | { eventos: string } | null | undefined;

export function escucharCambios(fuente: FuentePulso, alCambiar: () => void): () => void {
  if (!fuente) return () => undefined;
  let reloj: ReturnType<typeof setTimeout> | null = null;
  const avisar = () => {
    if (reloj) return;
    reloj = setTimeout(
      () => {
        reloj = null;
        alCambiar();
      },
      300 + Math.random() * 700,
    );
  };
  let cerrar: () => void;
  if ("supabase" in fuente) {
    const canal = fuente.supabase
      .channel(`agenda-pulso-${Math.random().toString(36).slice(2)}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "agenda_pulso" }, avisar)
      .subscribe();
    cerrar = () => fuente.supabase.removeChannel(canal);
  } else {
    const es = new EventSource(fuente.eventos);
    es.onmessage = avisar;
    cerrar = () => es.close();
  }
  // Al volver a la pestaña después de un rato, las horas pueden haber cambiado: se piden otra vez.
  const alVolver = () => {
    if (document.visibilityState === "visible") avisar();
  };
  document.addEventListener("visibilitychange", alVolver);
  return () => {
    if (reloj) clearTimeout(reloj);
    document.removeEventListener("visibilitychange", alVolver);
    cerrar();
  };
}
