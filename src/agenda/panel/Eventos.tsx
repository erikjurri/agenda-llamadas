// Los eventos: cada tipo de llamada con su enlace, sus reglas, sus preguntas, sus correos y quién lo atiende.
import { useEffect, useMemo, useRef, useState } from "react";
import { componer, DESCRIPCION_PLANTILLAS, type NombrePlantilla, NOMBRES_PLANTILLAS, PLANTILLAS, rellenar, VARIABLES } from "../../../supabase/functions/_compartido/correos.ts";
import type { PlantillaEditada, Pregunta, TipoPregunta, Ubicacion } from "../../../supabase/functions/_compartido/tipos.ts";
import { Campo, type Contexto, copiar, type EventoPanel, Marca, SelectorZona, slugDe, Plegable } from "./comun.tsx";
import { resumenBasico, resumenCorreos, resumenDespues, resumenFormulario, resumenHoras, resumenPersonas } from "./resumen.ts";

const NOMBRE_PLANTILLA: Record<NombrePlantilla, string> = {
  confirmacion: "Confirmación",
  cambio: "Cambio de hora",
  enlace: "Enlace de la videollamada, si Google tardó en darlo",
  recordatorio_24h: "Recordatorio del día antes",
  recordatorio_1h: "Recordatorio de una hora antes",
  cancelacion: "Cancelación",
  no_vino: "No vino",
  aviso_closer: "Aviso de llamada nueva (equipo)",
  cambio_closer: "Aviso de cambio de hora (equipo)",
  cancelacion_closer: "Aviso de cancelación (equipo)",
};

export function Eventos({ ctx }: { ctx: Contexto }) {
  const [editando, setEditando] = useState<EventoPanel | "nuevo" | null>(null);
  if (editando) return <EditorEvento ctx={ctx} evento={editando === "nuevo" ? null : editando} cerrar={() => setEditando(null)} />;

  async function duplicar(e: EventoPanel) {
    const r = await ctx.api.panel("evento_duplicar", { id: e.id });
    if (!r.ok) return ctx.avisar(r.error ?? "No se ha podido duplicar.", true);
    ctx.avisar(`Copia de «${e.nombre}» creada, apagada. Cambia su enlace y enciéndela.`);
    await ctx.recargar();
  }
  async function borrar(e: EventoPanel) {
    if (!confirm(`¿Borrar «${e.nombre}»? Si tiene reservas, se apaga y se guarda su historial.`)) return;
    const r = await ctx.api.panel<{ apagado: boolean }>("evento_borrar", { id: e.id });
    if (!r.ok) return ctx.avisar(r.error ?? "No se ha podido borrar.", true);
    ctx.avisar(r.apagado ? `«${e.nombre}» tiene reservas: queda apagado.` : `«${e.nombre}» borrado.`);
    await ctx.recargar();
  }

  return (
    <div>
      <div className="agp-fila agp-entre">
        <h2>Eventos</h2>
        <button className="agp-boton" onClick={() => setEditando("nuevo")}>
          Crear evento
        </button>
      </div>
      <p className="agp-ayuda">Cada evento es un tipo de llamada con su propio enlace: por ejemplo, «Llamada de diagnóstico» de 45 minutos y «Sesión de seguimiento» de 30.</p>
      {ctx.datos.eventos.length === 0 && (
        <div className="agp-bloque">
          <p>Todavía no hay eventos. Crea el primero: en dos minutos tienes la página de reservar.</p>
        </div>
      )}
      {ctx.datos.eventos.map((e) => {
        const url = `${ctx.urlReservar}/${e.slug}`;
        const personas = ctx.datos.closers.filter((c) => e.closers.includes(c.id) && c.activo);
        return (
          <div className="agp-bloque" key={e.id}>
            <div className="agp-fila agp-entre">
              <div>
                <strong style={{ fontSize: 16 }}>{e.nombre}</strong> {!e.activo && <span className="agp-estado">Apagado</span>}
                {e.activo && personas.length === 0 && <span className="agp-estado agp-mal">Nadie lo atiende</span>}
                <br />
                <span className="agp-sub">
                  {e.minutos} min · {personas.map((c) => c.nombre).join(", ") || "sin personas"} · {e.proximas} por venir
                </span>
                <br />
                <a href={url} target="_blank" rel="noopener noreferrer">
                  {url}
                </a>
              </div>
              <div className="agp-fila">
                <button className="agp-boton agp-claro" onClick={() => void copiar(url, ctx.avisar, "Enlace copiado")}>
                  Copiar enlace
                </button>
                <button className="agp-boton" onClick={() => setEditando(e)}>
                  Editar
                </button>
                <button className="agp-enlace" onClick={() => void duplicar(e)}>
                  Duplicar
                </button>
                <button className="agp-enlace" onClick={() => void borrar(e)}>
                  Borrar
                </button>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

type Seccion = "basico" | "horas" | "formulario" | "despues" | "personas" | "correos" | "incrustar";

/** Un ISO a lo que pide un input datetime-local, en la hora del navegador. */
const aLocal = (iso: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};

function EditorEvento({ ctx, evento, cerrar }: { ctx: Contexto; evento: EventoPanel | null; cerrar: () => void }) {
  const [abiertos, setAbiertos] = useState<Seccion[]>([]);
  const [e, setE] = useState(() => ({
    id: evento?.id ?? "",
    nombre: evento?.nombre ?? "",
    slug: evento?.slug ?? "",
    anfitrion: evento?.anfitrion ?? ctx.datos.ajustes.negocio,
    descripcion: evento?.descripcion ?? "",
    foto_url: evento?.foto_url ?? "",
    color: evento?.color ?? "",
    activo: evento?.activo ?? true,
    minutos: evento?.minutos ?? 30,
    intervalo: evento?.intervalo ? String(evento.intervalo) : "",
    antelacion_horas: String((evento?.antelacion_minutos ?? 240) / 60),
    dias_vista: evento?.dias_vista ?? 14,
    dias_vista_max: evento?.dias_vista_max ? String(evento.dias_vista_max) : "",
    desde: aLocal(evento?.desde ?? null),
    hasta: aLocal(evento?.hasta ?? null),
    margen_antes: evento?.margen_antes ?? 0,
    margen_despues: evento?.margen_despues ?? 10,
    tope_dia: evento?.tope_dia ? String(evento.tope_dia) : "",
    reparto: evento?.reparto ?? "equilibrado",
    zona: evento?.zona ?? "Europe/Madrid",
    ubicacion: (evento?.ubicacion ?? "meet") as Ubicacion,
    ubicacion_detalle: evento?.ubicacion_detalle ?? "",
    telefono: evento?.telefono ?? "obligatorio",
    preguntas: evento?.preguntas ?? [],
    confirmacion: evento?.confirmacion ?? "",
    redirigir_url: evento?.redirigir_url ?? "",
    una_por_persona: evento?.una_por_persona ?? true,
    invitar_google: evento?.invitar_google ?? true,
    titulo_google: evento?.titulo_google ?? "{{evento}} · {{nombre}}",
    correos: (evento?.correos ?? {}) as Record<string, PlantillaEditada>,
  }));
  const [closers, setClosers] = useState<string[]>(evento?.closers ?? ctx.datos.closers.filter((c) => c.activo).map((c) => c.id));
  const [slugTocado, setSlugTocado] = useState(!!evento);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Lo último guardado, para saber si queda algo por guardar.
  const [guardado, setGuardado] = useState(() => JSON.stringify([e, closers]));
  const [saliendo, setSaliendo] = useState(false);
  const [yaGuardado, setYaGuardado] = useState(false);
  const sinGuardar = JSON.stringify([e, closers]) !== guardado;
  const poner = (cambios: Partial<typeof e>) => {
    setError(null);
    setE({ ...e, ...cambios });
  };
  const bloque = (cual: Seccion) => ({ abierto: abiertos.includes(cual), alternar: () => setAbiertos((l) => (l.includes(cual) ? l.filter((x) => x !== cual) : [...l, cual])) });
  const editor = useRef<HTMLDivElement>(null);
  const [irA, setIrA] = useState<{ campo: string } | null>(null);
  /** Dice qué falta, abre el bloque donde se arregla y lleva el cursor al campo. */
  const falta = (cual: Seccion, campo: string, texto: string) => {
    setError(texto);
    setAbiertos((l) => (l.includes(cual) ? l : [...l, cual]));
    setIrA({ campo });
  };
  useEffect(() => {
    if (!irA) return;
    const campo = editor.current?.querySelector<HTMLElement>(`[data-campo="${irA.campo}"]`);
    campo?.focus({ preventScroll: true });
    campo?.scrollIntoView?.({ block: "center" });
  }, [irA]);

  async function guardar() {
    setSaliendo(false);
    if (!e.nombre.trim()) return falta("basico", "nombre", "Ponle nombre al evento.");
    if (!/^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$/.test(e.slug)) return falta("basico", "enlace", "El enlace solo puede llevar letras sin tilde, números y guiones.");
    const sinTexto = e.preguntas.findIndex((p) => !p.texto.trim());
    if (sinTexto >= 0) return falta("formulario", `pregunta-${sinTexto}`, `La pregunta ${sinTexto + 1} no tiene texto.`);
    const sinOpciones = e.preguntas.findIndex((p) => (p.tipo === "una" || p.tipo === "varias") && p.opciones.filter((o) => o.trim()).length < 2);
    if (sinOpciones >= 0) return falta("formulario", `opciones-${sinOpciones}`, "Las preguntas de elegir necesitan al menos dos opciones.");
    setGuardando(true);
    const r = await ctx.api.panel<{ evento: { id: string } }>("evento_guardar", {
      evento: {
        ...(e.id ? { id: e.id } : {}),
        nombre: e.nombre,
        slug: e.slug,
        anfitrion: e.anfitrion,
        descripcion: e.descripcion,
        foto_url: e.foto_url,
        color: e.color,
        activo: e.activo,
        minutos: e.minutos,
        intervalo: e.intervalo,
        antelacion_minutos: Math.round(Number(e.antelacion_horas || 0) * 60),
        dias_vista: e.dias_vista,
        dias_vista_max: e.dias_vista_max,
        desde: e.desde ? new Date(e.desde).toISOString() : "",
        hasta: e.hasta ? new Date(e.hasta).toISOString() : "",
        margen_antes: e.margen_antes,
        margen_despues: e.margen_despues,
        tope_dia: e.tope_dia,
        reparto: e.reparto,
        zona: e.zona,
        ubicacion: e.ubicacion,
        ubicacion_detalle: e.ubicacion_detalle,
        telefono: e.telefono,
        preguntas: e.preguntas.map((p) => ({ ...p, opciones: p.opciones.map((o) => o.trim()).filter(Boolean) })),
        confirmacion: e.confirmacion,
        redirigir_url: e.redirigir_url,
        una_por_persona: e.una_por_persona,
        invitar_google: e.invitar_google,
        titulo_google: e.titulo_google,
        correos: e.correos,
      },
      closers,
    });
    setGuardando(false);
    if (!r.ok) return setError(r.error ?? "No se ha podido guardar.");
    setError(null);
    const id = e.id || r.evento?.id || "";
    if (!e.id) setE({ ...e, id });
    setGuardado(JSON.stringify([{ ...e, id }, closers]));
    setYaGuardado(true);
    ctx.avisar(`«${e.nombre}» guardado.`);
    await ctx.recargar();
  }

  return (
    <div ref={editor}>
      <button className="agp-enlace" onClick={() => (sinGuardar && !saliendo ? setSaliendo(true) : cerrar())}>
        ← Volver a los eventos
      </button>
      {saliendo && sinGuardar && (
        <div className="agp-aviso agp-mal agp-fila agp-entre" role="alert" style={{ marginTop: 12 }}>
          <span>Has cambiado este evento y todavía no lo has guardado.</span>
          <button className="agp-boton agp-claro" onClick={cerrar}>
            Salir sin guardar
          </button>
        </div>
      )}
      <h2 style={{ margin: "12px 0 16px" }}>{evento ? evento.nombre : "Nuevo evento"}</h2>

      <Plegable titulo="Lo básico" resumen={resumenBasico(e)} {...bloque("basico")}>
          <div className="agp-campos">
            <Campo etiqueta="Nombre del evento" ayuda="Sale arriba de la página y en los correos.">
              <input
                data-campo="nombre"
                value={e.nombre}
                maxLength={120}
                onChange={(x) => poner({ nombre: x.target.value, ...(slugTocado ? {} : { slug: slugDe(x.target.value) }) })}
                placeholder="Llamada de diagnóstico"
              />
            </Campo>
            <Campo etiqueta="Enlace" ayuda={`${ctx.urlReservar}/${e.slug || "…"}`}>
              <input
                data-campo="enlace"
                value={e.slug}
                maxLength={60}
                onChange={(x) => {
                  setSlugTocado(true);
                  poner({ slug: x.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "") });
                }}
              />
            </Campo>
            <Campo etiqueta="Quién ofrece la llamada" ayuda="Encima del nombre: tu marca o «Equipo de…».">
              <input value={e.anfitrion} maxLength={120} onChange={(x) => poner({ anfitrion: x.target.value })} />
            </Campo>
            <Campo etiqueta="Foto o logo (dirección de la imagen)" ayuda="Opcional. Redonda, a la izquierda.">
              <input value={e.foto_url} onChange={(x) => poner({ foto_url: x.target.value })} placeholder="https://…" />
            </Campo>
            <Campo etiqueta="Descripción" ayuda="Para qué es la llamada y qué se lleva la persona. Una línea en blanco separa párrafos." ancho>
              <textarea rows={5} maxLength={3000} value={e.descripcion} onChange={(x) => poner({ descripcion: x.target.value })} />
            </Campo>
            <Campo etiqueta="Color" ayuda="El de los días, las horas y los botones. Vacío: el de la plantilla.">
              <div className="agp-fila">
                <input type="color" value={e.color || "#1f5a96"} onChange={(x) => poner({ color: x.target.value })} aria-label="Color" />
                {e.color && (
                  <button className="agp-enlace" onClick={() => poner({ color: "" })}>
                    Quitar
                  </button>
                )}
              </div>
            </Campo>
          </div>
          <div style={{ marginTop: 14 }}>
            <Marca etiqueta="Acepta reservas" valor={e.activo} cambiar={(v) => poner({ activo: v })} ayuda="Apagado, la página dice que no acepta reservas ahora mismo." />
          </div>
      </Plegable>

      <Plegable titulo="Horas y reglas" resumen={resumenHoras(e)} {...bloque("horas")}>
          <div className="agp-campos">
            <Campo etiqueta="Duración (minutos)">
              <input type="number" min={5} max={480} step={5} value={e.minutos} onChange={(x) => poner({ minutos: Number(x.target.value) })} />
            </Campo>
            <Campo etiqueta="Empieza una cada (minutos)" ayuda="Vacío: cada duración. Con 45 de duración y 30 aquí, se ofrecen 10:00, 10:30, 11:00…">
              <input type="number" min={5} max={240} step={5} value={e.intervalo} onChange={(x) => poner({ intervalo: x.target.value })} />
            </Campo>
            <Campo etiqueta="Antelación mínima (horas)" ayuda="Nadie puede reservar para dentro de menos tiempo.">
              <input type="number" min={0} step={0.5} value={e.antelacion_horas} onChange={(x) => poner({ antelacion_horas: x.target.value })} />
            </Campo>
            <Campo etiqueta="Días hacia delante" ayuda="Cuántos días se pueden reservar desde hoy.">
              <input type="number" min={1} max={365} value={e.dias_vista} onChange={(x) => poner({ dias_vista: Number(x.target.value) })} />
            </Campo>
            <Campo etiqueta="Si se llenan, hasta (días)" ayuda="Cuando en esos días ya caben menos de 6 llamadas más, se abre el siguiente, y así hasta este número. Vacío: no se abre ninguno más.">
              <input type="number" min={e.dias_vista + 1} max={365} value={e.dias_vista_max} onChange={(x) => poner({ dias_vista_max: x.target.value })} />
            </Campo>
            <Campo etiqueta="Margen antes (minutos)" ayuda="Tiempo libre que necesita la persona antes de cada llamada.">
              <input type="number" min={0} max={240} step={5} value={e.margen_antes} onChange={(x) => poner({ margen_antes: Number(x.target.value) })} />
            </Campo>
            <Campo etiqueta="Margen después (minutos)" ayuda="Para apuntar lo hablado antes de la siguiente.">
              <input type="number" min={0} max={240} step={5} value={e.margen_despues} onChange={(x) => poner({ margen_despues: Number(x.target.value) })} />
            </Campo>
            <Campo etiqueta="Máximo de llamadas al día" ayuda="De este evento, sumando a todo el equipo. Vacío: sin máximo.">
              <input type="number" min={1} max={500} value={e.tope_dia} onChange={(x) => poner({ tope_dia: x.target.value })} />
            </Campo>
            <Campo etiqueta="Reparto entre el equipo">
              <select value={e.reparto} onChange={(x) => poner({ reparto: x.target.value as "azar" | "equilibrado" })}>
                <option value="equilibrado">Equilibrado: a quien menos llamadas tiene</option>
                <option value="azar">Al azar entre quien está libre</option>
              </select>
            </Campo>
            <Campo etiqueta="Zona horaria del evento" ayuda="La de tu negocio: la de la rejilla de horas, los correos al equipo y el máximo por día.">
              <SelectorZona valor={e.zona} cambiar={(z) => poner({ zona: z })} />
            </Campo>
            <Campo etiqueta="Abre el (opcional)" ayuda="Para un lanzamiento: antes de esta fecha no se ofrece ninguna hora.">
              <input type="datetime-local" value={e.desde} onChange={(x) => poner({ desde: x.target.value })} />
            </Campo>
            <Campo etiqueta="Cierra el (opcional)" ayuda="Después de esta fecha no se ofrece ninguna hora.">
              <input type="datetime-local" value={e.hasta} onChange={(x) => poner({ hasta: x.target.value })} />
            </Campo>
          </div>
          <p className="agp-ayuda" style={{ marginTop: 14 }}>
            {ctx.datos.ajustes.huecos_por === "calendario"
              ? `Se ofrecen las horas que cada persona abre en su Google Calendar con un evento «${ctx.datos.ajustes.nombre_hueco}» marcado como «Libre», menos sus ratos ocupados y sus otras llamadas.`
              : "Las horas salen del horario de cada persona (pestaña Equipo) menos lo que ya tiene en su Google Calendar y sus otras llamadas."}
          </p>
      </Plegable>

      <Plegable titulo="Formulario" resumen={resumenFormulario(e)} {...bloque("formulario")}>
            <div className="agp-campos">
              <Campo etiqueta="Dónde es la llamada">
                <select value={e.ubicacion} onChange={(x) => poner({ ubicacion: x.target.value as Ubicacion })}>
                  <option value="meet">Google Meet (se crea una sala por llamada)</option>
                  <option value="enlace">Un enlace fijo (Zoom, Teams…)</option>
                  <option value="telefono">Por teléfono (la persona del equipo llama)</option>
                  <option value="presencial">En persona (una dirección)</option>
                </select>
              </Campo>
              {(e.ubicacion === "enlace" || e.ubicacion === "presencial") && (
                <Campo etiqueta={e.ubicacion === "enlace" ? "El enlace" : "La dirección"}>
                  <input value={e.ubicacion_detalle} onChange={(x) => poner({ ubicacion_detalle: x.target.value })} />
                </Campo>
              )}
              <Campo etiqueta="Teléfono en el formulario">
                <select value={e.telefono} onChange={(x) => poner({ telefono: x.target.value as "obligatorio" | "opcional" | "no" })}>
                  <option value="obligatorio">Obligatorio</option>
                  <option value="opcional">Opcional</option>
                  <option value="no">No se pide</option>
                </select>
              </Campo>
            </div>
            <div style={{ marginTop: 14 }}>
              <Marca
                etiqueta="Una llamada por persona"
                valor={e.una_por_persona}
                cambiar={(v) => poner({ una_por_persona: v })}
                ayuda="Si alguien reserva otra hora de este evento con el mismo correo, se cancela la que tenía por venir."
              />
            </div>
          <EditorPreguntas preguntas={e.preguntas} cambiar={(p) => poner({ preguntas: p })} />
      </Plegable>

      <Plegable titulo="Al reservar" resumen={resumenDespues(e)} {...bloque("despues")}>
          <div className="agp-campos">
            <Campo etiqueta="Texto de la confirmación" ayuda="Debajo de «Llamada confirmada»: qué preparar, qué tener a mano." ancho>
              <textarea rows={4} maxLength={2000} value={e.confirmacion} onChange={(x) => poner({ confirmacion: x.target.value })} />
            </Campo>
            <Campo etiqueta="Llevar a otra página al reservar (opcional)" ayuda="Tu página de gracias, para medir la conversión. Lleva ?evento=…&inicio=…&zona=…">
              <input value={e.redirigir_url} onChange={(x) => poner({ redirigir_url: x.target.value })} placeholder="https://tuweb.com/gracias" />
            </Campo>
            <Campo etiqueta="Título en Google Calendar" ayuda="Admite {{evento}} y {{nombre}}.">
              <input value={e.titulo_google} maxLength={200} onChange={(x) => poner({ titulo_google: x.target.value })} />
            </Campo>
          </div>
          <div style={{ marginTop: 14 }}>
            <Marca
              etiqueta="Google invita a quien reserva"
              valor={e.invitar_google}
              cambiar={(v) => poner({ invitar_google: v })}
              ayuda="Le llega la invitación de Google Calendar (con el Meet) y los avisos de cambios. Apagado, solo le llegan los correos de la agenda."
            />
          </div>
      </Plegable>

      <Plegable titulo="Quién lo atiende" resumen={resumenPersonas(ctx.datos.closers.filter((c) => closers.includes(c.id)))} {...bloque("personas")}>
          <p className="agp-ayuda">Las reservas de este evento se reparten entre estas personas. Cada una pone su horario en la pestaña Equipo.</p>
          {ctx.datos.closers.length === 0 && <p>Todavía no hay nadie en el equipo: añade a alguien en la pestaña Equipo.</p>}
          {ctx.datos.closers.map((c) => (
            <Marca
              key={c.id}
              etiqueta={
                <>
                  {c.nombre} {!c.activo && <span className="agp-estado">Apagada</span>} {!c.calendario && <span className="agp-estado">Sin Google Calendar</span>}
                </>
              }
              valor={closers.includes(c.id)}
              cambiar={(v) => setClosers(v ? [...closers, c.id] : closers.filter((x) => x !== c.id))}
            />
          ))}
      </Plegable>

      <Plegable titulo="Correos" resumen={resumenCorreos(e.correos)} {...bloque("correos")}>
        <EditorCorreos ctx={ctx} e={e} cambiar={(correos) => poner({ correos })} />
      </Plegable>
      <Plegable titulo="Ponerlo en tu web" resumen={`${ctx.urlReservar}/${e.slug || "…"}`} {...bloque("incrustar")}>
        <Incrustar ctx={ctx} slug={e.slug} guardado={!!e.id} />
      </Plegable>

      <div className="agp-guardar">
        <span role="status" className={error ? "agp-estado agp-mal" : "agp-sub"}>
          {error ?? (sinGuardar ? "Tienes cambios por guardar" : yaGuardado ? "Cambios guardados" : e.id ? "Sin cambios por guardar" : "Todavía no lo has creado")}
        </span>
        <button className="agp-boton" onClick={() => void guardar()} disabled={guardando || (!!e.id && !sinGuardar)}>
          {guardando ? "Guardando…" : "Guardar"}
        </button>
      </div>
    </div>
  );
}

const TIPOS: [TipoPregunta, string][] = [
  ["corta", "Respuesta corta"],
  ["larga", "Párrafo"],
  ["una", "Elegir una opción"],
  ["varias", "Marcar varias opciones"],
];

function EditorPreguntas(p: { preguntas: Pregunta[]; cambiar: (p: Pregunta[]) => void }) {
  const poner = (i: number, c: Partial<Pregunta>) => p.cambiar(p.preguntas.map((q, j) => (j === i ? { ...q, ...c } : q)));
  const mover = (i: number, d: number) => {
    const l = [...p.preguntas];
    const [q] = l.splice(i, 1);
    l.splice(i + d, 0, q!);
    p.cambiar(l);
  };
  const nueva = (): Pregunta => ({ id: `p${Date.now().toString(36)}`, texto: "", tipo: "corta", opciones: [], otro: false, obligatoria: true });
  return (
    <div className="agp-preguntas">
      <h3>Preguntas</h3>
      <p className="agp-ayuda">Después del nombre, el correo y el teléfono. Las respuestas van al evento de Google, a la ficha de la reserva y a los correos ({"{{respuestas}}"}).</p>
      {p.preguntas.map((q, i) => (
        <div className="agp-pregunta" key={q.id}>
          <div className="agp-campos">
            <Campo etiqueta={`Pregunta ${i + 1}`} ancho>
              <input data-campo={`pregunta-${i}`} value={q.texto} maxLength={300} onChange={(x) => poner(i, { texto: x.target.value })} placeholder="¿Qué quieres resolver en la llamada?" />
            </Campo>
            <Campo etiqueta="Tipo">
              <select value={q.tipo} onChange={(x) => poner(i, { tipo: x.target.value as TipoPregunta, opciones: x.target.value === "corta" || x.target.value === "larga" ? [] : q.opciones.length ? q.opciones : ["", ""] })}>
                {TIPOS.map(([k, t]) => (
                  <option key={k} value={k}>
                    {t}
                  </option>
                ))}
              </select>
            </Campo>
            <Campo etiqueta="Ayuda (opcional)" ayuda="Una línea debajo de la pregunta.">
              <input value={q.ayuda ?? ""} maxLength={300} onChange={(x) => poner(i, { ayuda: x.target.value })} />
            </Campo>
            {(q.tipo === "una" || q.tipo === "varias") && (
              <Campo etiqueta="Opciones" ayuda="Una por línea." ancho>
                <textarea data-campo={`opciones-${i}`} rows={Math.max(3, q.opciones.length)} value={q.opciones.join("\n")} onChange={(x) => poner(i, { opciones: x.target.value.split("\n") })} />
              </Campo>
            )}
          </div>
          <div className="agp-fila" style={{ marginTop: 10, gap: 18 }}>
            <Marca etiqueta="Obligatoria" valor={q.obligatoria} cambiar={(v) => poner(i, { obligatoria: v })} />
            {(q.tipo === "una" || q.tipo === "varias") && <Marca etiqueta="Añadir «Otro» con campo para escribir" valor={q.otro} cambiar={(v) => poner(i, { otro: v })} />}
            <span style={{ flex: 1 }} />
            <button className="agp-enlace" disabled={i === 0} onClick={() => mover(i, -1)}>
              Subir
            </button>
            <button className="agp-enlace" disabled={i === p.preguntas.length - 1} onClick={() => mover(i, 1)}>
              Bajar
            </button>
            <button className="agp-enlace" onClick={() => p.cambiar(p.preguntas.filter((_, j) => j !== i))}>
              Quitar
            </button>
          </div>
        </div>
      ))}
      <button className="agp-boton agp-claro" onClick={() => p.cambiar([...p.preguntas, nueva()])}>
        Añadir pregunta
      </button>
    </div>
  );
}

function EditorCorreos({ ctx, e, cambiar }: { ctx: Contexto; e: { slug: string; nombre: string; anfitrion: string; color: string; preguntas: Pregunta[]; correos: Record<string, PlantillaEditada> }; cambiar: (c: Record<string, PlantillaEditada>) => void }) {
  const [abierta, setAbierta] = useState<NombrePlantilla>("confirmacion");
  const ejemplo = useMemo(() => variablesDeEjemplo(ctx, e), [ctx, e]);
  const actual = e.correos[abierta] ?? {};
  const base = PLANTILLAS[abierta];
  const poner = (c: PlantillaEditada) => cambiar({ ...e.correos, [abierta]: { ...actual, ...c } });
  const vista = componer(abierta, ejemplo, e.correos, e.color || null);
  return (
    <div className="agp-bloque">
      <p className="agp-ayuda">
        Salen solos. Cada evento puede cambiar el asunto y el texto de cada correo, o apagarlo. Los enlaces se escriben así: [texto del enlace]({"{{enlace_gestion}}"}). Una línea con una variable vacía no sale.
      </p>
      <div className="agp-fila" style={{ margin: "12px 0" }}>
        <select value={abierta} onChange={(x) => setAbierta(x.target.value as NombrePlantilla)} style={{ maxWidth: 360 }} aria-label="Correo">
          {NOMBRES_PLANTILLAS.map((n) => (
            <option key={n} value={n}>
              {NOMBRE_PLANTILLA[n]}
              {e.correos[n]?.activo === false ? " (apagado)" : e.correos[n]?.texto || e.correos[n]?.asunto ? " (cambiado)" : ""}
            </option>
          ))}
        </select>
        <span className="agp-sub">
          {DESCRIPCION_PLANTILLAS[abierta].para === "closer" ? "A la persona del equipo. " : "A quien reserva. "}
          {DESCRIPCION_PLANTILLAS[abierta].cuando}
        </span>
      </div>
      <div className="agp-correo">
        <div>
          <Marca etiqueta="Se envía" valor={actual.activo !== false} cambiar={(v) => poner({ activo: v })} />
          <Campo etiqueta="Asunto">
            <input value={actual.asunto ?? base.asunto} onChange={(x) => poner({ asunto: x.target.value })} />
          </Campo>
          <div style={{ height: 10 }} />
          <Campo etiqueta="Texto">
            <textarea rows={16} value={actual.texto ?? base.texto} onChange={(x) => poner({ texto: x.target.value })} />
          </Campo>
          <div className="agp-fila" style={{ marginTop: 8 }}>
            <button className="agp-enlace" onClick={() => cambiar({ ...e.correos, [abierta]: actual.activo === undefined ? {} : { activo: actual.activo } })}>
              Volver al texto de serie
            </button>
          </div>
          <details style={{ marginTop: 12 }}>
            <summary>Variables que puedes usar</summary>
            <table className="agp-tabla">
              <tbody>
                {Object.entries(VARIABLES).map(([k, v]) => (
                  <tr key={k}>
                    <td>
                      <code>{`{{${k}}}`}</code>
                    </td>
                    <td>{v}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </div>
        <div>
          <p className="agp-sub">Así le llega (con datos de ejemplo):</p>
          {vista ? (
            <div className="agp-vista">
              <p>
                <strong>{vista.asunto}</strong>
              </p>
              <iframe title="Vista del correo" srcDoc={vista.html} style={{ width: "100%", height: 460, border: 0, background: "#fff" }} sandbox="" />
            </div>
          ) : (
            <p className="agp-aviso">Apagado: este correo no sale en este evento.</p>
          )}
        </div>
      </div>
      <p className="agp-ayuda" style={{ marginTop: 12 }}>
        Los cambios de los correos se guardan con el botón «Guardar» del evento.
      </p>
    </div>
  );
}

/** Datos de ejemplo para la vista de los correos. */
function variablesDeEjemplo(ctx: Contexto, e: { slug: string; nombre: string; anfitrion: string; preguntas: Pregunta[] }): Record<string, string> {
  const persona = ctx.datos.closers[0]?.nombre ?? "Marta";
  const gestion = `${ctx.urlReservar}/gestionar/EJEMPLO`;
  const meet = "https://meet.google.com/abc-defg-hij";
  return {
    nombre: "Laura",
    nombre_completo: "Laura Gómez",
    email: "laura@ejemplo.com",
    telefono: "+34 600112233",
    evento: e.nombre || "Llamada de diagnóstico",
    anfitrion: e.anfitrion,
    negocio: ctx.datos.ajustes.negocio,
    closer: persona,
    con_closer: ` con ${persona}`,
    fecha: "jueves 10 de diciembre",
    hora: "18:00",
    hora_fin: "18:45",
    zona: "hora de España",
    cuando: "jueves 10 de diciembre, de 18:00 a 18:45 (hora de España)",
    fecha_closer: "jueves 10 de diciembre",
    hora_closer: "18:00",
    antes_closer: "miércoles 9 de diciembre, de 17:00 a 17:45 (hora de España)",
    cuando_closer: "jueves 10 de diciembre, de 18:00 a 18:45 (hora de España)",
    lugar: `Entra a la hora de la llamada desde este enlace:\n${meet}`,
    lugar_closer: `Enlace de la videollamada: ${meet}`,
    enlace_videollamada: meet,
    enlace_gestion: gestion,
    dia: "Mañana",
    falta: "una hora",
    enlace_reservar: `${ctx.urlReservar}/${e.slug || "llamada"}`,
    enlace_google_calendar: "https://calendar.google.com/calendar/render?action=TEMPLATE",
    enlace_ics: "https://tu-proyecto.supabase.co/functions/v1/agenda/ics?r=EJEMPLO",
    respuestas: e.preguntas.map((q) => `${q.texto}\n(su respuesta)`).join("\n\n"),
    motivo: "Me ha surgido un viaje.",
    firma: rellenar(ctx.datos.ajustes.firma ?? "", { negocio: ctx.datos.ajustes.negocio }),
  };
}

function Incrustar({ ctx, slug, guardado }: { ctx: Contexto; slug: string; guardado: boolean }) {
  if (!guardado) return <p className="agp-aviso">Guarda el evento para ver cómo ponerlo en tu web.</p>;
  const url = `${ctx.urlReservar}/${slug}`;
  const web = new URL(ctx.urlReservar).origin;
  const react = `import { ReservaLlamada } from "@/agenda";\nimport { api, pulso } from "@/agenda/conexion";\n\n<ReservaLlamada api={api} pulso={pulso} evento="${slug}" />`;
  const html = `<div data-agenda="${slug}"></div>\n<script src="${web}/agenda-incrustar.js" data-web="${web}" async></script>`;
  const bloques: [string, string, string][] = [
    ["El enlace", "Para la bio de Instagram, un correo, WhatsApp o un botón de tu web.", url],
    ["Dentro de una página de tu web de React (Lovable)", "Donde quieras que salga, por ejemplo debajo de la VSL de una landing. docs/07-incrustar.md lo explica paso a paso.", react],
    ["En cualquier otra web (WordPress, Webflow, Wix, Framer, Systeme…)", "Pega este código en un bloque HTML. La agenda se carga dentro y su altura se ajusta sola.", html],
  ];
  return (
    <div>
      {bloques.map(([t, a, c]) => (
        <div className="agp-bloque" key={t}>
          <h3 style={{ marginTop: 0 }}>{t}</h3>
          <p className="agp-ayuda">{a}</p>
          <pre className="agp-codigo">{c}</pre>
          <button className="agp-boton agp-claro" onClick={() => void copiar(c, ctx.avisar, "Copiado")}>
            Copiar
          </button>
        </div>
      ))}
    </div>
  );
}
