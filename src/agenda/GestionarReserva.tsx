// La página a la que llevan los correos («Cambiar de hora o cancelar»): enseña la llamada y deja cambiarla o cancelarla.
//   <GestionarReserva api={api} token={token} pulso={{ supabase }} />
import { useCallback, useEffect, useState } from "react";
import { lugarDeZona } from "../../supabase/functions/_compartido/paises.ts";
import { fechaEn, horaLocal } from "../../supabase/functions/_compartido/tiempo.ts";
import { LIMITES } from "../../supabase/functions/_compartido/validar.ts";
import type { AgendaApi, Gestion } from "./api.ts";
import { type FuentePulso, usarPulso } from "./pulso.ts";
import { ReservaLlamada } from "./ReservaLlamada.tsx";
import { TEXTOS, type Textos } from "./textos.ts";

export type PropsGestionar = {
  api: AgendaApi;
  /** La clave de la reserva: la última parte del enlace del correo. */
  token: string;
  pulso?: FuentePulso | undefined;
  /** La ruta de reservar, para «Reservar otra hora»: /reservar → /reservar/<evento>. */
  rutaReservar?: string | undefined;
  rutaGestionar?: string | undefined;
  textos?: Partial<Textos> | undefined;
};

export function GestionarReserva(p: PropsGestionar) {
  const t = { ...TEXTOS, ...p.textos };
  const [g, setG] = useState<Gestion | null>(null);
  const [modo, setModo] = useState<"ver" | "cambiar" | "cancelar">("ver");
  const [motivo, setMotivo] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [aviso, setAviso] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    const n = await p.api.gestion(p.token);
    // Un fallo al refrescarla no quita la llamada que ya está en pantalla.
    setG((ya) => (!n.ok && n.motivo !== "no_existe" && ya?.ok ? ya : n));
  }, [p.api, p.token]);
  const reintentar = () => {
    setG(null);
    void cargar();
  };
  useEffect(() => {
    void cargar();
  }, [cargar]);
  // Si el equipo la cambia de hora o la cancela, la página abierta lo enseña sola.
  usarPulso(p.pulso, () => void cargar());

  if (!g) return <div className="agenda">{<p className="ag-estado">{t.cargando}</p>}</div>;
  if (!g.ok) {
    // «No existe» es que el enlace está mal. Una caída de la conexión, un tiempo agotado o un error del servidor no
    // dicen nada de la reserva: se avisa de eso y se deja reintentar.
    const reserva = g.motivo === "no_existe";
    if (reserva)
      return (
        <div className="agenda">
          <p className="ag-estado">{t.noEncontrada}</p>
        </div>
      );
    return (
      <div className="agenda">
        <p className="ag-estado" role="alert">
          {g.motivo === "demasiadas" ? t.demasiadas : t.errorGestion}
        </p>
        <button className="ag-boton ag-secundario" onClick={reintentar}>
          {t.reintentar}
        </button>
      </div>
    );
  }

  const estilo = g.evento.color ? ({ "--ag-acento": g.evento.color } as React.CSSProperties) : undefined;
  const zona = g.zona ?? g.evento.zona;

  if (modo === "cambiar")
    return (
      <ReservaLlamada
        api={p.api}
        evento={g.slug}
        pulso={p.pulso}
        rutaGestionar={p.rutaGestionar}
        volver={() => setModo("ver")}
        cambiar={{ token: p.token, actual: g.inicio, zona: g.zona }}
        textos={p.textos}
      />
    );

  async function cancelar() {
    setEnviando(true);
    const r = await p.api.cancelar(p.token, motivo.slice(0, LIMITES.motivo));
    setEnviando(false);
    if (r.ok) {
      setAviso(t.canceladaOk);
      setModo("ver");
      void cargar();
    } else
      setAviso(
        r.motivo === "no_se_puede_cambiar" ? t.noSePuedeCancelar : r.motivo === "demasiadas" ? t.demasiadas : r.motivo === "no_existe" ? t.noEncontrada : t.errorCancelar,
      );
  }

  return (
    <div className="agenda" style={estilo}>
      <div className="ag-tarjeta ag-confirmada">
        <div className="ag-confirmada-dentro">
          {g.evento.anfitrion && <p className="ag-anfitrion">{g.evento.anfitrion}</p>}
          <h1 className="ag-titulo">{t.tuLlamada}</h1>
          {aviso && (
            <p className="ag-aviso" role="status">
              {aviso}
            </p>
          )}
          <p className="ag-cuando">
            <strong>{fechaEn(g.inicio, zona)}</strong>, de {horaLocal(g.inicio, zona)} a {horaLocal(g.fin, zona)} (hora de {lugarDeZona(zona)})
          </p>
          <p>
            {g.evento.nombre}
            {g.closer ? ` · ${t.con(g.closer)}` : ""}
          </p>
          {g.estado === "cancelada" && <p className="ag-aviso">{g.hay_otra ? t.sustituida : t.cancelada}</p>}
          {g.estado === "pasada" && <p className="ag-ayuda">{t.pasada}</p>}
          {g.estado === "reservada" && g.enlace_videollamada && (
            <a className="ag-boton" href={g.enlace_videollamada} target="_blank" rel="noopener noreferrer">
              {t.entrar}
            </a>
          )}
          {g.se_puede_cambiar && modo === "ver" && (
            <div className="ag-calendarios">
              <button className="ag-boton ag-secundario" onClick={() => setModo("cambiar")}>
                {t.cambiarHora}
              </button>
              <button className="ag-boton ag-secundario ag-peligro" onClick={() => setModo("cancelar")}>
                {t.cancelarLlamada}
              </button>
            </div>
          )}
          {modo === "cancelar" && g.se_puede_cambiar && (
            <div className="ag-form">
              <div className="ag-campo">
                <label htmlFor="ag-motivo">{t.motivo}</label>
                <textarea id="ag-motivo" rows={3} maxLength={LIMITES.motivo} value={motivo} onChange={(e) => setMotivo(e.target.value)} />
              </div>
              <div className="ag-calendarios">
                <button className="ag-boton ag-peligro" onClick={() => void cancelar()} disabled={enviando}>
                  {enviando ? t.cancelando : t.confirmarCancelar}
                </button>
                <button className="ag-boton ag-secundario" onClick={() => setModo("ver")}>
                  {t.noCancelar}
                </button>
              </div>
            </div>
          )}
          {g.estado !== "reservada" && !g.hay_otra && (
            <p className="ag-gestionar">
              <a href={`${(p.rutaReservar ?? "/reservar").replace(/\/$/, "")}/${g.slug}`}>{t.reservarOtra}</a>
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
