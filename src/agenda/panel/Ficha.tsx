// La ficha de una llamada en el panel: lo que contestó la persona, cómo hablar con ella y lo que se puede hacer con su llamada.
import { useState } from "react";
import { lugarDeZona } from "../../../supabase/functions/_compartido/paises.ts";
import { aUtc } from "../../../supabase/functions/_compartido/tiempo.ts";
import type { Reserva } from "../../../supabase/functions/_compartido/tipos.ts";
import { Campo, type Contexto, copiar } from "./comun.tsx";

export type FilaReserva = Reserva & { evento_nombre: string; evento_slug: string; closer_nombre: string | null; enlace_gestion_token: string };
export type Accion = (nombre: string, datos: Record<string, unknown>, hecho: string) => Promise<boolean>;

/** El enlace para escribirle por WhatsApp. A los móviles de Argentina les hace falta el 9 detrás del 54, y casi nadie lo escribe. */
export const enlaceWhatsapp = (telefono: string): string => `https://wa.me/${telefono.replace(/\D/g, "").replace(/^00/, "").replace(/^54(?=(?:11|[23]\d)\d{8}$)/, "549")}`;

/** De dónde llegó la persona, en palabras. Lo que no lo dice (la página de la agenda, los códigos de los anuncios) no se enseña. */
export function deDondeLlega(origen: Record<string, string> | null | undefined): string | null {
  const o = origen ?? {};
  const deOtraWeb = (() => {
    try {
      const h = new URL(o["referrer"] ?? "").hostname.replace(/^(www|l|lm|m)\./, "");
      return typeof window !== "undefined" && h === window.location.hostname ? null : h;
    } catch {
      return null;
    }
  })();
  const sitio = o["utm_source"] || o["ref"] || (o["fbclid"] ? "Instagram o Facebook" : o["gclid"] ? "un anuncio de Google" : deOtraWeb);
  const detalle = [
    o["utm_campaign"] && `campaña «${o["utm_campaign"]}»`,
    o["utm_content"] && `contenido «${o["utm_content"]}»`,
    o["utm_term"] && `término «${o["utm_term"]}»`,
  ].filter(Boolean);
  if (!sitio && detalle.length === 0) return null;
  return [sitio && `Llegó desde ${sitio}`, ...detalle].filter(Boolean).join(", ").replace(/^./, (c) => c.toUpperCase());
}

type Abierto = "persona" | "hora" | "cancelar" | null;

export function Ficha(p: { r: FilaReserva; zona: string; ctx: Contexto; accion: Accion; preguntas: { id: string; texto: string }[] }) {
  const { r, zona, ctx } = p;
  const admin = ctx.datos.rol.rol === "admin";
  const sinPersona = r.estado === "reservada" && r.asignacion === "sin_closer";
  const [abierto, setAbierto] = useState<Abierto>(sinPersona && admin ? "persona" : null);
  const [persona, setPersona] = useState("");
  const [nueva, setNueva] = useState("");
  const [motivo, setMotivo] = useState("");
  const [haciendo, setHaciendo] = useState(false);
  const pasada = Date.parse(r.inicio) < Date.now();
  const evento = ctx.datos.eventos.find((e) => e.id === r.evento_id);
  const posibles = ctx.datos.closers.filter((c) => c.activo && (evento?.closers.includes(c.id) ?? true) && (sinPersona || c.id !== r.closer_id));
  const origen = deDondeLlega(r.origen);
  const contestadas = p.preguntas.filter((q) => r.respuestas?.[q.id] !== undefined);
  const viva = r.estado === "reservada";

  async function hacer(nombre: string, datos: Record<string, unknown>, hecho: string) {
    if (haciendo) return;
    setHaciendo(true);
    const bien = await p.accion(nombre, { id: r.id, ...datos }, hecho);
    setHaciendo(false);
    if (bien) setAbierto(null);
  }
  function cambiarHora() {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(nueva);
    if (!m) return;
    const [, a, me, d, h, mi] = m.map(Number) as [number, number, number, number, number, number];
    void hacer("reserva_cambiar_hora", { inicio: aUtc(a, me, d, h, mi, zona).toISOString() }, "Hora cambiada. Le llega el correo del cambio.");
  }
  const boton = (cual: Exclude<Abierto, null>, texto: string) => (
    <button className={`agp-boton ${cual === "cancelar" ? "agp-peligro" : "agp-claro"}`} aria-expanded={abierto === cual} onClick={() => setAbierto(abierto === cual ? null : cual)}>
      {texto}
    </button>
  );

  return (
    <div className="agp-ficha-dentro">
      {sinPersona && (
        <p className="agp-aviso agp-mal">
          {r.closer_id && r.asignacion_error
            ? `Le falta su evento de Google Calendar: ${r.asignacion_error.replace(/\.$/, "")}. Se vuelve a intentar solo cada pocos minutos.${admin ? " Si prefieres dársela a otra persona, elígela aquí." : ""}`
            : `Nadie la atiende todavía.${admin ? " Elige a quién se la das y se apunta en su calendario." : ""}`}
        </p>
      )}
      {(viva || r.telefono || r.email) && (
        <div className="agp-fila">
          {viva && !pasada && r.meet_url && (
            <a className="agp-boton" href={r.meet_url} target="_blank" rel="noopener noreferrer">
              Entrar en la videollamada
            </a>
          )}
          {r.telefono && (
            <a className="agp-boton agp-claro" href={enlaceWhatsapp(r.telefono)} target="_blank" rel="noopener noreferrer">
              Escribir por WhatsApp
            </a>
          )}
          {r.email && (
            <a className="agp-boton agp-claro" href={`mailto:${r.email}`}>
              Escribir un correo
            </a>
          )}
        </div>
      )}
      {contestadas.length > 0 && (
        <dl className="agp-respuestas">
          {contestadas.map((q) => (
            <div key={q.id}>
              <dt>{q.texto}</dt>
              <dd>{Array.isArray(r.respuestas[q.id]) ? (r.respuestas[q.id] as string[]).join(", ") : (r.respuestas[q.id] as string)}</dd>
            </div>
          ))}
        </dl>
      )}
      {r.motivo_cancelacion && (
        <p>
          <strong>Motivo de la cancelación:</strong> {r.motivo_cancelacion}
        </p>
      )}
      {origen && <p className="agp-sub">{origen}.</p>}
      {viva && pasada && (
        <div className="agp-fila">
          <button className="agp-boton agp-claro" disabled={haciendo} aria-pressed={r.resultado === "asistio"} onClick={() => void hacer("reserva_resultado", { resultado: "asistio" }, "Apuntado: vino.")}>
            Vino
          </button>
          <button
            className="agp-boton agp-claro"
            disabled={haciendo}
            aria-pressed={r.resultado === "no_vino"}
            onClick={() => void hacer("reserva_resultado", { resultado: "no_vino" }, "Apuntado: no vino. Le llega un correo para reservar otra hora.")}
          >
            No vino
          </button>
        </div>
      )}
      {viva && !pasada && admin && (
        <>
          <div className="agp-fila agp-acciones">
            {boton("persona", sinPersona ? "Elegir quién la atiende" : "Pasar a otra persona")}
            {boton("hora", "Cambiar de hora")}
            {boton("cancelar", "Cancelar la llamada")}
            <button className="agp-enlace" onClick={() => void copiar(`${ctx.urlReservar}/gestionar/${r.enlace_gestion_token}`, ctx.avisar, "Enlace copiado: con él la persona cambia la hora o cancela")}>
              Copiar su enlace para cambiar o cancelar
            </button>
          </div>
          {abierto === "persona" &&
            (posibles.length === 0 ? (
              <p className="agp-ayuda">Nadie más atiende «{r.evento_nombre}». Se añade en la pestaña «Equipo».</p>
            ) : (
              <div className="agp-paso">
                <Campo etiqueta="Quién la atiende">
                  <select value={persona} onChange={(e) => setPersona(e.target.value)}>
                    <option value="">Elige a quién</option>
                    {posibles.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.nombre}
                      </option>
                    ))}
                  </select>
                </Campo>
                <button className="agp-boton" disabled={!persona || haciendo} onClick={() => void hacer("reserva_asignar", { closer_id: persona }, "Hecho. La llamada ya está en su calendario.")}>
                  {haciendo ? "Guardando…" : "Dar la llamada"}
                </button>
              </div>
            ))}
          {abierto === "hora" && (
            <div className="agp-paso">
              <Campo etiqueta={`Día y hora (${lugarDeZona(zona)})`}>
                <input type="datetime-local" value={nueva} onChange={(e) => setNueva(e.target.value)} />
              </Campo>
              <button className="agp-boton" disabled={!nueva || haciendo} onClick={cambiarHora}>
                {haciendo ? "Guardando…" : "Guardar la hora"}
              </button>
              <p className="agp-ayuda">Puedes poner cualquier hora, también una que no tengas abierta.</p>
            </div>
          )}
          {abierto === "cancelar" && (
            <div className="agp-paso">
              <Campo etiqueta="Por qué se cancela (opcional)">
                <input value={motivo} maxLength={500} onChange={(e) => setMotivo(e.target.value)} />
              </Campo>
              <button className="agp-boton agp-peligro" disabled={haciendo} onClick={() => void hacer("reserva_cancelar", { motivo }, "Cancelada. Le llega el correo de la cancelación.")}>
                {haciendo ? "Cancelando…" : "Sí, cancelarla"}
              </button>
              <p className="agp-ayuda">Quien reservó recibe un correo con el motivo que escribas.</p>
            </div>
          )}
        </>
      )}
    </div>
  );
}
