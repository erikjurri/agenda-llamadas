// @vitest-environment jsdom
// Pruebas de los componentes (reservar, gestionar y panel) con una api y un pulso de mentira. Nacieron de la revisión
// de una instalación real: cada caso fija un fallo que ya se corrigió.
import { act, cleanup, configure, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type AgendaApi, type Confirmacion, crearApi, type Gestion, type Horas } from "../src/agenda/api.ts";
import { GestionarReserva } from "../src/agenda/GestionarReserva.tsx";
import { PanelAgenda } from "../src/agenda/panel/PanelAgenda.tsx";
import { ReservaLlamada } from "../src/agenda/ReservaLlamada.tsx";
import type { EventoPublico } from "../supabase/functions/_compartido/tipos.ts";

// En un ordenador lento, un segundo de espera no basta.
configure({ asyncUtilTimeout: 10_000 });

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

  describe("el teléfono", () => {
    const conTelefono = { ...EVENTO, telefono: "obligatorio" } as unknown as EventoPublico;
    const abrir = async (datosIniciales?: Record<string, string>) => {
      const reservar = vi.fn(async (_: { prefijo?: string; numero?: string }) => CONFIRMACION);
      const horas = vi.fn(async (): Promise<Horas> => ({ ok: true, evento: conTelefono, dias: [{ dia: "2030-03-12", huecos: [H1] }] }));
      render(<ReservaLlamada api={{ horas, reservar, ics: () => "#" } as unknown as AgendaApi} evento="diagnostico" {...(datosIniciales ? { datosIniciales } : {})} />);
      fireEvent.click(await screen.findByRole("button", { name: "10:00" }));
      fireEvent.click(screen.getByRole("button", { name: "Siguiente" }));
      const escribe = (campo: string, value: string) => fireEvent.change(screen.getByLabelText(campo), { target: { value } });
      if (!datosIniciales) {
        escribe("Nombre y apellidos", "Ana Pérez");
        escribe("Correo electrónico", "ana@ejemplo.com");
      }
      const elegir = (pais: string) => escribe("Prefijo", (screen.getByRole("option", { name: new RegExp(`^${pais}`) }) as HTMLOptionElement).value);
      const elegido = () => (screen.getByLabelText("Prefijo") as HTMLSelectElement).selectedOptions[0]!.textContent;
      const confirmar = () => fireEvent.click(screen.getByRole("button", { name: "Confirmar la llamada" }));
      const mandado = async () => {
        expect(await screen.findByText("Llamada confirmada")).toBeTruthy();
        const { prefijo, numero } = reservar.mock.calls[0]![0];
        return [prefijo, numero];
      };
      return { reservar, escribe, elegir, elegido, confirmar, mandado };
    };

    it("al elegir Estados Unidos se queda en Estados Unidos, aunque su +1 sea también de otros países", async () => {
      const x = await abrir();
      for (const pais of ["Estados Unidos", "Puerto Rico", "República Dominicana", "México"]) {
        x.elegir(pais);
        expect(x.elegido()).toMatch(new RegExp(`^${pais}`));
      }
    });

    it("con «Otro país» se escribe entero, y se dice si falta el +", async () => {
      const x = await abrir();
      x.elegir("Otro país");
      expect((screen.getByLabelText("Número") as HTMLInputElement).placeholder).toBe("+46 70 123 45 67");
      x.escribe("Número", "70 123 45 67");
      x.confirmar();
      expect(await screen.findByText(/con el prefijo de tu país delante, empezando por \+/)).toBeTruthy();
      expect(x.reservar).not.toHaveBeenCalled();
      x.escribe("Número", "+46 70 123 45 67");
      x.confirmar();
      expect(await x.mandado()).toEqual(["+46", "701234567"]);
    });

    it("un número con el prefijo de otro país delante vale tal cual, sin tocar el selector", async () => {
      const x = await abrir();
      x.escribe("Número", "(+52) 55 1234 5678");
      x.confirmar();
      expect(await x.mandado()).toEqual(["+52", "5512345678"]);
    });

    it("si le faltan cifras se dice cuántas tiene que tener, y no se manda", async () => {
      const x = await abrir();
      x.elegir("España");
      x.escribe("Número", "600 11 22 3");
      x.confirmar();
      expect(await screen.findByText("Con el prefijo +34 el número tiene 9 cifras, y el tuyo tiene 8.")).toBeTruthy();
      expect(x.reservar).not.toHaveBeenCalled();
    });

    it("quien ya lo escribió en la web no lo vuelve a escribir, sea del país que sea", async () => {
      const x = await abrir({ nombre: "Ana Pérez", email: "ana@ejemplo.com", telefono: "+46701234567" });
      expect(screen.queryByLabelText("Número")).toBeNull();
      expect(screen.getByText("+46 701234567")).toBeTruthy();
      x.confirmar();
      expect(await x.mandado()).toEqual(["+46", "701234567"]);
    });

    it("si el que trae no sirve, se le pide", async () => {
      const x = await abrir({ nombre: "Ana Pérez", email: "ana@ejemplo.com", telefono: "+34600112" });
      expect((screen.getByLabelText("Número") as HTMLInputElement).value).toBe("600112");
      expect(x.elegido()).toMatch(/^España/);
      x.escribe("Número", "600112233");
      x.confirmar();
      expect(await x.mandado()).toEqual(["+34", "600112233"]);
    });
  });

  it("al corregir un campo se quita su aviso, y con el último, el de arriba", async () => {
    const horas = vi.fn(async (): Promise<Horas> => ({ ok: true, evento: { ...EVENTO, telefono: "obligatorio" } as unknown as EventoPublico, dias: [{ dia: "2030-03-12", huecos: [H1] }] }));
    render(<ReservaLlamada api={{ horas, reservar: vi.fn(), ics: () => "#" } as unknown as AgendaApi} evento="diagnostico" />);
    fireEvent.click(await screen.findByRole("button", { name: "10:00" }));
    fireEvent.click(screen.getByRole("button", { name: "Siguiente" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar la llamada" }));
    const quedan = () => document.querySelectorAll(".ag-form .ag-error").length;
    expect(quedan()).toBe(3);
    fireEvent.change(screen.getByLabelText("Nombre y apellidos"), { target: { value: "A" } });
    expect(quedan()).toBe(2);
    expect(screen.getByText("Revisa los campos marcados.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Correo electrónico"), { target: { value: "ana@" } });
    fireEvent.change(screen.getByLabelText("Prefijo"), { target: { value: "otro" } });
    expect(quedan()).toBe(0);
    expect(screen.queryByText("Revisa los campos marcados.")).toBeNull();
    // Al confirmar se comprueba todo otra vez.
    fireEvent.click(screen.getByRole("button", { name: "Confirmar la llamada" }));
    expect(quedan()).toBe(3);
  });

  it("si el servidor no contesta, lo intenta otra vez solo, con la misma clave de envío", async () => {
    const reservar = vi.fn().mockResolvedValueOnce({ ok: false, motivo: "tiempo" }).mockResolvedValueOnce(CONFIRMACION);
    const api = { ...apiConHoras(), reservar, ics: () => "#" } as unknown as AgendaApi;
    render(<ReservaLlamada api={api} evento="diagnostico" />);
    await rellenarYConfirmar();
    expect(await screen.findByText("Llamada confirmada", undefined, { timeout: 4000 })).toBeTruthy();
    expect(reservar).toHaveBeenCalledTimes(2);
    // La primera reserva pudo hacerse: con la misma clave el servidor devuelve esa y no duplica.
    expect(reservar.mock.calls[0]![0].clave_envio).toBe(reservar.mock.calls[1]![0].clave_envio);
  });

  it("sin respuesta ni al segundo intento, lo dice, y la hora que ocupa su propia reserva no sale como ocupada por otra persona", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const tiempo = { ok: false, motivo: "tiempo" };
    const reservar = vi.fn().mockResolvedValueOnce(tiempo).mockResolvedValueOnce(tiempo).mockResolvedValueOnce(CONFIRMACION);
    let guardada = false;
    const horas = vi.fn(async (): Promise<Horas> => ({ ok: true, evento: EVENTO, dias: [{ dia: "2030-03-12", huecos: guardada ? [H2] : [H1, H2] }] }));
    const api = { horas, reservar, ics: () => "#" } as unknown as AgendaApi;
    const p = pulsoDeMentira();
    render(<ReservaLlamada api={api} evento="diagnostico" pulso={p.pulso} />);
    await rellenarYConfirmar();
    expect(await screen.findByText(/tarda demasiado en contestar/, undefined, { timeout: 4000 })).toBeTruthy();
    // La reserva sí se guardó: su hora deja de salir libre y llega el aviso en directo.
    guardada = true;
    const pedidas = horas.mock.calls.length;
    act(() => p.latir());
    await waitFor(() => expect(horas.mock.calls.length).toBe(pedidas + 1), { timeout: 2000 });
    await act(async () => undefined);
    expect(screen.queryByText(/se acaba de ocupar/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Confirmar la llamada" }));
    expect(await screen.findByText("Llamada confirmada")).toBeTruthy();
    expect(new Set(reservar.mock.calls.map((c) => c[0].clave_envio)).size).toBe(1);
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

  it("el editor de un evento entra con los bloques plegados, lleva al campo que falta y guarda desde la barra de abajo", async () => {
    const evento = {
      id: "e1", slug: "llamada", nombre: "Llamada de valoración", anfitrion: "N", descripcion: "", foto_url: null, color: null, activo: true, minutos: 30, intervalo: null,
      antelacion_minutos: 120, dias_vista: 21, desde: null, hasta: null, margen_antes: 0, margen_despues: 10, tope_dia: null, reparto: "equilibrado", zona: "Europe/Madrid",
      ubicacion: "meet", ubicacion_detalle: null, telefono: "obligatorio", preguntas: [{ id: "p", texto: "¿Qué quieres?", tipo: "corta", opciones: [], otro: false, obligatoria: true }],
      confirmacion: "", redirigir_url: null, una_por_persona: true, invitar_google: true, titulo_google: "{{evento}}", correos: {}, closers: ["c1"], proximas: 0,
    };
    const ana = { id: "c1", nombre: "Ana Ruiz", email: "ana@ejemplo.com", calendario: "ana@ejemplo.com", zona: "Europe/Madrid", activo: true, avisar: true, eventos: ["e1"], proximas: 0, semana: [], fechas: [] };
    const llamadas: [string, Record<string, unknown> | undefined][] = [];
    const api = {
      panel: vi.fn(async (accion: string, d?: Record<string, unknown>) => {
        llamadas.push([accion, d]);
        if (accion === "todo") return { ...datos, eventos: [evento], closers: [ana] };
        return accion === "reservas" ? { ok: true, reservas: [] } : { ok: true };
      }),
    } as unknown as AgendaApi;
    render(<PanelAgenda api={api} />);
    await screen.findByText("No hay reservas aquí.");
    fireEvent.click(screen.getByRole("tab", { name: "Eventos" }));
    fireEvent.click(screen.getByRole("button", { name: "Editar" }));
    expect(screen.queryByLabelText(/Nombre del evento/)).toBeNull();
    const boton = screen.getByRole("button", { name: "Guardar" }) as HTMLButtonElement;
    expect(screen.getByText("Sin cambios por guardar")).toBeTruthy();
    expect(boton.disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: /Lo básico/ }));
    fireEvent.change(screen.getByLabelText(/Nombre del evento/), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: /Lo básico/ }));
    // Con cambios, volver avisa antes de salir.
    fireEvent.click(screen.getByRole("button", { name: "← Volver a los eventos" }));
    expect(screen.getByRole("button", { name: "Salir sin guardar" })).toBeTruthy();
    fireEvent.click(boton);
    expect(screen.getByText("Ponle nombre al evento.")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText(/Nombre del evento/));
    fireEvent.change(screen.getByLabelText(/Nombre del evento/), { target: { value: "Llamada nueva" } });
    fireEvent.click(boton);
    expect(await screen.findByText("Cambios guardados")).toBeTruthy();
    const enviado = llamadas.find(([a]) => a === "evento_guardar")?.[1] as { evento: { nombre: string }; closers: string[] };
    expect(enviado.evento.nombre).toBe("Llamada nueva");
    expect(enviado.closers).toEqual(["c1"]);
    expect(boton.disabled).toBe(true);
  });

  it("quien atiende, en el móvil o donde sea, ve sus llamadas y su horario, sin lo del resto del equipo", async () => {
    const api = {
      panel: vi.fn(async (accion: string) =>
        accion === "todo" ? { ...datos, rol: { rol: "closer", closer_id: "c1" } } : accion === "reservas" ? { ok: true, reservas: [] } : { ok: true },
      ),
    } as unknown as AgendaApi;
    render(<PanelAgenda api={api} />);
    await screen.findByText("No hay reservas aquí.");
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Mis llamadas", "Mi horario"]);
    expect(screen.queryByRole("option", { name: "Sin persona asignada" })).toBeNull();
    expect(screen.queryByRole("option", { name: "Todos los eventos" })).toBeNull();
  });
});
