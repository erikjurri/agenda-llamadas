// @vitest-environment jsdom
// La página de reservar cuando quien contesta es la plataforma y no la agenda.
import { cleanup, configure, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { crearApi } from "../src/agenda/api.ts";
import { ReservaLlamada } from "../src/agenda/ReservaLlamada.tsx";

configure({ asyncUtilTimeout: 10_000 });
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const H1 = "2030-03-12T09:00:00.000Z";
const H2 = "2030-03-12T11:00:00.000Z";
const EVENTO = {
  slug: "diagnostico", nombre: "Sesión de diagnóstico", descripcion: "", anfitrion: "Equipo", foto_url: null, minutos: 45, zona: "Europe/Madrid",
  ubicacion: "meet", telefono: "no", preguntas: [], confirmacion: "", redirigir_url: null, color: null, ubicacion_texto: "Videollamada de Google Meet",
};
const json = (cuerpo: unknown, estado: number) => new Response(JSON.stringify(cuerpo), { status: estado, headers: { "Content-Type": "application/json" } });

async function rellenarYConfirmar() {
  fireEvent.click(await screen.findByRole("button", { name: "10:00" }));
  fireEvent.click(screen.getByRole("button", { name: "Siguiente" }));
  fireEvent.change(screen.getByLabelText("Nombre y apellidos"), { target: { value: "Ana Pérez" } });
  fireEvent.change(screen.getByLabelText("Correo electrónico"), { target: { value: "ana@ejemplo.com" } });
  fireEvent.click(screen.getByRole("button", { name: "Confirmar la llamada" }));
}

/** Lo que hace el servidor de verdad: con la misma clave devuelve la llamada que ya hizo; con otra, esa hora está ocupada. */
function servidor(primera: (guardar: () => void) => Response) {
  let guardada: string | null = null;
  const claves: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    if (url.includes("/horas")) return json({ ok: true, evento: EVENTO, dias: [{ dia: "2030-03-12", huecos: guardada ? [H2] : [H1, H2] }] }, 200);
    const b = JSON.parse(init.body as string) as { clave_envio: string };
    claves.push(b.clave_envio);
    if (claves.length === 1) return primera(() => (guardada = b.clave_envio));
    if (b.clave_envio === guardada) return json({ ok: true, reserva: { inicio: H1, fin: H2, zona: "Europe/Madrid", nombre: "Ana Pérez", email: "ana@ejemplo.com", telefono: null }, closer: null, enlace_videollamada: null, token: "t", redirigir_url: null }, 200);
    return json({ ok: false, motivo: "ocupada", errores: null }, 409);
  });
  return claves;
}

describe("la copia del servidor se corta con la llamada ya guardada", () => {
  for (const [nombre, estado, cuerpo] of [
    ["546, sin procesador", 546, { code: "WORKER_LIMIT", message: "Function failed due to not having enough compute resources (please check logs)" }],
    ["503, no arranca", 503, { code: "BOOT_ERROR", message: "Function failed to start (please check logs)" }],
  ] as const) {
    it(`${nombre}: al volver a pulsar se le enseña su llamada`, async () => {
      const claves = servidor((guardar) => (guardar(), json(cuerpo, estado)));
      render(<ReservaLlamada api={crearApi({ funciones: "https://x.supabase.co/functions/v1" })} evento="diagnostico" />);
      await rellenarYConfirmar();
      await waitFor(() => expect(screen.getByRole("alert").textContent).toBeTruthy());
      const primero = screen.getByRole("alert").textContent;
      if (claves.length < 2) fireEvent.click(screen.getByRole("button", { name: "Confirmar la llamada" }));
      await waitFor(() => expect(claves.length).toBe(2));
      await waitFor(() => expect(screen.queryByRole("button", { name: "Confirmando…" })).toBeNull());
      const segundo = screen.queryByRole("alert")?.textContent ?? screen.queryByText("Llamada confirmada")?.textContent;
      expect({ primero, segundo, misma_clave: claves[0] === claves[1] }).toEqual({ primero: expect.any(String), segundo: "Llamada confirmada", misma_clave: true });
    });
  }

  it("si la plataforma contesta algo que no es JSON, sí se le enseña", async () => {
    const claves = servidor((guardar) => (guardar(), new Response("<html>502</html>", { status: 502 })));
    render(<ReservaLlamada api={crearApi({ funciones: "https://x.supabase.co/functions/v1" })} evento="diagnostico" />);
    await rellenarYConfirmar();
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Confirmar la llamada" }));
    expect(await screen.findByText("Llamada confirmada")).toBeTruthy();
    expect(claves[0]).toBe(claves[1]);
  });
});
