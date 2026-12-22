// @vitest-environment jsdom
// La ficha de una llamada en el panel: de dónde llega la persona, cómo se le escribe, las horas en la zona del evento y
// lo que ve cada rol.
import { cleanup, configure, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgendaApi } from "../src/agenda/api.ts";
import { deDondeLlega, enlaceWhatsapp } from "../src/agenda/panel/Ficha.tsx";
import { zonas } from "../src/agenda/panel/comun.tsx";
import { PanelAgenda } from "../src/agenda/panel/PanelAgenda.tsx";

// En un ordenador lento, un segundo de espera no basta.
configure({ asyncUtilTimeout: 10_000 });

afterEach(cleanup);

const EVENTO = { id: "e1", slug: "llamada", nombre: "Llamada", zona: "America/Asuncion", closers: ["c1", "c2"], preguntas: [{ id: "ahora", texto: "Cómo estás ahora", tipo: "larga" }], proximas: 1, activo: true };
const reserva = (mas: Record<string, unknown> = {}) => ({
  id: "r1",
  evento_id: "e1",
  evento_nombre: "Llamada",
  evento_slug: "llamada",
  closer_id: "c1",
  closer_nombre: "Ana",
  asignacion: "asignada",
  asignacion_error: null,
  estado: "reservada",
  inicio: "2030-07-10T15:00:00.000Z",
  fin: "2030-07-10T15:30:00.000Z",
  nombre: "María Pérez",
  email: "maria@correo.com",
  telefono: "+595 981 123456",
  zona: "America/Asuncion",
  respuestas: { ahora: "Con ganas de empezar" },
  origen: {},
  resultado: null,
  meet_url: "https://meet.google.com/abc",
  cancelada_por: null,
  motivo_cancelacion: null,
  es_prueba: false,
  enlace_gestion_token: "tok",
  ...mas,
});

function panel(rol: "admin" | "closer", r: ReturnType<typeof reserva>) {
  const datos = {
    ok: true,
    rol: { rol, closer_id: rol === "closer" ? "c1" : null },
    eventos: [EVENTO],
    closers: [
      { id: "c1", nombre: "Ana", activo: true, eventos: ["e1"] },
      { id: "c2", nombre: "Lucía", activo: true, eventos: ["e1"] },
    ],
    equipo: [],
    ajustes: { negocio: "N", web: "https://x.com", ruta_reservar: "/reservar", responder_a: null, firma: "" },
    cifras: { proximas: 1, sin_closer: 0, correos_error: 0 },
  };
  const llamar = vi.fn(async (accion: string, _datos?: unknown) => (accion === "todo" ? datos : accion === "reservas" ? { ok: true, reservas: [r] } : { ok: true }));
  render(<PanelAgenda api={{ panel: llamar } as unknown as AgendaApi} />);
  return llamar;
}

describe("de dónde llega", () => {
  it("lo dice en palabras y calla lo que no dice nada", () => {
    expect(deDondeLlega({ utm_source: "instagram", utm_campaign: "diciembre" })).toBe("Llegó desde instagram, campaña «diciembre»");
    expect(deDondeLlega({ fbclid: "x" })).toBe("Llegó desde Instagram o Facebook");
    expect(deDondeLlega({ referrer: "https://www.ejemplo.es/mentoria" })).toBe("Llegó desde ejemplo.es");
    expect(deDondeLlega({ utm_content: "reel 3" })).toBe("Contenido «reel 3»");
    expect(deDondeLlega({ pagina: "https://x.com/reservar" })).toBeNull();
    expect(deDondeLlega(null)).toBeNull();
  });
});

describe("el WhatsApp", () => {
  it("lleva el número solo con cifras", () => {
    expect(enlaceWhatsapp("+595 981 123456")).toBe("https://wa.me/595981123456");
    expect(enlaceWhatsapp("0034 600 11 22 33")).toBe("https://wa.me/34600112233");
  });
});

describe("las zonas para elegir", () => {
  it("salen primero los países en español y después las ciudades, sin repetir ninguna", () => {
    const { paises, ciudades } = zonas();
    expect(paises.map((p) => p.nombre)).toEqual(expect.arrayContaining(["España", "México", "Paraguay", "Estados Unidos (Nueva York)"]));
    const todas = [...paises, ...ciudades].map((z) => z.zona);
    expect(new Set(todas).size).toBe(todas.length);
    expect(ciudades.find((z) => z.zona === "Atlantic/Canary")?.nombre).toBe("Canarias");
  });
});

describe("la ficha", () => {
  it("quien lleva la agenda cambia la hora en la zona del evento, sin ventanas aparte", async () => {
    const llamar = panel("admin", reserva());
    fireEvent.click(await screen.findByRole("button", { name: /^Ver la llamada/ }));
    expect(screen.getByText("Con ganas de empezar")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Escribir por WhatsApp" }).getAttribute("href")).toBe("https://wa.me/595981123456");
    fireEvent.click(screen.getByRole("button", { name: "Cambiar de hora" }));
    fireEvent.change(screen.getByLabelText("Día y hora (Paraguay)"), { target: { value: "2030-07-11T10:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar la hora" }));
    await waitFor(() => expect(llamar).toHaveBeenCalledWith("reserva_cambiar_hora", expect.anything()));
    const { inicio } = llamar.mock.calls.find((c) => c[0] === "reserva_cambiar_hora")![1] as { inicio: string };
    expect(new Intl.DateTimeFormat("es-ES", { timeZone: "America/Asuncion", hour: "2-digit", minute: "2-digit", day: "numeric" }).format(new Date(inicio))).toBe("11, 10:00");
  });

  it("solo ofrece pasar la llamada a otra persona que la atienda", async () => {
    panel("admin", reserva());
    fireEvent.click(await screen.findByRole("button", { name: /^Ver la llamada/ }));
    fireEvent.click(screen.getByRole("button", { name: "Pasar a otra persona" }));
    const opciones = [...(screen.getByLabelText("Quién la atiende") as HTMLSelectElement).options].map((o) => o.textContent);
    expect(opciones).toEqual(["Elige a quién", "Lucía"]);
  });

  it("una closer ve los datos y entra a la llamada, y no puede moverla", async () => {
    panel("closer", reserva());
    expect(await screen.findByRole("button", { name: /^Ver la llamada/ })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "Sin persona asignada" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Ver la llamada/ }));
    expect(screen.getByRole("link", { name: "Entrar en la videollamada" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cambiar de hora" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancelar la llamada" })).toBeNull();
  });

  it("la llamada que se quitó por un cambio de hora no sale como cancelada", async () => {
    panel("admin", reserva({ estado: "cancelada", cancelada_por: "cambio_de_hora" }));
    expect(await screen.findByText("Cambió de hora")).toBeTruthy();
    expect(screen.queryByText("Cancelada")).toBeNull();
  });
});
