// Una landing con la agenda dentro, debajo del vídeo. Los botones de la página bajan a la agenda y la persona reserva
// sin salir. Al confirmar, el píxel de Meta registra «Schedule».
import { ReservaLlamada } from "@/agenda";
import { api, pulso } from "@/agenda/conexion";
import "@/agenda/agenda.css";

declare global {
  interface Window {
    fbq?: (...args: unknown[]) => void;
  }
}

export default function Landing() {
  return (
    <main>
      <section>
        <h1>El titular de tu landing</h1>
        {/* Tu vídeo */}
        <a href="#agenda">Reservar mi llamada</a>
      </section>

      <section id="agenda" style={{ padding: "48px 16px" }}>
        <ReservaLlamada
          api={api}
          pulso={pulso}
          evento="diagnostico"
          alConfirmar={() => window.fbq?.("track", "Schedule")}
          avisoLegal={
            <>
              Al confirmar aceptas la <a href="/privacidad">política de privacidad</a>.
            </>
          }
        />
      </section>
    </main>
  );
}
