// El panel del equipo: reservas, eventos, personas, calendarios y ajustes. Va en una página con sesión de Supabase Auth:
//   <PanelAgenda api={api} pulso={pulso} urlReservar="https://tuweb.com/reservar" />
// Quien entra tiene que estar en agenda_equipo (docs/06-panel.md explica cómo dar el primer acceso).
import { useCallback, useEffect, useState } from "react";
import { lugarDeZona } from "../../../supabase/functions/_compartido/paises.ts";
import { fechaEn, horaEn } from "../../../supabase/functions/_compartido/tiempo.ts";
import type { Ajustes as TipoAjustes, Reserva } from "../../../supabase/functions/_compartido/tipos.ts";
import type { AgendaApi } from "../api.ts";
import { type FuentePulso, usarPulso } from "../pulso.ts";
import { Campo, type Contexto, copiar, type DatosPanel } from "./comun.tsx";
import { Equipo, MisHoras } from "./Equipo.tsx";
import { Eventos } from "./Eventos.tsx";

export type PropsPanel = {
  api: AgendaApi;
  pulso?: FuentePulso | undefined;
  /** La dirección pública de la página de reservar, sin el evento: https://tuweb.com/reservar. Sin ella, la de Ajustes. */
  urlReservar?: string | undefined;
};

type Pestana = "reservas" | "eventos" | "equipo" | "calendarios" | "ajustes" | "mis_horas";

export function PanelAgenda(p: PropsPanel) {
  const [datos, setDatos] = useState<DatosPanel | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pestana, setPestana] = useState<Pestana>("reservas");
  const [aviso, setAviso] = useState<{ texto: string; mal: boolean } | null>(null);

  const recargar = useCallback(async () => {
    const r = await p.api.panel<DatosPanel>("todo");
    if (!r.ok) return setError(r.error ?? "No se ha podido cargar el panel.");
    setError(null);
    setDatos(r as DatosPanel);
  }, [p.api]);
  useEffect(() => {
    void recargar();
  }, [recargar]);

  useEffect(() => {
    if (!aviso) return;
    const t = setTimeout(() => setAviso(null), 5000);
    return () => clearTimeout(t);
  }, [aviso]);

  // Si falla la primera carga no hay nada que enseñar: el error y el botón para volver a intentarlo.
  if (!datos && error)
    return (
      <div className="agp">
        <p className="agp-aviso agp-mal" role="alert">
          {error}
        </p>
        <button className="agp-boton agp-claro" onClick={() => void recargar()}>
          Volver a intentarlo
        </button>
      </div>
    );
  if (!datos)
    return (
      <div className="agp">
        <p className="agp-sub">Cargando el panel…</p>
      </div>
    );

  const ajustes = datos.ajustes;
  const urlReservar = (p.urlReservar ?? `${ajustes.web || (typeof window !== "undefined" ? window.location.origin : "")}${ajustes.ruta_reservar || "/reservar"}`).replace(/\/$/, "");
  const ctx: Contexto = { api: p.api, datos, recargar, avisar: (texto, mal = false) => setAviso({ texto, mal }), urlReservar };
  const admin = datos.rol.rol === "admin";
  const pestanas: [Pestana, string][] = admin
    ? [
        ["reservas", "Reservas"],
        ["eventos", "Eventos"],
        ["equipo", "Equipo"],
        ["calendarios", "Google Calendar"],
        ["ajustes", "Ajustes"],
      ]
    : [
        ["reservas", "Mis llamadas"],
        ["mis_horas", "Mi horario"],
      ];

  return (
    <div className="agp">
      <h1>Agenda</h1>
      <div className="agp-cifras">
        <span>
          <strong>{datos.cifras.proximas}</strong>llamadas por venir
        </span>
        {datos.cifras.sin_closer > 0 && (
          <span className="agp-alerta">
            <strong>{datos.cifras.sin_closer}</strong>sin persona asignada
          </span>
        )}
        {admin && datos.cifras.correos_error > 0 && (
          <span className="agp-alerta">
            <strong>{datos.cifras.correos_error}</strong>correos con error esta semana
          </span>
        )}
      </div>
      <div className="agp-pestanas" role="tablist">
        {pestanas.map(([k, t]) => (
          <button key={k} role="tab" aria-selected={pestana === k} onClick={() => setPestana(k)}>
            {t}
          </button>
        ))}
      </div>
      {error && (
        <div className="agp-aviso agp-mal agp-fila" role="alert">
          <span>{error}</span>
          <button className="agp-boton agp-claro" onClick={() => void recargar()}>
            Volver a intentarlo
          </button>
        </div>
      )}
      {aviso && (
        <p className={`agp-aviso ${aviso.mal ? "agp-mal" : ""}`} role="status">
          {aviso.texto}
        </p>
      )}
      {pestana === "reservas" && <Reservas ctx={ctx} pulso={p.pulso} />}
      {pestana === "eventos" && admin && <Eventos ctx={ctx} />}
      {pestana === "equipo" && admin && <Equipo ctx={ctx} />}
      {pestana === "calendarios" && admin && <Calendarios ctx={ctx} />}
      {pestana === "ajustes" && admin && <AjustesPanel ctx={ctx} />}
      {pestana === "mis_horas" && <MisHoras ctx={ctx} />}
    </div>
  );
}

// ───────────────────────── Reservas ─────────────────────────

type FilaReserva = Reserva & { evento_nombre: string; evento_slug: string; closer_nombre: string | null; enlace_gestion_token: string };
type Filtro = "proximas" | "sin_closer" | "pasadas" | "canceladas";

function Reservas({ ctx, pulso }: { ctx: Contexto; pulso?: FuentePulso }) {
  const [filtro, setFiltro] = useState<Filtro>(ctx.datos.cifras.sin_closer > 0 ? "sin_closer" : "proximas");
  const [evento, setEvento] = useState("");
  const [busca, setBusca] = useState("");
  // Las reservas hechas con un correo «+prueba» (ana+prueba@gmail.com) no salen ni suman salvo que se pidan.
  const [pruebas, setPruebas] = useState(false);
  const [filas, setFilas] = useState<FilaReserva[] | null>(null);
  const [abierta, setAbierta] = useState<string | null>(null);
  // El error de la última carga: se queda a la vista hasta que una carga sale bien (el aviso de arriba se va a los 5 s).
  const [fallo, setFallo] = useState<string | null>(null);
  const admin = ctx.datos.rol.rol === "admin";

  const cargar = useCallback(async () => {
    const r = await ctx.api.panel<{ reservas: FilaReserva[] }>("reservas", { filtro, evento_id: evento, busca, pruebas });
    if (r.ok) {
      setFallo(null);
      setFilas(r.reservas);
    } else setFallo(r.error ?? "No se han podido cargar las reservas.");
  }, [ctx.api, filtro, evento, busca, pruebas]);
  useEffect(() => {
    const t = setTimeout(() => void cargar(), busca ? 300 : 0);
    return () => clearTimeout(t);
  }, [cargar, busca]);
  // Una reserva nueva sale sola en la lista.
  usarPulso(pulso, () => void cargar());

  async function accion(nombre: string, datos: Record<string, unknown>, hecho: string) {
    const r = await ctx.api.panel<{ error?: string }>(nombre, datos);
    if (!r.ok) ctx.avisar(r.error ?? "No se ha podido hacer.", true);
    else ctx.avisar(hecho);
    await Promise.all([cargar(), ctx.recargar()]);
  }

  return (
    <div>
      <div className="agp-fila" style={{ marginBottom: 14 }}>
        <select value={filtro} onChange={(e) => setFiltro(e.target.value as Filtro)} style={{ maxWidth: 220 }} aria-label="Qué reservas">
          <option value="proximas">Por venir</option>
          <option value="sin_closer">Sin persona asignada</option>
          <option value="pasadas">Pasadas</option>
          <option value="canceladas">Canceladas</option>
        </select>
        {admin && (
          <select value={evento} onChange={(e) => setEvento(e.target.value)} style={{ maxWidth: 260 }} aria-label="Evento">
            <option value="">Todos los eventos</option>
            {ctx.datos.eventos.map((e) => (
              <option key={e.id} value={e.id}>
                {e.nombre}
              </option>
            ))}
          </select>
        )}
        <input placeholder="Buscar por nombre, correo o teléfono" value={busca} onChange={(e) => setBusca(e.target.value)} style={{ maxWidth: 300 }} aria-label="Buscar" />
        <label className="agp-marca">
          <input type="checkbox" checked={pruebas} onChange={(e) => setPruebas(e.target.checked)} />
          <span>Con las de prueba</span>
        </label>
      </div>
      {fallo && (
        <div className="agp-aviso agp-mal agp-fila" role="alert">
          <span>{fallo}</span>
          <button className="agp-boton agp-claro" onClick={() => void cargar()}>
            Volver a intentarlo
          </button>
        </div>
      )}
      <div className="agp-bloque agp-envoltura">
        {!filas ? (
          <p className="agp-sub">{fallo ? "No se han podido cargar las reservas." : "Cargando…"}</p>
        ) : filas.length === 0 ? (
          <p className="agp-sub">No hay reservas aquí.</p>
        ) : (
          <table className="agp-tabla">
            <thead>
              <tr>
                <th>Cuándo</th>
                <th>Persona</th>
                <th>Evento</th>
                <th>La atiende</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {filas.map((r) => {
                const evento = ctx.datos.eventos.find((e) => e.id === r.evento_id);
                const zona = evento?.zona ?? "Europe/Madrid";
                return (
                  <FilaDeReserva
                    key={r.id}
                    r={r}
                    zona={zona}
                    abierta={abierta === r.id}
                    abrir={() => setAbierta(abierta === r.id ? null : r.id)}
                    ctx={ctx}
                    accion={accion}
                    preguntas={evento?.preguntas ?? []}
                  />
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

function FilaDeReserva(p: {
  r: FilaReserva;
  zona: string;
  abierta: boolean;
  abrir: () => void;
  ctx: Contexto;
  accion: (n: string, d: Record<string, unknown>, hecho: string) => Promise<void>;
  preguntas: { id: string; texto: string }[];
}) {
  const { r, zona, ctx } = p;
  const admin = ctx.datos.rol.rol === "admin";
  const [persona, setPersona] = useState(r.closer_id ?? "");
  const [nueva, setNueva] = useState("");
  const pasada = Date.parse(r.inicio) < Date.now();
  const sinPersona = r.estado === "reservada" && r.asignacion === "sin_closer";
  const evento = ctx.datos.eventos.find((e) => e.id === r.evento_id);
  const posibles = ctx.datos.closers.filter((c) => c.activo && (evento?.closers.includes(c.id) ?? true));
  return (
    <>
      <tr>
        <td>
          <strong>{fechaEn(r.inicio, zona)}</strong>
          <br />
          {horaEn(r.inicio, zona)} a {horaEn(r.fin, zona)} <span className="agp-sub">({lugarDeZona(zona)})</span>
        </td>
        <td>
          {r.nombre}
          {r.es_prueba && <span className="agp-sub"> · de prueba</span>}
          <br />
          <span className="agp-sub">{r.email}</span>
          {r.telefono && (
            <>
              <br />
              <span className="agp-sub">{r.telefono}</span>
            </>
          )}
        </td>
        <td>{r.evento_nombre}</td>
        <td>
          {r.estado === "cancelada" ? (
            <span className="agp-estado">Cancelada</span>
          ) : sinPersona ? (
            <span className="agp-estado agp-mal" title={r.asignacion_error ?? ""}>
              Sin persona
            </span>
          ) : (
            (r.closer_nombre ?? "—")
          )}
          {r.resultado && (
            <>
              <br />
              <span className={`agp-estado ${r.resultado === "no_vino" ? "agp-mal" : "agp-bien"}`}>{r.resultado === "no_vino" ? "No vino" : "Vino"}</span>
            </>
          )}
        </td>
        <td>
          <button className="agp-enlace" onClick={p.abrir} aria-expanded={p.abierta}>
            {p.abierta ? "Cerrar" : "Ver"}
          </button>
        </td>
      </tr>
      {p.abierta && (
        <tr>
          <td colSpan={5} style={{ background: "var(--ag-suave)" }}>
            {sinPersona && r.asignacion_error && <p className="agp-aviso agp-mal">Google no pudo crear el evento: {r.asignacion_error}. Asígnala a una persona para crearlo otra vez.</p>}
            {Object.keys(r.respuestas ?? {}).length > 0 && (
              <div style={{ marginBottom: 12 }}>
                {p.preguntas
                  .filter((q) => r.respuestas[q.id] !== undefined)
                  .map((q) => (
                    <p key={q.id}>
                      <strong>{q.texto}</strong> {Array.isArray(r.respuestas[q.id]) ? (r.respuestas[q.id] as string[]).join(", ") : (r.respuestas[q.id] as string)}
                    </p>
                  ))}
              </div>
            )}
            {r.motivo_cancelacion && (
              <p>
                <strong>Motivo de la cancelación:</strong> {r.motivo_cancelacion}
              </p>
            )}
            {Object.keys(r.origen ?? {}).length > 0 && <p className="agp-sub">Origen: {Object.entries(r.origen).map(([k, v]) => `${k}=${v}`).join(" · ")}</p>}
            {r.meet_url && (
              <p>
                <a href={r.meet_url} target="_blank" rel="noopener noreferrer">
                  {r.meet_url}
                </a>
              </p>
            )}
            {r.estado === "reservada" && (
              <div className="agp-fila" style={{ gap: 14, marginTop: 8 }}>
                {pasada ? (
                  <>
                    <button className="agp-boton agp-claro" onClick={() => void p.accion("reserva_resultado", { id: r.id, resultado: "asistio" }, "Apuntado: vino.")}>
                      Vino
                    </button>
                    <button className="agp-boton agp-claro" onClick={() => void p.accion("reserva_resultado", { id: r.id, resultado: "no_vino" }, "Apuntado: no vino. Le llega un correo para reservar otra hora.")}>
                      No vino
                    </button>
                  </>
                ) : (
                  admin && (
                    <>
                      <span className="agp-fila">
                        <select value={persona} onChange={(e) => setPersona(e.target.value)} style={{ maxWidth: 200 }} aria-label="Persona del equipo">
                          <option value="">Elige a quién</option>
                          {posibles.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.nombre}
                            </option>
                          ))}
                        </select>
                        <button className="agp-boton agp-claro" disabled={!persona} onClick={() => void p.accion("reserva_asignar", { id: r.id, closer_id: persona }, "Asignada. Se ha creado el evento en su calendario.")}>
                          {sinPersona ? "Asignar" : "Pasar a esta persona"}
                        </button>
                      </span>
                      <span className="agp-fila">
                        <input type="datetime-local" value={nueva} onChange={(e) => setNueva(e.target.value)} style={{ maxWidth: 220 }} aria-label="Hora nueva (en la hora de tu ordenador)" />
                        <button className="agp-boton agp-claro" disabled={!nueva} onClick={() => void p.accion("reserva_cambiar_hora", { id: r.id, inicio: new Date(nueva).toISOString() }, "Hora cambiada. Le llega el correo del cambio.")}>
                          Cambiar de hora
                        </button>
                      </span>
                      <button
                        className="agp-boton agp-peligro"
                        onClick={() => {
                          const motivo = prompt("¿Por qué se cancela? Le llega a la persona en el correo (puedes dejarlo vacío).");
                          if (motivo !== null) void p.accion("reserva_cancelar", { id: r.id, motivo }, "Cancelada. Le llega el correo de la cancelación.");
                        }}
                      >
                        Cancelar
                      </button>
                    </>
                  )
                )}
                <button className="agp-enlace" onClick={() => void copiar(`${ctx.urlReservar}/gestionar/${r.enlace_gestion_token}`, ctx.avisar, "Enlace de cambiar o cancelar copiado")}>
                  Copiar su enlace de cambiar o cancelar
                </button>
              </div>
            )}
          </td>
        </tr>
      )}
    </>
  );
}

// ───────────────────────── Google Calendar ─────────────────────────

type Comprobacion = {
  conectado: boolean;
  forma: "oauth" | "lovable" | null;
  error: string | null;
  personas: { closer_id: string; nombre: string; calendario: string; ok: boolean; mira: string[]; error: string | null }[];
  calendarios: { id: string; nombre: string; acceso: string; principal: boolean; de: string | null }[];
};

function Calendarios({ ctx }: { ctx: Contexto }) {
  const [c, setC] = useState<Comprobacion | null>(null);
  const [cargando, setCargando] = useState(false);
  const comprobar = useCallback(async () => {
    setCargando(true);
    const r = await ctx.api.panel<Comprobacion>("calendarios");
    setCargando(false);
    if (r.ok) setC(r);
    else ctx.avisar(r.error ?? "No se ha podido comprobar.", true);
  }, [ctx]);
  useEffect(() => {
    void comprobar();
  }, [comprobar]);
  return (
    <div>
      <div className="agp-fila agp-entre">
        <h2>Google Calendar</h2>
        <button className="agp-boton agp-claro" onClick={() => void comprobar()} disabled={cargando}>
          {cargando ? "Comprobando…" : "Comprobar otra vez"}
        </button>
      </div>
      {!c ? (
        <p className="agp-sub">Comprobando…</p>
      ) : (
        <>
          <p className={`agp-aviso ${c.conectado ? "" : "agp-mal"}`}>
            {c.conectado ? `Conectado (${c.forma === "lovable" ? "conector de Lovable" : "OAuth propio"}).` : (c.error ?? "Sin conectar.")}
          </p>
          <div className="agp-bloque agp-envoltura">
            <h3 style={{ marginTop: 0 }}>Cada persona</h3>
            <table className="agp-tabla">
              <tbody>
                {c.personas.map((x) => (
                  <tr key={x.closer_id}>
                    <td>
                      <strong>{x.nombre}</strong>
                      <br />
                      <span className="agp-sub">{x.calendario || "Sin calendario"}</span>
                    </td>
                    <td>{x.ok ? <span className="agp-estado agp-bien">Lee y crea eventos</span> : <span className="agp-estado agp-mal">{x.error}</span>}</td>
                    <td className="agp-sub">{x.mira.length > 1 ? `La ocupan: ${x.mira.join(", ")}` : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="agp-ayuda" style={{ marginTop: 10 }}>
              Si una persona sale en rojo, tiene que compartir su calendario con la cuenta conectada con el permiso «Hacer cambios en eventos». Mientras tanto no recibe reservas.
            </p>
          </div>
          {c.calendarios.length > 0 && (
            <div className="agp-bloque agp-envoltura">
              <h3 style={{ marginTop: 0 }}>Calendarios que ve la cuenta conectada</h3>
              <table className="agp-tabla">
                <tbody>
                  {c.calendarios.map((x) => (
                    <tr key={x.id}>
                      <td>
                        {x.nombre || x.id} {x.principal && <span className="agp-estado">Principal</span>}
                        <br />
                        <span className="agp-sub">{x.id}</span>
                      </td>
                      <td>{x.acceso === "owner" ? "Dueña" : x.acceso === "writer" ? "Puede hacer cambios" : x.acceso === "reader" ? "Solo ver detalles" : "Solo ver si está ocupada"}</td>
                      <td>{x.de ? `De ${x.de}` : ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}

// ───────────────────────── Ajustes ─────────────────────────

function AjustesPanel({ ctx }: { ctx: Contexto }) {
  const [a, setA] = useState<TipoAjustes>(ctx.datos.ajustes);
  const [olvidar, setOlvidar] = useState("");
  async function guardar() {
    const r = await ctx.api.panel("ajustes_guardar", { ajustes: a });
    if (!r.ok) return ctx.avisar(r.error ?? "No se ha podido guardar.", true);
    ctx.avisar("Ajustes guardados.");
    await ctx.recargar();
  }
  async function borrarDatos() {
    if (!olvidar.includes("@") || !confirm(`¿Borrar el nombre, el teléfono y las respuestas de ${olvidar} en todas sus reservas? No se puede deshacer.`)) return;
    const r = await ctx.api.panel<{ reservas: number }>("olvidar", { email: olvidar });
    if (!r.ok) return ctx.avisar(r.error ?? "No se ha podido borrar.", true);
    ctx.avisar(`Datos borrados de ${r.reservas} reservas.`);
    setOlvidar("");
  }
  return (
    <div>
      <div className="agp-bloque">
        <div className="agp-campos">
          <Campo etiqueta="Nombre del negocio" ayuda="Para la firma y los correos ({{negocio}}).">
            <input value={a.negocio} onChange={(e) => setA({ ...a, negocio: e.target.value })} />
          </Campo>
          <Campo etiqueta="Tu web" ayuda="Donde está la página de reservar: de aquí salen los enlaces de los correos.">
            <input value={a.web} onChange={(e) => setA({ ...a, web: e.target.value })} placeholder="https://tuweb.com" />
          </Campo>
          <Campo etiqueta="Ruta de la página de reservar" ayuda={`${a.web || "https://tuweb.com"}${a.ruta_reservar}/<evento>`}>
            <input value={a.ruta_reservar} onChange={(e) => setA({ ...a, ruta_reservar: e.target.value })} placeholder="/reservar" />
          </Campo>
          <Campo etiqueta="Responder a" ayuda="Si alguien contesta a un correo, le llega aquí.">
            <input type="email" value={a.responder_a ?? ""} onChange={(e) => setA({ ...a, responder_a: e.target.value })} />
          </Campo>
          <Campo etiqueta="Firma de los correos" ayuda="Admite {{negocio}}. Varias líneas." ancho>
            <textarea rows={3} value={a.firma} onChange={(e) => setA({ ...a, firma: e.target.value })} />
          </Campo>
        </div>
        <button className="agp-boton" style={{ marginTop: 14 }} onClick={() => void guardar()}>
          Guardar
        </button>
      </div>
      <div className="agp-bloque">
        <h3 style={{ marginTop: 0 }}>Borrar los datos de una persona</h3>
        <p className="agp-ayuda">Si alguien pide que borres sus datos. Sus llamadas siguen sumando en las cifras, sin su nombre, su correo, su teléfono ni sus respuestas.</p>
        <div className="agp-fila">
          <input type="email" value={olvidar} onChange={(e) => setOlvidar(e.target.value)} placeholder="su correo" style={{ maxWidth: 280 }} aria-label="Correo de la persona" />
          <button className="agp-boton agp-peligro" disabled={!olvidar.includes("@")} onClick={() => void borrarDatos()}>
            Borrar sus datos
          </button>
        </div>
      </div>
    </div>
  );
}
