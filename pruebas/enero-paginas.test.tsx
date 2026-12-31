// @vitest-environment jsdom
// Que las páginas abiertas enseñen siempre lo de ahora sin recargarlas, y que cien a la vez no pregunten sin parar.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgendaApi, Gestion, Horas } from "../src/agenda/api.ts";
import { GestionarReserva } from "../src/agenda/GestionarReserva.tsx";
import { type ClienteRealtime, escucharCambios } from "../src/agenda/pulso.ts";
import { ReservaLlamada } from "../src/agenda/ReservaLlamada.tsx";
import type { EventoPublico } from "../supabase/functions/_compartido/tipos.ts";

const MINUTO = 60_000;

/** El aviso en directo de Supabase: `latir` es un cambio en la base; `estado`, cómo va la conexión. */
function directo() {
  const canales = new Set<{ filtro: { filter?: string }; aviso: () => void; estado: (e: string) => void }>();
  const supabase = {
    channel: () => ({
      on: (_t: string, filtro: { filter?: string }, aviso: () => void) => ({
        subscribe: (estado: (e: string) => void) => {
          const c = { filtro, aviso, estado };
          canales.add(c);
          return c;
        },
      }),
    }),
    removeChannel: (c: unknown) => canales.delete(c as never),
  } as unknown as ClienteRealtime;
  return { fuente: { supabase }, canales, latir: () => canales.forEach((c) => c.aviso()), estado: (e: string) => canales.forEach((c) => c.estado(e)) };
}

let visible = true;
const taparPestana = (tapada: boolean) => {
  visible = !tapada;
  document.dispatchEvent(new Event("visibilitychange"));
};

beforeEach(() => {
  visible = true;
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-07T07:00:00Z"));
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => (visible ? "visible" : "hidden"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("cuándo vuelve a pedir las horas una página abierta", () => {
  const abrir = (d = directo(), todo = false) => {
    const veces: number[] = [];
    const cero = Date.now();
    const cerrar = escucharCambios(d.fuente, () => veces.push(Date.now() - cero), { todo });
    return { ...d, veces, cerrar };
  };

  it("tras un aviso, antes de un segundo, y otra vez poco después por lo que cambió entre medias", () => {
    const p = abrir();
    p.estado("SUBSCRIBED");
    p.latir();
    vi.advanceTimersByTime(1_000);
    expect(p.veces).toHaveLength(1);
    expect(p.veces[0]).toBeGreaterThanOrEqual(300);
    vi.advanceTimersByTime(5_000);
    expect(p.veces).toHaveLength(2);
    expect(p.veces[1]! - p.veces[0]!).toBeGreaterThanOrEqual(2_200);
    // Y ya no más hasta dentro de unos minutos.
    vi.advanceTimersByTime(4 * MINUTO);
    expect(p.veces).toHaveLength(2);
  });

  it("con avisos sin parar, una vez cada tres segundos como mucho", () => {
    const p = abrir();
    p.estado("SUBSCRIBED");
    for (let i = 0; i < 600; i++) {
      p.latir();
      vi.advanceTimersByTime(100);
    }
    expect(p.veces.length).toBeGreaterThanOrEqual(15);
    expect(p.veces.length).toBeLessThanOrEqual(21);
    for (let i = 1; i < p.veces.length; i++) expect(p.veces[i]! - p.veces[i - 1]!).toBeGreaterThanOrEqual(3_000);
  });

  it("cien páginas con el mismo aviso no preguntan en el mismo momento", () => {
    const d = directo();
    const paginas = Array.from({ length: 100 }, () => abrir(d));
    d.estado("SUBSCRIBED");
    d.latir();
    vi.advanceTimersByTime(1_000);
    const momentos = paginas.map((p) => p.veces[0]!);
    expect(momentos.every((m) => m >= 300 && m <= 1_000)).toBe(true);
    expect(new Set(momentos).size).toBeGreaterThan(50);
  });

  it("sin aviso en directo, cada minuto más o menos; con él, cada varios minutos", () => {
    const sin = abrir();
    vi.advanceTimersByTime(10 * MINUTO);
    expect(sin.veces.length).toBeGreaterThanOrEqual(10);
    expect(sin.veces.length).toBeLessThanOrEqual(14);
    sin.cerrar();
    const con = abrir();
    con.estado("SUBSCRIBED");
    vi.advanceTimersByTime(20 * MINUTO);
    expect(con.veces.length).toBeGreaterThanOrEqual(3);
    expect(con.veces.length).toBeLessThanOrEqual(5);
  });

  it("si el aviso en directo se corta, vuelve al ritmo de antes; al recuperarlo, mira enseguida lo que se perdió", () => {
    const p = abrir();
    p.estado("SUBSCRIBED");
    vi.advanceTimersByTime(2 * MINUTO);
    const antes = p.veces.length;
    p.estado("CHANNEL_ERROR");
    vi.advanceTimersByTime(3 * MINUTO);
    expect(p.veces.length - antes).toBeGreaterThanOrEqual(3);
    vi.advanceTimersByTime(5_000);
    const cortado = p.veces.length;
    p.estado("SUBSCRIBED");
    vi.advanceTimersByTime(4_000);
    expect(p.veces.length).toBe(cortado + 1);
  });

  it("con la pestaña tapada no pide nada, y al volver a ella, enseguida", () => {
    const p = abrir();
    p.estado("SUBSCRIBED");
    taparPestana(true);
    p.latir();
    vi.advanceTimersByTime(60 * MINUTO);
    expect(p.veces).toEqual([]);
    taparPestana(false);
    vi.advanceTimersByTime(1_000);
    expect(p.veces).toHaveLength(1);
  });

  it("al recuperar la conexión, mira enseguida", () => {
    const p = abrir();
    window.dispatchEvent(new Event("online"));
    vi.advanceTimersByTime(1_000);
    expect(p.veces).toHaveLength(1);
  });

  it("las páginas de reservar no escuchan lo que solo cambia en el panel, y al cerrarse no queda nada en marcha", () => {
    const d = directo();
    const publica = abrir(d);
    const panel = abrir(d, true);
    expect([...d.canales].map((c) => c.filtro.filter)).toEqual(["tabla=neq.panel", undefined]);
    publica.cerrar();
    panel.cerrar();
    expect(d.canales.size).toBe(0);
    vi.advanceTimersByTime(60 * MINUTO);
    window.dispatchEvent(new Event("online"));
    vi.advanceTimersByTime(MINUTO);
    expect([publica.veces, panel.veces]).toEqual([[], []]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

const EVENTO = {
  slug: "diagnostico",
  nombre: "Sesión de diagnóstico",
  descripcion: "",
  anfitrion: "Equipo",
  foto_url: null,
  minutos: 45,
  zona: "Europe/Madrid",
  ubicacion: "meet",
  telefono: "no",
  preguntas: [],
  confirmacion: "",
  redirigir_url: null,
  color: null,
  ubicacion_texto: "Videollamada de Google Meet",
} as unknown as EventoPublico;
const H1 = "2026-12-08T09:00:00.000Z";
const H2 = "2026-12-08T11:00:00.000Z";
const conHoras = (huecos: string[]): Horas => ({ ok: true, evento: EVENTO, dias: [{ dia: "2026-12-08", huecos }] });
const pasa = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe("la página de reservar", () => {
  it("la hora que otra persona reserva desaparece sola", async () => {
    const d = directo();
    let huecos = [H1, H2];
    render(<ReservaLlamada api={{ horas: async () => conHoras(huecos) } as unknown as AgendaApi} evento="diagnostico" pulso={d.fuente} />);
    await pasa(50);
    d.estado("SUBSCRIBED");
    expect(screen.getByRole("button", { name: "10:00" })).toBeTruthy();
    huecos = [H2];
    d.latir();
    await pasa(1_100);
    expect(screen.queryByRole("button", { name: "10:00" })).toBeNull();
    expect(screen.getByRole("button", { name: "12:00" })).toBeTruthy();
  });

  it("una respuesta vieja que llega tarde no vuelve a enseñar una hora ocupada", async () => {
    const d = directo();
    const enCamino: ((h: Horas) => void)[] = [];
    const horas = vi.fn(() => (horas.mock.calls.length === 1 ? Promise.resolve(conHoras([H1, H2])) : new Promise<Horas>((r) => enCamino.push(r))));
    render(<ReservaLlamada api={{ horas } as unknown as AgendaApi} evento="diagnostico" pulso={d.fuente} />);
    await pasa(50);
    d.latir();
    await pasa(4_500);
    expect(enCamino).toHaveLength(2);
    // Llega antes la segunda, sin las 10:00, y después la primera, que todavía las tenía.
    enCamino[1]!(conHoras([H2]));
    await pasa(10);
    enCamino[0]!(conHoras([H1, H2]));
    await pasa(10);
    expect(screen.queryByRole("button", { name: "10:00" })).toBeNull();
  });

  it("si la primera carga falla, lo vuelve a intentar sola", async () => {
    let falla = true;
    const horas = vi.fn(async (): Promise<Horas> => (falla ? { ok: false, motivo: "red" } : conHoras([H1])));
    render(<ReservaLlamada api={{ horas } as unknown as AgendaApi} evento="diagnostico" pulso={null} />);
    await pasa(50);
    expect(screen.queryByRole("button", { name: "10:00" })).toBeNull();
    await pasa(10_100);
    expect(horas.mock.calls.length).toBeGreaterThanOrEqual(2);
    falla = false;
    await pasa(10_100);
    expect(screen.getByRole("button", { name: "10:00" })).toBeTruthy();
  });

  it("un fallo al refrescar no quita las horas que ya se ven", async () => {
    const d = directo();
    let falla = false;
    render(<ReservaLlamada api={{ horas: async () => (falla ? { ok: false, motivo: "red" } : conHoras([H1])) } as unknown as AgendaApi} evento="diagnostico" pulso={d.fuente} />);
    await pasa(50);
    falla = true;
    d.latir();
    await pasa(5_000);
    expect(screen.getByRole("button", { name: "10:00" })).toBeTruthy();
  });
});

describe("la página de gestionar", () => {
  const G: Gestion = {
    ok: true,
    slug: "diagnostico",
    estado: "reservada",
    evento: EVENTO,
    inicio: H1,
    fin: H2,
    zona: "Europe/Madrid",
    nombre: "Ana",
    email: "ana@ejemplo.com",
    closer: null,
    enlace_videollamada: null,
    se_puede_cambiar: true,
    hay_otra: false,
  } as Gestion;

  it("si el equipo la cancela, la página abierta lo dice sola, y un fallo de red no borra lo que ya se ve", async () => {
    const d = directo();
    let ahora: Gestion | { ok: false; motivo: string } = G;
    const api = { gestion: async () => ahora, horas: async () => conHoras([H1]), ics: () => "#" } as unknown as AgendaApi;
    render(<GestionarReserva api={api} token="t" pulso={d.fuente} />);
    await pasa(50);
    fireEvent.click(screen.getByRole("button", { name: /Cancelar/ }));
    ahora = { ok: false, motivo: "red" };
    d.latir();
    await pasa(1_100);
    expect(document.body.textContent).toMatch(/martes 8 de diciembre/i);
    ahora = { ...G, estado: "cancelada", se_puede_cambiar: false } as Gestion;
    d.latir();
    await pasa(6_000);
    expect(document.body.textContent).toMatch(/cancelada/i);
    // Ya no se puede cancelar otra vez.
    expect(screen.queryByRole("button", { name: /Sí, cancelar|Cancelar la llamada/ })).toBeNull();
  });
});
