// La web de ejemplo: las tres páginas de la agenda con un enrutado mínimo. En tu web, cada componente va en su ruta de
// tu enrutador (React Router, TanStack…): docs/07-incrustar.md.
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { GestionarReserva, PanelAgenda, ReservaLlamada } from "../agenda/index.ts";
import { api, esLocal, pulso, supabase } from "../agenda/conexion.ts";
import "../agenda/agenda.css";
import "./app.css";

function Pagina() {
  const ruta = window.location.pathname.replace(/\/+$/, "") || "/";
  const incrustada = new URLSearchParams(window.location.search).has("incrustada");
  const gestionar = /^\/reservar\/gestionar\/([A-Za-z0-9_-]+)$/.exec(ruta);
  if (gestionar) return <GestionarReserva api={api} token={gestionar[1]!} pulso={pulso} />;
  const reservar = /^\/reservar\/([a-z0-9-]+)$/.exec(ruta);
  if (reservar) return <ReservaLlamada api={api} evento={reservar[1]!} pulso={pulso} incrustada={incrustada} />;
  if (ruta === "/panel") return <Panel />;
  return <Inicio />;
}

function Inicio() {
  return (
    <main className="demo">
      <h1>Agenda de llamadas</h1>
      <p>La web de ejemplo del repositorio.</p>
      <ul>
        <li>
          <a href="/reservar/llamada">Página de reservar del evento de ejemplo</a>
        </li>
        <li>
          <a href="/panel">Panel del equipo</a>
        </li>
        {esLocal && (
          <li>
            <a href="/functions/v1/local/correos">Correos enviados en el servidor local</a>
          </li>
        )}
      </ul>
    </main>
  );
}

/** El panel con su entrada: Supabase Auth con un enlace al correo, o el correo a secas en el servidor local. */
function Panel() {
  const [correo, setCorreo] = useState<string | null>(() => (esLocal ? localStorage.getItem("agenda-local-email") : null));
  const [dentro, setDentro] = useState(esLocal ? !!correo : false);
  const [enviado, setEnviado] = useState(false);
  useEffect(() => {
    if (!supabase) return;
    void supabase.auth.getSession().then(({ data }) => setDentro(!!data.session));
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setDentro(!!s));
    return () => data.subscription.unsubscribe();
  }, []);
  if (dentro) return <PanelAgenda api={api} pulso={pulso} />;
  return (
    <main className="demo">
      <h1>Entrar al panel</h1>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (!correo) return;
          if (esLocal) {
            localStorage.setItem("agenda-local-email", correo.trim().toLowerCase());
            setDentro(true);
          } else {
            await supabase!.auth.signInWithOtp({ email: correo.trim(), options: { emailRedirectTo: `${window.location.origin}/panel` } });
            setEnviado(true);
          }
        }}
      >
        <label>
          Tu correo
          <input type="email" value={correo ?? ""} onChange={(e) => setCorreo(e.target.value)} required />
        </label>
        <button type="submit">{esLocal ? "Entrar" : "Mandarme el enlace para entrar"}</button>
        {esLocal && <p>En el servidor local entras con admin@ejemplo.com (admin) o persona1@ejemplo.com (closer).</p>}
        {enviado && <p>Mira tu correo: el enlace te trae de vuelta al panel.</p>}
      </form>
    </main>
  );
}

createRoot(document.getElementById("raiz")!).render(
  <StrictMode>
    <Pagina />
  </StrictMode>,
);
