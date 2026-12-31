// Piezas que comparten las pantallas del panel.
import { type ReactNode, useId, useMemo } from "react";
import type { Franja } from "../../../supabase/functions/_compartido/disponibilidad.ts";
import { lugarDeZona, PAISES } from "../../../supabase/functions/_compartido/paises.ts";
import { aUtc, fechaLocal, horaEn } from "../../../supabase/functions/_compartido/tiempo.ts";
import type { Ajustes, CloserConHorario, Evento } from "../../../supabase/functions/_compartido/tipos.ts";
import type { Salud } from "../../../supabase/functions/_compartido/base.ts";
import type { AgendaApi } from "../api.ts";

export type EventoPanel = Evento & { closers: string[]; proximas: number };
export type CloserPanel = CloserConHorario & { eventos: string[]; proximas: number };
export type CuentaPanel = { email: string; rol: "admin" | "closer" };
export type DatosPanel = {
  ok: true;
  rol: { rol: "admin" | "closer"; closer_id: string | null };
  eventos: EventoPanel[];
  closers: CloserPanel[];
  equipo: CuentaPanel[];
  ajustes: Ajustes;
  cifras: { proximas: number; sin_closer: number; correos_error: number };
  /** Lo que le falla a la agenda ahora mismo. Solo lo recibe quien es admin. */
  salud?: Salud | null;
};

export type Contexto = {
  api: AgendaApi;
  datos: DatosPanel;
  recargar: () => Promise<void>;
  avisar: (texto: string, mal?: boolean) => void;
  /** La dirección pública de reservar: https://tuweb.com/reservar */
  urlReservar: string;
};

export type Horario = { semana: { dia: number; franjas: Franja[] }[]; fechas: { fecha: string; franjas: Franja[] }[] };

export function Campo(p: { etiqueta: string; ayuda?: ReactNode; ancho?: boolean; children: ReactNode }) {
  return (
    <label className={`agp-campo ${p.ancho ? "agp-ancho" : ""}`}>
      <span>{p.etiqueta}</span>
      {p.children}
      {p.ayuda && <small>{p.ayuda}</small>}
    </label>
  );
}

export function Marca(p: { etiqueta: ReactNode; valor: boolean; cambiar: (v: boolean) => void; ayuda?: string }) {
  return (
    <div>
      <label className="agp-marca">
        <input type="checkbox" checked={p.valor} onChange={(e) => p.cambiar(e.target.checked)} />
        <span>{p.etiqueta}</span>
      </label>
      {p.ayuda && <small className="agp-ayuda">{p.ayuda}</small>}
    </div>
  );
}

/** Un bloque que se abre y se cierra: plegado enseña su título y el resumen de lo que lleva dentro. */
export function Plegable(p: { titulo: string; resumen: string; abierto: boolean; alternar: () => void; children: ReactNode }) {
  const id = useId();
  return (
    <section className="agp-bloque agp-plegable">
      <h3>
        <button type="button" aria-expanded={p.abierto} aria-controls={id} onClick={p.alternar}>
          <span>
            {p.titulo}
            <small>{p.resumen}</small>
          </span>
          <i aria-hidden="true" />
        </button>
      </h3>
      <div id={id} className="agp-dentro" hidden={!p.abierto}>
        {p.abierto && p.children}
      </div>
    </section>
  );
}

/** Un instante, como lo pide un campo de día y hora: en la zona que se le diga, sin mirar la del ordenador. */
export const aCampo = (iso: string | null, zona: string): string => (iso ? `${fechaLocal(new Date(iso), zona).clave}T${horaEn(iso, zona)}` : "");

/** Lo escrito en ese campo, como se guarda. Vacío o a medias, null. */
export function deCampo(valor: string, zona: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(valor);
  if (!m) return null;
  const [, a, me, d, h, mi] = m.map(Number) as [number, number, number, number, number, number];
  return aUtc(a, me, d, h, mi, zona).toISOString();
}

/** Las zonas para elegir: primero los países por su nombre, y después todas las ciudades. */
export function zonas(): { paises: { zona: string; nombre: string }[]; ciudades: { zona: string; nombre: string }[] } {
  const paises = new Map<string, string>();
  for (const p of PAISES) if (!paises.has(p.zona)) paises.set(p.zona, p.codigo === "US" ? `${p.nombre} (Nueva York)` : p.codigo === "CA" ? `${p.nombre} (Toronto)` : p.nombre);
  const todas = new Set<string>(PAISES.flatMap((p) => [p.zona, ...(p.otras ?? [])]));
  try {
    for (const z of (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? []) todas.add(z);
  } catch {
    /* navegadores antiguos: solo las de la lista */
  }
  const porNombre = (a: { nombre: string }, b: { nombre: string }) => a.nombre.localeCompare(b.nombre, "es");
  return {
    paises: [...paises].map(([zona, nombre]) => ({ zona, nombre })).sort(porNombre),
    ciudades: [...todas].filter((z) => !paises.has(z)).map((zona) => ({ zona, nombre: lugarDeZona(zona) })).sort(porNombre),
  };
}

export function SelectorZona(p: { valor: string; cambiar: (z: string) => void; apagado?: boolean }) {
  const { paises, ciudades } = useMemo(zonas, []);
  const opciones = (lista: { zona: string; nombre: string }[]) =>
    lista.map((z) => (
      <option key={z.zona} value={z.zona}>
        {z.nombre}
      </option>
    ));
  return (
    <select value={p.valor} disabled={p.apagado} onChange={(e) => p.cambiar(e.target.value)}>
      <optgroup label="Países">{opciones(paises)}</optgroup>
      <optgroup label="Otras ciudades">{opciones(ciudades)}</optgroup>
    </select>
  );
}

/** «diagnostico-gratis» a partir de «Diagnóstico gratis». */
export const slugDe = (t: string): string =>
  t
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "llamada";

/** Copia un texto y avisa. */
export async function copiar(texto: string, avisar: Contexto["avisar"], que = "Copiado"): Promise<void> {
  try {
    await navigator.clipboard.writeText(texto);
    avisar(`${que}.`);
  } catch {
    avisar("No se ha podido copiar: selecciónalo y cópialo a mano.", true);
  }
}
