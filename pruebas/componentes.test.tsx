// @vitest-environment jsdom
// Pruebas de los componentes (reservar, gestionar y panel) con una api y un pulso de mentira. Nacieron de la revisión
// de una instalación real: cada caso fija un fallo que ya se corrigió.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type AgendaApi, type Confirmacion, crearApi, type Gestion, type Horas } from "../src/agenda/api.ts";
import { GestionarReserva } from "../src/agenda/GestionarReserva.tsx";
import { PanelAgenda } from "../src/agenda/panel/PanelAgenda.tsx";
import { ReservaLlamada } from "../src/agenda/ReservaLlamada.tsx";
import type { EventoPublico } from "../supabase/functions/_compartido/tipos.ts";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const EVENTO: EventoPublico = {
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

const H1 = "2030-03-12T09:00:00.000Z";
const H2 = "2030-03-12T11:00:00.000Z";

function pulsoDeMentira() {
  const avisos: (() => void)[] = [];
  let canales = 0;
  let quitados = 0;
  const supabase = {
    channel: () => ({
      on: (_t: string, _f: unknown, cb: () => void) => {
        avisos.push(cb);
        return { subscribe: () => ({ id: ++canales }) };
      },
    }),
    removeChannel: () => {
      quitados += 1;
    },
  };
  return { pulso: { supabase }, latir: () => avisos.forEach((a) => a()), cuenta: () => ({ canales, quitados }) };
}

const CONFIRMACION: Confirmacion = {
  ok: true,
  reserva: { inicio: H1, fin: H2, zona: "Europe/Madrid", nombre: "Ana Pérez", email: "ana@ejemplo.com", telefono: null },
  closer: null,
  enlace_videollamada: null,
  token: "t",
  redirigir_url: null,
};

const GESTION: Gestion = {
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
};

const apiConHoras = (huecos = [H1]) => ({ horas: vi.fn(async (): Promise<Horas> => ({ ok: true, evento: EVENTO, dias: [{ dia: "2030-03-12", huecos }] })) });

async function rellenarYConfirmar() {
  fireEvent.click(await screen.findByRole("button", { name: "10:00" }));
  fireEvent.click(screen.getByRole("button", { name: "Siguiente" }));
  fireEvent.change(screen.getByLabelText("Nombre y apellidos"), { target: { value: "Ana Pérez" } });
  fireEvent.change(screen.getByLabelText("Correo electrónico"), { target: { value: "ana@ejemplo.com" } });
  fireEvent.click(screen.getByRole("button", { name: "Confirmar la llamada" }));
}

describe("ReservaLlamada", () => {
  it("el aviso en directo de la propia reserva, mientras se confirma, no echa a la persona a «elegir»", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0); // el pulso espera 300 ms
    let reservada = false;
    let terminar!: (c: Confirmacion) => void;
    const api = {
      horas: vi.fn(async (): Promise<Horas> => ({ ok: true, evento: EVENTO, dias: [{ dia: "2030-03-12", huecos: reservada ? [H2] : [H1, H2] }] })),
      reservar: vi.fn(
        () =>
          new Promise<Confirmacion>((r) => {
            terminar = r;
          }),
      ),
      ics: () => "#",
    } as unknown as AgendaApi;
    const p = pulsoDeMentira();
    render(<ReservaLlamada api={api} evento="diagnostico" pulso={p.pulso} />);
    await rellenarYConfirmar();
    await waitFor(() => expect(api.reservar).toHaveBeenCalled());
    // El servidor ya insertó la reserva (lanza el pulso) y sigue creando el evento de Google.
    reservada = true;
    const pedidas = (api.horas as ReturnType<typeof vi.fn>).mock.calls.length;
    act(() => p.latir());
    await waitFor(() => expect((api.horas as ReturnType<typeof vi.fn>).mock.calls.length).toBe(pedidas + 1), { timeout: 2000 });
    await act(async () => undefined);
    expect(screen.queryByText(/se acaba de ocupar/)).toBeNull();
    // Sigue en el formulario, con el botón esperando.
    expect((screen.getByRole("button", { name: "Confirmando…" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => terminar(CONFIRMACION));
    expect(await screen.findByText("Llamada confirmada")).toBeTruthy();
  });

  it("el aviso en directo de otra persona sí avisa de que la hora elegida se ocupó", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    let ocupada = false;
    const api = {
      horas: vi.fn(async (): Promise<Horas> => ({ ok: true, evento: EVENTO, dias: [{ dia: "2030-03-12", huecos: ocupada ? [H2] : [H1, H2] }] })),
    } as unknown as AgendaApi;
    const p = pulsoDeMentira();
    render(<ReservaLlamada api={api} evento="diagnostico" pulso={p.pulso} />);
    fireEvent.click(await screen.findByRole("button", { name: "10:00" }));
    fireEvent.click(screen.getByRole("button", { name: "Siguiente" }));
    ocupada = true;
    act(() => p.latir());
    expect(await screen.findByText(/La hora que habías elegido se acaba de ocupar/, undefined, { timeout: 2000 })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Elige un día" })).toBeTruthy();
  });

  it("si la api no contesta a tiempo, avisa con un mensaje claro y deja reintentar con la misma clave de envío", async () => {
    const reservar = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, motivo: "tiempo" })
      .mockResolvedValueOnce(CONFIRMACION);
    const api = { ...apiConHoras(), reservar, ics: () => "#" } as unknown as AgendaApi;
    render(<ReservaLlamada api={api} evento="diagnostico" />);
    await rellenarYConfirmar();
    expect(await screen.findByText(/tarda demasiado en contestar/)).toBeTruthy();
    const boton = screen.getByRole("button", { name: "Confirmar la llamada" }) as HTMLButtonElement;
    expect(boton.disabled).toBe(false);
    fireEvent.click(boton);
    expect(await screen.findByText("Llamada confirmada")).toBeTruthy();
    // La primera reserva pudo hacerse: con la misma clave el servidor devuelve esa y no duplica.
    expect(reservar.mock.calls[0]![0].clave_envio).toBe(reservar.mock.calls[1]![0].clave_envio);
  });

  it("un pulso escrito en línea ({ supabase } nuevo en cada render) no cambia de canal", async () => {
    const api = apiConHoras() as unknown as AgendaApi;
    const p = pulsoDeMentira();
    const { rerender } = render(<ReservaLlamada api={api} evento="diagnostico" pulso={{ supabase: p.pulso.supabase }} />);
    await screen.findByRole("button", { name: "10:00" });
    const antes = p.cuenta();
    for (let i = 0; i < 5; i++) rerender(<ReservaLlamada api={api} evento="diagnostico" pulso={{ supabase: p.pulso.supabase }} />);
    expect(p.cuenta().canales - antes.canales).toBe(0);
    expect(p.cuenta().quitados - antes.quitados).toBe(0);
  });

  it("el canal sí se rehace si cambia el cliente de Supabase", async () => {
    const api = apiConHoras() as unknown as AgendaApi;
    const a = pulsoDeMentira();
    const b = pulsoDeMentira();
    const { rerender } = render(<ReservaLlamada api={api} evento="diagnostico" pulso={a.pulso} />);
    await screen.findByRole("button", { name: "10:00" });
    rerender(<ReservaLlamada api={api} evento="diagnostico" pulso={b.pulso} />);
    expect(a.cuenta().quitados).toBe(1);
    expect(b.cuenta().canales).toBe(1);
  });

  it("el calendario no promete una cuadrícula: un grupo con el mes y botones que dicen su día de la semana", async () => {
    const { container } = render(<ReservaLlamada api={apiConHoras() as unknown as AgendaApi} evento="diagnostico" />);
    await screen.findByRole("button", { name: "10:00" });
    for (const rol of ["grid", "row", "gridcell", "columnheader"]) expect(container.querySelector(`[role=${rol}]`)).toBeNull();
    expect(screen.getByRole("group", { name: "marzo 2030" })).toBeTruthy();
    // El 12 de marzo de 2030 es martes.
    expect((screen.getByRole("button", { name: "martes 12 de marzo" }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole("button", { name: "miércoles 13 de marzo, sin horas" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("con «volver», el paso de elegir hora deja volver sin recargar", async () => {
    const volver = vi.fn();
    render(<ReservaLlamada api={apiConHoras() as unknown as AgendaApi} evento="diagnostico" volver={volver} cambiar={{ token: "t", actual: H2, zona: null }} />);
    fireEvent.click(await screen.findByRole("button", { name: /Volver a mi llamada/ }));
    expect(volver).toHaveBeenCalledOnce();
  });
});

describe("crearApi: tiempo máximo", () => {
  it("una función que no contesta se corta con el motivo «tiempo»", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((_u: string, init: RequestInit) => new Promise((_ok, no) => init.signal?.addEventListener("abort", () => no(new DOMException("corte", "AbortError"))))),
    );
    const api = crearApi({ funciones: "https://x.supabase.co/functions/v1", tiempoMaximo: 40 });
    const t0 = Date.now();
    const r = await api.reservar({ evento: "d", inicio: H1, nombre: "A", email: "a@b.com", zona: "Europe/Madrid", respuestas: {}, clave_envio: "k" });
    expect(r).toEqual({ ok: false, motivo: "tiempo" });
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it("sin conexión sigue siendo «red», y el panel lo dice en palabras", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("fallo"))));
    const api = crearApi({ funciones: "https://x.supabase.co/functions/v1" });
    expect(await api.horas("d")).toEqual({ ok: false, motivo: "red" });
    expect((await api.panel("todo")).error).toMatch(/No hay conexión/);
  });

  it("el panel explica el tiempo agotado", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((_u: string, init: RequestInit) => new Promise((_ok, no) => init.signal?.addEventListener("abort", () => no(new DOMException("corte", "AbortError"))))),
    );
    const api = crearApi({ funciones: "https://x.supabase.co/functions/v1", tiempoMaximo: 30 });
    expect((await api.panel("todo")).error).toMatch(/tarda demasiado/);
  });

  it("una respuesta a tiempo llega entera", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: true, dias: [] }), { status: 200 })));
    const api = crearApi({ funciones: "https://x.supabase.co/functions/v1", tiempoMaximo: 1000 });
    expect(await api.horas("d")).toEqual({ ok: true, dias: [] });
  });
});

describe("estilos", () => {
  const css = readFileSync("src/agenda/agenda.css", "utf8");
  it("se adaptan al ancho de su caja (@container), no al de la pantalla (@media)", () => {
    expect(css).not.toMatch(/@media\s*\(\s*max-width/);
    expect(css).toMatch(/@container agenda \(max-width: 760px\)/);
    expect(css).toMatch(/container:\s*agenda\s*\/\s*inline-size/);
    expect(css).toMatch(/@container agp \(max-width: 760px\)/);
  });
});

describe("GestionarReserva", () => {
  it("sin conexión no dice «No encontramos esta reserva»: avisa de la conexión y deja reintentar", async () => {
    const gestion = vi.fn().mockResolvedValueOnce({ ok: false, motivo: "red" }).mockResolvedValueOnce(GESTION);
    const api = { gestion } as unknown as AgendaApi;
    render(<GestionarReserva api={api} token="abc" />);
    expect(await screen.findByText(/No hemos podido cargar tu reserva/)).toBeTruthy();
    expect(screen.queryByText(/No encontramos esta reserva/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Volver a intentarlo" }));
    expect(await screen.findByText("Tu llamada")).toBeTruthy();
    expect(gestion).toHaveBeenCalledTimes(2);
  });

  it("un enlace que no existe sí dice «No encontramos esta reserva»", async () => {
    const api = { gestion: vi.fn(async (): Promise<Gestion> => ({ ok: false, motivo: "no_existe" })) } as unknown as AgendaApi;
    render(<GestionarReserva api={api} token="abc" />);
    expect(await screen.findByText("No encontramos esta reserva. Revisa el enlace del correo.")).toBeTruthy();
  });

  async function cancelarConMotivo(motivo: string | undefined) {
    const api = { gestion: vi.fn(async () => GESTION), cancelar: vi.fn(async () => ({ ok: false, ...(motivo ? { motivo } : {}) })) } as unknown as AgendaApi;
    render(<GestionarReserva api={api} token="abc" />);
    fireEvent.click(await screen.findByRole("button", { name: "Cancelar la llamada" }));
    fireEvent.click(screen.getByRole("button", { name: "Sí, cancelar la llamada" }));
    await screen.findByRole("status");
    return screen.getByRole("status").textContent ?? "";
  }

  it("si cancelar falla, no enseña el código interno del motivo", async () => {
    const texto = await cancelarConMotivo("no_se_puede_cambiar");
    expect(texto).not.toMatch(/no_se_puede_cambiar/);
    expect(texto).toMatch(/ya no se puede cancelar/);
  });

  it("si cancelar falla por la conexión, lo dice en palabras", async () => {
    const texto = await cancelarConMotivo("tiempo");
    expect(texto).toMatch(/No hemos podido cancelar/);
    expect(texto).not.toMatch(/tiempo$/);
  });

  it("en «Cambiar de hora» se puede volver a la ficha sin recargar", async () => {
    const api = { gestion: vi.fn(async () => GESTION), horas: apiConHoras([H1, H2]).horas } as unknown as AgendaApi;
    render(<GestionarReserva api={api} token="abc" />);
    fireEvent.click(await screen.findByRole("button", { name: "Cambiar de hora" }));
    await screen.findByRole("button", { name: "12:00" });
    fireEvent.click(screen.getByRole("button", { name: /Volver a mi llamada/ }));
    expect(await screen.findByText("Tu llamada")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancelar la llamada" })).toBeTruthy();
  });
});

describe("PanelAgenda", () => {
  const datos = {
    ok: true,
    rol: { rol: "admin", closer_id: null },
    eventos: [],
    closers: [],
    equipo: [],
    ajustes: { negocio: "N", web: "https://x.com", ruta_reservar: "/reservar", responder_a: null, firma: "" },
    cifras: { proximas: 0, sin_closer: 0, correos_error: 0 },
  };

  it("si falla la primera carga de las reservas, la tabla dice que no se pudo y deja volver a intentarlo", async () => {
    let fallar = true;
    const api = {
      panel: vi.fn(async (accion: string) => (accion === "todo" ? datos : fallar ? { ok: false, error: "Sin conexión" } : { ok: true, reservas: [] })),
    } as unknown as AgendaApi;
    render(<PanelAgenda api={api} />);
    expect(await screen.findByText("Sin conexión")).toBeTruthy();
    expect(screen.queryByText("Cargando…")).toBeNull();
    expect(screen.getByText("No se han podido cargar las reservas.")).toBeTruthy();
    fallar = false;
    fireEvent.click(screen.getByRole("button", { name: "Volver a intentarlo" }));
    expect(await screen.findByText("No hay reservas aquí.")).toBeTruthy();
    expect(screen.queryByText("Sin conexión")).toBeNull();
  });

  it("si falla la primera carga del panel, hay un botón para volver a intentarlo", async () => {
    let fallar = true;
    const api = { panel: vi.fn(async (accion: string) => (accion === "todo" ? (fallar ? { ok: false, error: "Sin conexión" } : datos) : { ok: true, reservas: [] })) } as unknown as AgendaApi;
    render(<PanelAgenda api={api} />);
    expect(await screen.findByText("Sin conexión")).toBeTruthy();
    fallar = false;
    fireEvent.click(screen.getByRole("button", { name: "Volver a intentarlo" }));
    expect(await screen.findByText("No hay reservas aquí.")).toBeTruthy();
  });

  it("si una recarga posterior falla, el panel sigue ahí con el error y un botón para volver a intentarlo", async () => {
    let fallar = false;
    const api = {
      panel: vi.fn(async (accion: string) => {
        if (accion === "todo") return fallar ? { ok: false, error: "Se cortó" } : datos;
        if (accion === "reservas") return { ok: true, reservas: [] };
        return { ok: true };
      }),
    } as unknown as AgendaApi;
    render(<PanelAgenda api={api} />);
    await screen.findByText("No hay reservas aquí.");
    fallar = true;
    fireEvent.click(screen.getByRole("tab", { name: "Ajustes" }));
    fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
    expect(await screen.findByText("Se cortó")).toBeTruthy();
    expect(screen.getAllByRole("tab").length).toBeGreaterThan(1);
    fallar = false;
    fireEvent.click(screen.getByRole("button", { name: "Volver a intentarlo" }));
    await waitFor(() => expect(screen.queryByText("Se cortó")).toBeNull());
  });

  it("escribir en el buscador no cambia de canal de Realtime", async () => {
    const api = { panel: vi.fn(async (accion: string) => (accion === "todo" ? datos : { ok: true, reservas: [] })) } as unknown as AgendaApi;
    const p = pulsoDeMentira();
    render(<PanelAgenda api={api} pulso={p.pulso} />);
    await screen.findByText("No hay reservas aquí.");
    const antes = p.cuenta();
    const buscar = screen.getByLabelText("Buscar");
    for (const v of ["a", "an", "ana", "ana@", "ana@e"]) fireEvent.change(buscar, { target: { value: v } });
    await act(async () => undefined);
    expect(p.cuenta().canales - antes.canales).toBe(0);
    expect(p.cuenta().quitados - antes.quitados).toBe(0);
  });
});
