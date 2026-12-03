// Piezas que comparten las pantallas del panel.
import type { ReactNode } from "react";
import type { Franja } from "../../../supabase/functions/_compartido/disponibilidad.ts";
import { lugarDeZona, PAISES } from "../../../supabase/functions/_compartido/paises.ts";
import type { Ajustes, CloserConHorario, Evento } from "../../../supabase/functions/_compartido/tipos.ts";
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

/** Las zonas horarias para los selectores: las de los países de la lista y, si el navegador las da, todas. */
export function zonas(): { zona: string; nombre: string }[] {
  const todas = new Set<string>(PAISES.map((p) => p.zona));
  try {
    for (const z of (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? []) todas.add(z);
  } catch {
    /* navegadores antiguos: solo las de la lista */
  }
  return [...todas].map((zona) => ({ zona, nombre: `${lugarDeZona(zona)} · ${zona}` })).sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
}

export function SelectorZona(p: { valor: string; cambiar: (z: string) => void }) {
  return (
    <select value={p.valor} onChange={(e) => p.cambiar(e.target.value)}>
      {zonas().map((z) => (
        <option key={z.zona} value={z.zona}>
          {z.nombre}
        </option>
      ))}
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
