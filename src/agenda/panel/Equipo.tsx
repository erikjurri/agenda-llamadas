// Las personas que atienden llamadas (closers, setters, terapeutas…), su horario y quién entra al panel.
import { useCallback, useEffect, useState } from "react";
import type { Franja } from "../../../supabase/functions/_compartido/disponibilidad.ts";
import type { Comprobacion } from "../../../supabase/functions/_compartido/reservar.ts";
import { minutosDe } from "../../../supabase/functions/_compartido/tiempo.ts";
import { Campo, type CloserPanel, type Contexto, Marca, SelectorZona, type Horario } from "./comun.tsx";
import { Huecos } from "./Huecos.tsx";

const DIAS = ["Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado", "Domingo"];

/** Las franjas se pisan o acaban antes de empezar: el texto del error, o null. */
export function revisarFranjas(franjas: Franja[]): string | null {
  const orden = [...franjas].map((f) => ({ d: minutosDe(f.desde), h: minutosDe(f.hasta) }));
  if (orden.some((f) => f.d === null || f.h === null)) return "Escribe las horas como 09:30.";
  if (orden.some((f) => f.h! <= f.d!)) return "Una franja acaba antes de empezar.";
  orden.sort((a, b) => a.d! - b.d!);
  for (let i = 1; i < orden.length; i++) if (orden[i]!.d! < orden[i - 1]!.h!) return "Dos franjas se pisan.";
  return null;
}

/** El editor del horario de la semana y de las fechas con otras horas. */
export function EditorHorario(p: { horario: Horario; cambiar: (h: Horario) => void }) {
  const { horario } = p;
  const franjasDe = (dia: number) => horario.semana.find((d) => d.dia === dia)?.franjas ?? [];
  const ponerDia = (dia: number, franjas: Franja[]) =>
    p.cambiar({ ...horario, semana: [...horario.semana.filter((d) => d.dia !== dia), ...(franjas.length ? [{ dia, franjas }] : [])].sort((a, b) => a.dia - b.dia) });
  const ponerFecha = (fecha: string, franjas: Franja[] | null) =>
    p.cambiar({ ...horario, fechas: [...horario.fechas.filter((f) => f.fecha !== fecha), ...(franjas ? [{ fecha, franjas }] : [])].sort((a, b) => a.fecha.localeCompare(b.fecha)) });
  const [nuevaFecha, setNuevaFecha] = useState("");

  return (
    <div>
      <h3>Horario de la semana</h3>
      <p className="agp-ayuda">En la zona horaria de esta persona. Varias franjas por día (por ejemplo, mañana y tarde). Un día sin franjas no recibe llamadas.</p>
      <div className="agp-semana">
        {DIAS.map((nombre, i) => {
          const dia = i + 1;
          const franjas = franjasDe(dia);
          const error = franjas.length ? revisarFranjas(franjas) : null;
          return (
            <div className="agp-dia" key={dia}>
              <Marca etiqueta={nombre} valor={franjas.length > 0} cambiar={(v) => ponerDia(dia, v ? [{ desde: "09:00", hasta: "14:00" }] : [])} />
              <EditorFranjas franjas={franjas} cambiar={(f) => ponerDia(dia, f)} error={error} vacio="No disponible" />
            </div>
          );
        })}
      </div>

      <h3>Fechas con otras horas</h3>
      <p className="agp-ayuda">Vacaciones, un festivo o un día con horario distinto. La fecha manda sobre el horario de la semana. Sin franjas es «ese día no».</p>
      {horario.fechas.map((f) => (
        <div className="agp-dia" key={f.fecha}>
          <div>
            <strong>{new Date(`${f.fecha}T12:00:00Z`).toLocaleDateString("es-ES", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" })}</strong>
            <br />
            <button type="button" className="agp-enlace" onClick={() => ponerFecha(f.fecha, null)}>
              Quitar esta fecha
            </button>
          </div>
          <EditorFranjas franjas={f.franjas} cambiar={(fr) => ponerFecha(f.fecha, fr)} error={f.franjas.length ? revisarFranjas(f.franjas) : null} vacio="Ese día no" />
        </div>
      ))}
      <div className="agp-fila" style={{ marginTop: 10 }}>
        <input type="date" value={nuevaFecha} onChange={(e) => setNuevaFecha(e.target.value)} style={{ maxWidth: 180 }} aria-label="Fecha" />
        <button
          type="button"
          className="agp-boton agp-claro"
          disabled={!nuevaFecha}
          onClick={() => {
            ponerFecha(nuevaFecha, []);
            setNuevaFecha("");
          }}
        >
          Añadir fecha (ese día no)
        </button>
      </div>
    </div>
  );
}

function EditorFranjas(p: { franjas: Franja[]; cambiar: (f: Franja[]) => void; error: string | null; vacio: string }) {
  return (
    <div className="agp-franjas">
      {p.franjas.length === 0 && <span className="agp-ayuda">{p.vacio}</span>}
      {p.franjas.map((f, i) => (
        <div className="agp-franja" key={i}>
          <input type="time" step={300} value={f.desde} aria-label="Desde" onChange={(e) => p.cambiar(p.franjas.map((x, j) => (j === i ? { ...x, desde: e.target.value } : x)))} />
          <span>a</span>
          <input type="time" step={300} value={f.hasta === "24:00" ? "23:59" : f.hasta} aria-label="Hasta" onChange={(e) => p.cambiar(p.franjas.map((x, j) => (j === i ? { ...x, hasta: e.target.value === "23:59" ? "24:00" : e.target.value } : x)))} />
          <button type="button" className="agp-enlace" onClick={() => p.cambiar(p.franjas.filter((_, j) => j !== i))}>
            Quitar
          </button>
        </div>
      ))}
      <div className="agp-fila">
        <button type="button" className="agp-enlace" onClick={() => p.cambiar([...p.franjas, siguienteFranja(p.franjas)])}>
          + Añadir franja
        </button>
        {p.error && <span className="agp-estado agp-mal">{p.error}</span>}
      </div>
    </div>
  );
}

function siguienteFranja(franjas: Franja[]): Franja {
  const ultima = franjas[franjas.length - 1];
  if (!ultima) return { desde: "09:00", hasta: "14:00" };
  const fin = minutosDe(ultima.hasta) ?? 840;
  const d = Math.min(fin + 120, 22 * 60);
  const h = Math.min(d + 240, 24 * 60);
  const hhmm = (m: number) => (m >= 1440 ? "24:00" : `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`);
  return { desde: hhmm(d), hasta: hhmm(h) };
}

const horarioDe = (c: CloserPanel | null): Horario => ({ semana: c?.semana ?? [], fechas: c?.fechas ?? [] });
const horarioValido = (h: Horario) => [...h.semana, ...h.fechas].every((d) => !d.franjas.length || revisarFranjas(d.franjas) === null);

export function Equipo({ ctx }: { ctx: Contexto }) {
  const [editando, setEditando] = useState<CloserPanel | "nuevo" | null>(null);
  if (editando) return <EditorCloser ctx={ctx} closer={editando === "nuevo" ? null : editando} cerrar={() => setEditando(null)} />;
  const { closers, eventos } = ctx.datos;
  return (
    <div>
      <div className="agp-fila agp-entre">
        <h2>Personas que atienden</h2>
        <button className="agp-boton" onClick={() => setEditando("nuevo")}>
          Añadir persona
        </button>
      </div>
      <p className="agp-ayuda">Cada persona tiene su horario, su Google Calendar y su máximo de llamadas al día. Las reservas se reparten entre las que están libres a esa hora.</p>
      <div className="agp-bloque agp-envoltura">
        {closers.length === 0 ? (
          <p>Todavía no hay nadie. Añade a la primera persona: puedes ser tú.</p>
        ) : (
          <table className="agp-tabla">
            <thead>
              <tr>
                <th>Persona</th>
                <th>Google Calendar</th>
                <th>Eventos</th>
                <th>Por venir</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {closers.map((c) => (
                <tr key={c.id}>
                  <td>
                    <strong>{c.nombre}</strong> {!c.activo && <span className="agp-estado">Apagada</span>}
                    <br />
                    <span className="agp-sub">{c.email ?? "Sin correo"}</span>
                  </td>
                  <td>{c.calendario ?? <span className="agp-estado">Sin calendario</span>}</td>
                  <td>{eventos.filter((e) => c.eventos.includes(e.id)).map((e) => e.nombre).join(", ") || "Ninguno"}</td>
                  <td>{c.proximas}</td>
                  <td>
                    <button className="agp-enlace" onClick={() => setEditando(c)}>
                      Editar
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <Accesos ctx={ctx} />
    </div>
  );
}

function EditorCloser({ ctx, closer, cerrar }: { ctx: Contexto; closer: CloserPanel | null; cerrar: () => void }) {
  const [c, setC] = useState({
    id: closer?.id ?? "",
    nombre: closer?.nombre ?? "",
    email: closer?.email ?? "",
    foto_url: closer?.foto_url ?? "",
    calendario: closer?.calendario ?? "",
    calendarios_extra: (closer?.calendarios_extra ?? []).join("\n"),
    mirar_todos: closer?.mirar_todos ?? false,
    zona: closer?.zona ?? ctx.datos.eventos[0]?.zona ?? "Europe/Madrid",
    activo: closer?.activo ?? true,
    tope_dia: closer?.tope_dia ? String(closer.tope_dia) : "",
    enlace_propio: closer?.enlace_propio ?? "",
    avisar: closer?.avisar ?? true,
  });
  const [horario, setHorario] = useState<Horario>(horarioDe(closer));
  const [eventos, setEventos] = useState<string[]>(closer?.eventos ?? ctx.datos.eventos.map((e) => e.id));
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Lo que había al abrir: para saber si queda algo por guardar y avisar antes de salir.
  const [inicial] = useState(() => JSON.stringify([c, horario, eventos]));
  const [saliendo, setSaliendo] = useState(false);
  const sinGuardar = JSON.stringify([c, horario, eventos]) !== inicial;

  async function guardar() {
    setSaliendo(false);
    if (!c.nombre.trim()) return setError("Escribe su nombre.");
    if (!horarioValido(horario)) return setError("Revisa el horario: hay franjas que se pisan o acaban antes de empezar.");
    setGuardando(true);
    const r = await ctx.api.panel<{ closer: { id: string } }>("closer_guardar", {
      closer: {
        ...(c.id ? { id: c.id } : {}),
        nombre: c.nombre,
        email: c.email,
        foto_url: c.foto_url,
        calendario: c.calendario,
        calendarios_extra: c.calendarios_extra.split(/[\s,]+/).filter(Boolean),
        mirar_todos: c.mirar_todos,
        zona: c.zona,
        activo: c.activo,
        tope_dia: c.tope_dia,
        enlace_propio: c.enlace_propio,
        avisar: c.avisar,
      },
      horario,
      eventos,
    });
    setGuardando(false);
    if (!r.ok) return setError(r.error ?? "No se ha podido guardar.");
    ctx.avisar(`${c.nombre} guardada.`);
    await ctx.recargar();
    cerrar();
  }

  async function borrar() {
    if (!closer || !confirm(`¿Quitar a ${closer.nombre} del equipo? Sus reservas pasadas se quedan sin persona.`)) return;
    const r = await ctx.api.panel("closer_borrar", { id: closer.id });
    if (!r.ok) return setError(r.error ?? "No se ha podido quitar.");
    ctx.avisar(`${closer.nombre} ya no está en el equipo.`);
    await ctx.recargar();
    cerrar();
  }

  return (
    <div>
      <button className="agp-enlace" onClick={() => (sinGuardar && !saliendo ? setSaliendo(true) : cerrar())}>
        ← Volver al equipo
      </button>
      {saliendo && sinGuardar && (
        <div className="agp-aviso agp-mal agp-fila agp-entre" role="alert" style={{ marginTop: 12 }}>
          <span>Has cambiado esta ficha y todavía no la has guardado.</span>
          <button className="agp-boton agp-claro" onClick={cerrar}>
            Salir sin guardar
          </button>
        </div>
      )}
      <h2 style={{ marginTop: 12 }}>{closer ? closer.nombre : "Nueva persona"}</h2>
      <div className="agp-bloque">
        <div className="agp-campos">
          <Campo etiqueta="Nombre">
            <input value={c.nombre} onChange={(e) => setC({ ...c, nombre: e.target.value })} maxLength={120} />
          </Campo>
          <Campo etiqueta="Correo" ayuda="Le llegan aquí los avisos de sus llamadas. Si es el mismo correo con el que entra al panel, ve sus llamadas y cambia su horario.">
            <input type="email" value={c.email} onChange={(e) => setC({ ...c, email: e.target.value })} />
          </Campo>
          <Campo etiqueta="Zona horaria" ayuda="Su horario se lee en esta zona.">
            <SelectorZona valor={c.zona} cambiar={(z) => setC({ ...c, zona: z })} />
          </Campo>
          <Campo etiqueta="Máximo de llamadas al día" ayuda="Sumando todos los eventos. Vacío: sin máximo.">
            <input type="number" min={1} max={100} value={c.tope_dia} onChange={(e) => setC({ ...c, tope_dia: e.target.value })} />
          </Campo>
          <Campo etiqueta="Foto (dirección de la imagen)" ayuda="Opcional. Sale en la confirmación.">
            <input value={c.foto_url} onChange={(e) => setC({ ...c, foto_url: e.target.value })} placeholder="https://…" />
          </Campo>
          <Campo etiqueta="Su enlace de videollamada fijo" ayuda="Opcional (Zoom, Teams…). Si tiene, sus llamadas van por aquí y no se crea Google Meet.">
            <input value={c.enlace_propio} onChange={(e) => setC({ ...c, enlace_propio: e.target.value })} placeholder="https://zoom.us/j/…" />
          </Campo>
        </div>
        <div className="agp-fila" style={{ marginTop: 14, gap: 24 }}>
          <Marca etiqueta="Recibe reservas" valor={c.activo} cambiar={(v) => setC({ ...c, activo: v })} />
          <Marca etiqueta="Recibe un correo con cada llamada" valor={c.avisar} cambiar={(v) => setC({ ...c, avisar: v })} />
        </div>
      </div>

      <div className="agp-bloque">
        <h3 style={{ marginTop: 0 }}>Google Calendar</h3>
        <div className="agp-campos">
          <Campo
            etiqueta="Su calendario"
            ayuda="El id de su Google Calendar: casi siempre, el correo de su cuenta de Google. Tiene que compartirlo con la cuenta conectada con el permiso «Hacer cambios en eventos» (docs/03-google-calendar.md). Vacío: la agenda solo mira su horario y no crea eventos."
          >
            <input value={c.calendario} onChange={(e) => setC({ ...c, calendario: e.target.value.trim() })} placeholder="nombre@gmail.com" />
          </Campo>
          <Campo etiqueta="Otros calendarios que la ocupan" ayuda="Uno por línea. Lo que tenga en ellos también la ocupa.">
            <textarea rows={3} value={c.calendarios_extra} onChange={(e) => setC({ ...c, calendarios_extra: e.target.value })} />
          </Campo>
        </div>
        <div style={{ marginTop: 12 }}>
          <Marca
            etiqueta="Mirar todos los calendarios de la cuenta conectada"
            valor={c.mirar_todos}
            cambiar={(v) => setC({ ...c, mirar_todos: v })}
            ayuda="Solo para la persona dueña de la cuenta de Google conectada: la ocupa cualquier calendario suyo (menos los de las demás personas del equipo)."
          />
        </div>
      </div>

      <div className="agp-bloque">
        <EditorHorario horario={horario} cambiar={setHorario} />
      </div>

      <div className="agp-bloque">
        <h3 style={{ marginTop: 0 }}>Qué eventos atiende</h3>
        {ctx.datos.eventos.length === 0 && <p className="agp-ayuda">Todavía no hay eventos.</p>}
        {ctx.datos.eventos.map((e) => (
          <Marca key={e.id} etiqueta={e.nombre} valor={eventos.includes(e.id)} cambiar={(v) => setEventos(v ? [...eventos, e.id] : eventos.filter((x) => x !== e.id))} />
        ))}
      </div>

      {closer && (
        <p>
          <button className="agp-boton agp-peligro" onClick={() => void borrar()}>
            Quitar del equipo
          </button>
        </p>
      )}
      <div className="agp-guardar">
        <span role="status" className={error ? "agp-estado agp-mal" : "agp-sub"}>
          {error ?? (sinGuardar ? "Tienes cambios por guardar" : closer ? "Sin cambios por guardar" : "Todavía no la has guardado")}
        </span>
        <button className="agp-boton" onClick={() => void guardar()} disabled={guardando || (!!closer && !sinGuardar)}>
          {guardando ? "Guardando…" : "Guardar"}
        </button>
      </div>
    </div>
  );
}

function Accesos({ ctx }: { ctx: Contexto }) {
  const [email, setEmail] = useState("");
  const [rol, setRol] = useState<"admin" | "closer">("closer");
  async function guardar(datos: Record<string, unknown>) {
    const r = await ctx.api.panel("equipo_guardar", datos);
    if (!r.ok) return ctx.avisar(r.error ?? "No se ha podido guardar.", true);
    setEmail("");
    await ctx.recargar();
  }
  return (
    <div className="agp-bloque">
      <h3 style={{ marginTop: 0 }}>Quién entra al panel</h3>
      <p className="agp-ayuda">
        «Admin» lo cambia todo. «Closer» solo ve sus llamadas, apunta si la persona vino y cambia su horario; su correo tiene que ser el mismo que el de su ficha en el equipo.
      </p>
      <table className="agp-tabla">
        <tbody>
          {ctx.datos.equipo.map((q) => (
            <tr key={q.email}>
              <td>{q.email}</td>
              <td>{q.rol === "admin" ? "Admin" : "Closer"}</td>
              <td>
                <button className="agp-enlace" onClick={() => void guardar({ email: q.email, quitar: true })}>
                  Quitar
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="agp-fila" style={{ marginTop: 12 }}>
        <input type="email" placeholder="correo@ejemplo.com" value={email} onChange={(e) => setEmail(e.target.value)} style={{ maxWidth: 280 }} aria-label="Correo" />
        <select value={rol} onChange={(e) => setRol(e.target.value as "admin" | "closer")} style={{ maxWidth: 140 }} aria-label="Papel">
          <option value="closer">Closer</option>
          <option value="admin">Admin</option>
        </select>
        <button className="agp-boton agp-claro" disabled={!email.includes("@")} onClick={() => void guardar({ email, rol })}>
          Dar acceso
        </button>
      </div>
    </div>
  );
}

/** Lo que ve una persona con papel «closer»: su horario y su zona. */
export function MisHoras({ ctx }: { ctx: Contexto }) {
  const yo = ctx.datos.closers.find((c) => c.id === ctx.datos.rol.closer_id) ?? null;
  const [horario, setHorario] = useState<Horario>(horarioDe(yo));
  const [zona, setZona] = useState(yo?.zona ?? "Europe/Madrid");
  const [guardando, setGuardando] = useState(false);
  const [guardado, setGuardado] = useState(() => JSON.stringify([horarioDe(yo), yo?.zona ?? "Europe/Madrid"]));
  const sinGuardar = JSON.stringify([horario, zona]) !== guardado;
  // Qué horas tiene abiertas en su calendario y qué eventos se las tapan.
  const [comprobacion, setComprobacion] = useState<Comprobacion | null>(null);
  const comprobar = useCallback(async () => {
    const r = await ctx.api.panel<Comprobacion>("calendarios");
    if (r.ok && Array.isArray(r.personas)) setComprobacion(r);
  }, [ctx.api]);
  useEffect(() => {
    if (yo) void comprobar();
  }, [comprobar, !!yo]);
  const mia = comprobacion?.personas.find((x) => x.closer_id === yo?.id);
  if (!yo) return <p className="agp-aviso agp-mal">Tu correo no coincide con el de ninguna persona del equipo. Pide a una persona admin que lo ponga en tu ficha.</p>;
  async function guardar() {
    if (!horarioValido(horario)) return ctx.avisar("Revisa el horario: hay franjas que se pisan o acaban antes de empezar.", true);
    setGuardando(true);
    const r = await ctx.api.panel("mis_horas", { horario, zona });
    setGuardando(false);
    if (!r.ok) return ctx.avisar(r.error ?? "No se ha podido guardar.", true);
    ctx.avisar("Horario guardado. Las horas nuevas salen ya en la página de reservar.");
    setGuardado(JSON.stringify([horario, zona]));
    await ctx.recargar();
    await comprobar();
  }
  return (
    <div>
      <div className="agp-bloque">
        <Campo etiqueta="Tu zona horaria">
          <SelectorZona valor={zona} cambiar={setZona} />
        </Campo>
      </div>
      <div className="agp-bloque">
        <EditorHorario horario={horario} cambiar={setHorario} />
      </div>
      {comprobacion && mia && (
        <div className="agp-bloque">
          <h3 style={{ marginTop: 0 }}>Tus horas en el calendario</h3>
          {!mia.ok && mia.error && <p className="agp-aviso agp-mal">{mia.error}</p>}
          <Huecos c={comprobacion} persona={mia} zona={yo.zona} />
        </div>
      )}
      <div className="agp-guardar">
        <span role="status" className="agp-sub">
          {sinGuardar ? "Tienes cambios por guardar" : "Sin cambios por guardar"}
        </span>
        <button className="agp-boton" onClick={() => void guardar()} disabled={guardando || !sinGuardar}>
          {guardando ? "Guardando…" : "Guardar mi horario"}
        </button>
      </div>
    </div>
  );
}
