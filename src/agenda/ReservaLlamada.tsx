// La página de reservar: elegir día y hora, dejar los datos y la confirmación. Se pone en cualquier página de React:
//   <ReservaLlamada api={api} evento="diagnostico" pulso={{ supabase }} />
// Detalle de cada propiedad en docs/07-incrustar.md.
import { type FormEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { enlacesCalendario, tituloLlamada } from "../../supabase/functions/_compartido/calendario.ts";
import { lugarDeZona, paisDe, paisDePrefijo, PAISES, paisDeZona } from "../../supabase/functions/_compartido/paises.ts";
import { conSuArticulo, fechaEn, fechaLocal, horaEn, horaLocal, zonaValida } from "../../supabase/functions/_compartido/tiempo.ts";
import type { EventoPublico, Pregunta } from "../../supabase/functions/_compartido/tipos.ts";
import { correoValido, falloDelTelefono, LIMITES, llevaPrefijo, nombreValido, numeroValido, partirTelefono, prefijoValido, validarRespuestas } from "../../supabase/functions/_compartido/validar.ts";
import type { AgendaApi, Confirmacion, Horas } from "./api.ts";
import { type FuentePulso, usarPulso } from "./pulso.ts";
import { TEXTOS, type Textos } from "./textos.ts";

export type PropsReserva = {
  api: AgendaApi;
  /** El enlace del evento (su slug): «diagnostico» en /reservar/diagnostico. */
  evento: string;
  /** Para enterarse al momento de que otra persona reservó: { supabase } o { eventos: url } (servidor local). */
  pulso?: FuentePulso | undefined;
  /** La ruta de la página de gestionar, para los enlaces de cambiar y cancelar. */
  rutaGestionar?: string | undefined;
  /** Con esto, el paso de elegir hora enseña «Volver a mi llamada» (lo usa GestionarReserva al cambiar de hora). */
  volver?: (() => void) | undefined;
  /** Cambiar de hora una reserva que ya existe (lo usa GestionarReserva). */
  cambiar?: { token: string; actual: string; zona: string | null } | undefined;
  /** Se llama al confirmar (por ejemplo, para el píxel de Meta o Google Analytics). */
  alConfirmar?: ((c: Confirmacion) => void) | undefined;
  /** De dónde viene la visita. Sin él, se leen los utm_* de la dirección. */
  origen?: Record<string, string> | undefined;
  /** Dentro de un iframe (agenda-incrustar.js): avisa a la página de su altura y de la reserva. */
  incrustada?: boolean | undefined;
  textos?: Partial<Textos> | undefined;
  /** Un texto legal debajo del botón de confirmar (por ejemplo, el enlace a tu política de privacidad). */
  avisoLegal?: ReactNode | undefined;
  /** Lo que la persona ya ha escrito en tu web. No se le vuelve a preguntar: sale en un resumen con «Cambiar». */
  datosIniciales?: DatosIniciales | undefined;
};

export type DatosIniciales = {
  nombre?: string | undefined;
  email?: string | undefined;
  /** «+34». Sin él, la página enseña el teléfono para que elija el país. */
  prefijo?: string | undefined;
  numero?: string | undefined;
  /** El teléfono entero, con su prefijo («+34600112233»), en lugar de los dos de arriba. */
  telefono?: string | undefined;
  /** Las respuestas, por el identificador de cada pregunta. */
  respuestas?: Record<string, string | string[]> | undefined;
};

type Paso = "elegir" | "datos" | "confirmada";

const zonaDelNavegador = (): string | null => {
  try {
    const z = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return zonaValida(z) ? z : null;
  } catch {
    return null;
  }
};

/** El servidor no llegó a contestar: no se sabe si la reserva se hizo. */
const sinRespuesta = (motivo: string) => motivo === "tiempo" || motivo === "red";
const nuevaClave = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

function origenDeLaDireccion(): Record<string, string> {
  if (typeof window === "undefined") return {};
  const salida: Record<string, string> = {};
  const p = new URLSearchParams(window.location.search);
  for (const k of ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "fbclid", "gclid", "ref"]) {
    const v = p.get(k);
    if (v) salida[k] = v.slice(0, 200);
  }
  if (document.referrer) salida["referrer"] = document.referrer.slice(0, 200);
  salida["pagina"] = window.location.pathname.slice(0, 200);
  return salida;
}

/** La franja de una hora en una zona, para agrupar la lista. */
function franjaDe(iso: string, zona: string): "madrugada" | "manana" | "tarde" | "noche" {
  const h = Number(horaEn(iso, zona).slice(0, 2));
  if (h < 6) return "madrugada";
  // En España las 12:00 son «las doce de la mañana»: la tarde empieza a la una.
  if (h < 13) return "manana";
  if (h < 20) return "tarde";
  return "noche";
}

const NOMBRES_MES = Array.from({ length: 12 }, (_, i) => new Intl.DateTimeFormat("es-ES", { month: "long", timeZone: "UTC" }).format(new Date(Date.UTC(2026, i, 15))));
const INICIALES = ["L", "M", "X", "J", "V", "S", "D"];
const DIA_MS = 86_400_000;
const NOMBRES_DIA = ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"];

/** «+34 600 11 22 33» escrito entero en el campo del número: se separa el prefijo. */
function conSuPrefijo<T extends { prefijo: string; numero: string }>(d: T): T {
  if (!llevaPrefijo(d.numero)) return d;
  const t = partirTelefono(d.numero);
  return t?.prefijo ? { ...d, prefijo: t.prefijo, numero: t.numero } : d;
}

/** Las zonas del selector: la de quien visita, la del evento y las de los países de la lista, sin repetir. */
function zonasDelSelector(actual: string, evento: string): { zona: string; nombre: string }[] {
  const vistas = new Set<string>();
  const salida: { zona: string; nombre: string }[] = [];
  for (const z of [actual, evento, ...PAISES.map((p) => p.zona)]) {
    if (!z || vistas.has(z)) continue;
    vistas.add(z);
    salida.push({ zona: z, nombre: `${lugarDeZona(z)} (${horaLocal(new Date(), z)})` });
  }
  return salida;
}

export function ReservaLlamada(p: PropsReserva) {
  const t = { ...TEXTOS, ...p.textos };
  const [horas, setHoras] = useState<Horas | null>(null);
  // «red»: no se ha podido hablar con el servidor. «calendario»: contesta, pero Google no le deja leer las horas.
  const [fallo, setFallo] = useState<{ que: "red" | "calendario" } | null>(null);
  const [zona, setZona] = useState<string>(() => p.cambiar?.zona ?? zonaDelNavegador() ?? "Europe/Madrid");
  const [dia, setDia] = useState<string | null>(null);
  const [mes, setMes] = useState<{ anio: number; mes: number } | null>(null);
  const [hora, setHora] = useState<string | null>(null);
  const [paso, setPaso] = useState<Paso>("elegir");
  const [aviso, setAviso] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [confirmada, setConfirmada] = useState<Confirmacion | null>(null);
  const [errores, setErrores] = useState<Record<string, string>>({});
  // El país se guarda además del prefijo, porque varios comparten el +1.
  const [datos, setDatos] = useState(() => {
    const suyo = paisDeZona(zona) ?? PAISES[0]!;
    return { nombre: "", email: "", pais: suyo.codigo, prefijo: suyo.prefijo, numero: "", trampa: "" };
  });
  const [respuestas, setRespuestas] = useState<Record<string, string | string[]>>({});
  const [otros, setOtros] = useState<Record<string, string>>({});
  // Los campos que ya llegaron rellenos desde la web: no se enseñan, salvo que la persona pulse «Cambiar».
  const [sabidos, setSabidos] = useState<ReadonlySet<string>>(new Set());
  const aplicados = useRef<PropsReserva["datosIniciales"] | null>(null);
  const formulario = useRef<HTMLFormElement>(null);
  const clave = useRef(nuevaClave());
  const raiz = useRef<HTMLDivElement>(null);
  const titulo = useRef<HTMLHeadingElement>(null);
  const horaElegida = useRef<string | null>(null);
  horaElegida.current = hora;
  // Mientras se confirma, la propia reserva lanza un aviso en directo: no es que otra persona se haya llevado la hora.
  const confirmando = useRef(false);
  // La hora de un envío que se quedó sin respuesta. Puede estar ya reservada por esta misma persona, así que si deja de salir
  // libre no se dice que otra se la ha llevado: lo aclara el reintento, que va con la misma clave de envío.
  const pendiente = useRef<string | null>(null);
  const pasoActual = useRef<Paso>(paso);
  pasoActual.current = paso;

  // Con varias peticiones en camino, una respuesta vieja puede llegar después de otra más nueva: esa no se pinta.
  const pedidas = useRef(0);
  const pintada = useRef(0);

  // Al cambiar de hora se piden con la clave de su llamada, para que la que ya tiene no le tape las horas de al lado.
  const suClave = p.cambiar?.token;
  const cargar = useCallback(async () => {
    const esta = ++pedidas.current;
    const h = await p.api.horas(p.evento, suClave);
    if (esta < pintada.current) return;
    if (!h.ok && h.motivo !== "no_existe" && h.motivo !== "cerrado") {
      setFallo({ que: h.motivo === "sin_calendario" ? "calendario" : "red" });
      return;
    }
    pintada.current = esta;
    setFallo(null);
    setHoras(h);
    // La hora elegida ya no está: otra persona la acaba de reservar. No se mira mientras la propia reserva se confirma
    // (su hora desaparece por ella misma) ni cuando ya está confirmada.
    const elegida = horaElegida.current;
    if (confirmando.current || pasoActual.current === "confirmada" || (elegida && elegida === pendiente.current)) return;
    if (h.ok && elegida && !h.dias.some((d) => d.huecos.includes(elegida))) {
      setHora(null);
      setAviso(t.horaYaNo);
      setPaso((x) => (x === "datos" ? "elegir" : x));
    }
  }, [p.api, p.evento, suClave, t.horaYaNo]);

  useEffect(() => {
    void cargar();
  }, [cargar]);
  usarPulso(p.pulso, () => void cargar(), { activo: paso !== "confirmada" });
  // Si la primera carga falla, se vuelve a intentar sola: quien espera delante no tiene que pulsar nada.
  useEffect(() => {
    if (!fallo || horas?.ok) return;
    const r = setTimeout(() => void cargar(), 5_000 + Math.random() * 5_000);
    return () => clearTimeout(r);
  }, [fallo, horas, cargar]);

  const evento: EventoPublico | null = horas?.ok ? horas.evento : (horas?.evento ?? null);
  const acento = evento?.color ?? undefined;

  // Lo que ya se sabe de la persona se pone una sola vez, cuando han llegado sus datos y las preguntas del evento. Solo
  // rellena lo vacío: si ya había escrito algo, manda lo suyo.
  useEffect(() => {
    const i = p.datosIniciales;
    if (!i || !evento || aplicados.current === i) return;
    aplicados.current = i;
    const llenos = new Set<string>();
    const nuevos = { ...datos };
    if (!datos.nombre && i.nombre && nombreValido(i.nombre)) {
      nuevos.nombre = i.nombre;
      llenos.add("nombre");
    }
    if (!datos.email && i.email && correoValido(i.email)) {
      nuevos.email = i.email;
      llenos.add("email");
    }
    const suyo = (i.telefono && partirTelefono(i.telefono)) || { prefijo: i.prefijo ?? "", numero: i.numero ?? "" };
    if (!datos.numero && numeroValido(suyo.numero)) {
      nuevos.numero = suyo.numero;
      if (prefijoValido(suyo.prefijo)) {
        nuevos.prefijo = suyo.prefijo;
        // Solo se le ahorra el campo si con lo que trae se puede reservar.
        if (!falloDelTelefono(suyo.prefijo, suyo.numero)) llenos.add("telefono");
      }
    }
    const buenas = validarRespuestas(evento.preguntas, i.respuestas ?? {}).respuestas;
    const puestas = { ...respuestas };
    const escritas = { ...otros };
    for (const q of evento.preguntas) {
      const v = buenas[q.id];
      if (v === undefined || respuestas[q.id] !== undefined) continue;
      // «Otro: …» es la opción «Otro» con su texto aparte.
      const opcion = (x: string) => {
        if (q.tipo === "corta" || q.tipo === "larga" || q.opciones.includes(x) || !x.startsWith("Otro: ")) return x;
        escritas[q.id] = x.slice(6);
        return "__otro";
      };
      puestas[q.id] = Array.isArray(v) ? v.map(opcion) : opcion(v);
      llenos.add(`pregunta:${q.id}`);
    }
    setDatos(nuevos);
    setRespuestas(puestas);
    setOtros(escritas);
    // Si ya está en el formulario, se le rellena, pero no se le quitan los campos de delante.
    if (pasoActual.current !== "datos") setSabidos(llenos);
  }, [p.datosIniciales, evento, datos, respuestas, otros]);

  // Las horas agrupadas por día en la zona de quien reserva (sin la hora actual si es un cambio).
  const porDia = useMemo(() => {
    const m = new Map<string, string[]>();
    if (!horas?.ok) return m;
    for (const d of horas.dias)
      for (const h of d.huecos) {
        if (p.cambiar && h === new Date(p.cambiar.actual).toISOString()) continue;
        const k = fechaLocal(new Date(h), zona).clave;
        m.set(k, [...(m.get(k) ?? []), h]);
      }
    return m;
  }, [horas, zona, p.cambiar]);
  const diasLibres = useMemo(() => [...porDia.keys()].sort(), [porDia]);

  // El primer día libre, elegido desde el principio; y su mes.
  useEffect(() => {
    if (!diasLibres.length) return;
    if (!dia || !porDia.has(dia)) {
      const primero = diasLibres[0]!;
      setDia(primero);
      setMes({ anio: Number(primero.slice(0, 4)), mes: Number(primero.slice(5, 7)) });
    }
  }, [diasLibres, porDia, dia]);

  // La altura y la reserva, a la página que la incrusta.
  useEffect(() => {
    if (!p.incrustada || !raiz.current || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => window.parent?.postMessage({ tipo: "agenda-altura", altura: raiz.current?.scrollHeight ?? 0 }, "*"));
    ro.observe(raiz.current);
    return () => ro.disconnect();
  }, [p.incrustada]);

  // Lleva la vista a una parte de la página si no se ve entera: en el móvil, las horas quedan por debajo del calendario.
  // Incrustada, el desplazamiento es el de la página que la incrusta, así que se le pide a ella.
  const incrustada = p.incrustada;
  const llevarA = useCallback(
    (selector: string) => {
      requestAnimationFrame(() => {
        const parte = raiz.current?.querySelector(selector);
        if (!parte) return;
        // Con las horas al lado del calendario (pantalla ancha) ya se ven: no se mueve nada.
        const mesVisto = raiz.current?.querySelector(".ag-mes");
        if (selector === ".ag-horas" && mesVisto && parte.getBoundingClientRect().top < mesVisto.getBoundingClientRect().bottom) return;
        const suave = !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        parte.scrollIntoView?.({ block: "nearest", behavior: suave ? "smooth" : "auto" });
        if (!incrustada) return;
        // Un momento después, cuando la página ya le ha dado al marco su altura nueva.
        setTimeout(() => {
          const r = parte.getBoundingClientRect();
          window.parent?.postMessage({ tipo: "agenda-ver", arriba: r.top, abajo: r.bottom }, "*");
        }, 80);
      });
    },
    [incrustada],
  );

  useEffect(() => {
    if (!titulo.current) return;
    titulo.current.focus();
    if (incrustada) llevarA(".ag-titulo");
  }, [paso, incrustada, llevarA]);

  // Con algún campo mal, se va directa al primero.
  useEffect(() => {
    if (Object.keys(errores).length) formulario.current?.querySelector<HTMLElement>('[aria-invalid="true"], .ag-opciones.ag-con-error input')?.focus();
  }, [errores]);

  const elegirHora = (h: string) => {
    // Otra hora es otro envío. Si el de antes se quedó sin respuesta, esa hora conserva su clave.
    if (h !== pendiente.current) {
      clave.current = nuevaClave();
      pendiente.current = null;
    }
    setHora(h);
    setAviso(null);
    llevarA(".ag-seguir");
  };

  /**
   * Manda la reserva y, si el servidor no contesta, lo intenta otra vez sin que la persona haga nada. Pasa en el móvil al
   * cambiar de aplicación mientras se confirma. Las dos veces va la misma clave de envío: si la primera ya se guardó, el
   * servidor devuelve esa reserva y no hace otra.
   */
  async function mandar(hacer: () => ReturnType<AgendaApi["reservar"]>) {
    confirmando.current = true;
    setAviso(null);
    setEnviando(true);
    let r = await hacer();
    if (!r.ok && sinRespuesta(r.motivo)) {
      if (r.motivo === "red") await new Promise((listo) => setTimeout(listo, 1500));
      r = await hacer();
    }
    confirmando.current = false;
    setEnviando(false);
    alTerminar(r);
  }

  async function confirmarCambio() {
    if (!hora || !p.cambiar || enviando) return;
    const { token } = p.cambiar;
    await mandar(() => p.api.cambiar(token, hora, zona, clave.current));
  }

  function alTerminar(r: Awaited<ReturnType<AgendaApi["reservar"]>>) {
    if (r.ok) {
      setConfirmada(r);
      setPaso("confirmada");
      p.alConfirmar?.(r);
      if (p.incrustada) window.parent?.postMessage({ tipo: "agenda-reservada", inicio: r.reserva.inicio, evento: p.evento }, "*");
      if (r.redirigir_url && !p.cambiar) {
        const u = new URL(r.redirigir_url);
        u.searchParams.set("evento", p.evento);
        u.searchParams.set("inicio", r.reserva.inicio);
        u.searchParams.set("zona", zona);
        (p.incrustada ? window.top ?? window : window).location.href = u.toString();
      }
      return;
    }
    // Si el servidor no contestó, o falló a medias, la reserva pudo hacerse: al volver a pulsar va la misma clave de envío y el
    // servidor devuelve la que ya hizo en vez de duplicarla. En cualquier otro caso se estrena una clave.
    const enDuda = sinRespuesta(r.motivo) || r.motivo === "error";
    pendiente.current = enDuda ? hora : null;
    if (!enDuda) clave.current = nuevaClave();
    if (r.motivo === "ocupada") {
      setHora(null);
      setPaso("elegir");
      setAviso(t.horaOcupada);
      void cargar();
    } else if (r.motivo === "datos" && r.errores) {
      setSabidos(new Set());
      setErrores(r.errores);
      setAviso(t.revisaDatos);
    } else if (r.motivo === "otra_reserva") {
      setAviso(t.otraReserva);
    } else if (r.motivo === "demasiadas") {
      setAviso(r.por === "correo" ? t.demasiadasCorreo : r.por === "conexion" ? t.demasiadasConexion : t.demasiadas);
    } else if (r.motivo === "sin_calendario") {
      setAviso(t.sinCalendarioAlReservar);
    } else setAviso(sinRespuesta(r.motivo) ? t.sinRespuesta : t.errorReservar);
  }

  /** Al corregir un campo se quita su aviso, y con el último, el de arriba. */
  function corrige(campo: string) {
    if (!errores[campo]) return;
    const quedan = { ...errores };
    delete quedan[campo];
    setErrores(quedan);
    if (!Object.keys(quedan).length) setAviso((a) => (a === t.revisaDatos ? null : a));
  }

  async function enviar(e: FormEvent) {
    e.preventDefault();
    if (!hora || !evento || enviando) return;
    // Las mismas reglas que el servidor: así los errores salen antes de enviar.
    const err: Record<string, string> = {};
    const tel = conSuPrefijo(datos);
    if (tel !== datos) setDatos(tel);
    if (!nombreValido(datos.nombre)) err["nombre"] = "Escribe tu nombre.";
    if (!correoValido(datos.email)) err["email"] = "Revisa el correo: ahí te llega la confirmación.";
    const conTelefono = evento.telefono === "obligatorio" || (evento.telefono === "opcional" && tel.numero.trim());
    const falloTel = conTelefono ? falloDelTelefono(tel.prefijo, tel.numero) : null;
    if (falloTel) err["telefono"] = falloTel;
    const final = respuestasFinales(evento.preguntas, respuestas, otros);
    for (const [id, m] of Object.entries(validarRespuestas(evento.preguntas, final).errores)) err[`pregunta:${id}`] = m;
    setErrores(err);
    if (Object.keys(err).length) {
      if (Object.keys(err).some((k) => sabidos.has(k))) setSabidos(new Set());
      setAviso(t.revisaDatos);
      return;
    }
    const envio = {
      evento: p.evento,
      inicio: hora,
      nombre: datos.nombre,
      email: datos.email,
      ...(conTelefono ? { prefijo: tel.prefijo, numero: tel.numero } : {}),
      zona,
      respuestas: final,
      clave_envio: clave.current,
      origen: p.origen ?? origenDeLaDireccion(),
      web_site: datos.trampa,
    };
    await mandar(() => p.api.reservar(envio));
  }

  const estilo = acento ? ({ "--ag-acento": acento } as React.CSSProperties) : undefined;
  // El que ha elegido, si su prefijo sigue siendo ese; si no, el primero de la lista que lo tenga. Puede no estar en la lista.
  const elegido = paisDe(datos.pais);
  const elPais = elegido?.prefijo === datos.prefijo ? elegido : paisDePrefijo(datos.prefijo);

  if (!horas && !fallo)
    return (
      <div className="agenda" ref={raiz} style={estilo} aria-busy="true">
        <p className="ag-estado">{t.cargando}</p>
      </div>
    );
  // Si las horas ya están en pantalla, un fallo al refrescarlas no las quita: al confirmar se miran otra vez.
  if (fallo && !horas?.ok)
    return (
      <div className="agenda" ref={raiz}>
        <p className="ag-estado">{fallo.que === "calendario" ? t.sinCalendario : t.errorRed}</p>
        <button className="ag-boton ag-secundario" onClick={() => void cargar()}>
          {t.reintentar}
        </button>
      </div>
    );
  if (!horas?.ok)
    return (
      <div className="agenda" ref={raiz} style={estilo}>
        {evento && <Cabecera evento={evento} t={t} />}
        <p className="ag-estado">{horas?.motivo === "cerrado" ? t.cerrado : t.noExiste}</p>
      </div>
    );

  const ev = horas.evento;

  if (paso === "confirmada" && confirmada) {
    return (
      <div className="agenda" ref={raiz} style={estilo}>
        <Confirmada c={confirmada} evento={ev} zona={zona} t={t} titulo={titulo} rutaGestionar={p.rutaGestionar ?? "/reservar/gestionar"} api={p.api} cambio={!!p.cambiar} />
      </div>
    );
  }

  return (
    <div className={`agenda ${paso === "datos" ? "ag-con-datos" : ""}`} ref={raiz} style={estilo}>
      <div className="ag-tarjeta">
        <aside className="ag-lado">
          <Cabecera evento={ev} t={t} />
          {hora && (
            <p className="ag-elegida">
              <strong>{fechaEn(hora, zona)}</strong>
              <br />
              {horaLocal(hora, zona)} a {horaLocal(new Date(Date.parse(hora) + ev.minutos * 60_000), zona)} · hora de {lugarDeZona(zona)}
            </p>
          )}
        </aside>

        <section className="ag-principal">
          {aviso && (
            <p className="ag-aviso" role="alert">
              {aviso}
            </p>
          )}

          {paso === "elegir" && (
            <>
              {p.volver && (
                <button type="button" className="ag-volver" onClick={p.volver}>
                  ← {t.volverALlamada}
                </button>
              )}
              <h2 className="ag-titulo" tabIndex={-1} ref={titulo}>
                {p.cambiar ? t.eligeNueva : t.eligeDia}
              </h2>
              {diasLibres.length === 0 ? (
                <p className="ag-estado">{t.sinHoras}</p>
              ) : (
                <div className="ag-elegir">
                  {mes && (
                    <Mes
                      mes={mes}
                      setMes={setMes}
                      libres={porDia}
                      primero={diasLibres[0]!}
                      ultimo={diasLibres[diasLibres.length - 1]!}
                      dia={dia}
                      elegir={(d) => {
                        setDia(d);
                        setHora(null);
                        llevarA(".ag-horas");
                      }}
                      t={t}
                    />
                  )}
                  {dia && (
                    <Lista
                      dia={dia}
                      huecos={porDia.get(dia) ?? []}
                      zona={zona}
                      hora={hora}
                      elegir={elegirHora}
                      seguir={() => {
                        if (p.cambiar) void confirmarCambio();
                        else setPaso("datos");
                      }}
                      textoSeguir={p.cambiar ? (enviando ? t.cambiando : conSuArticulo(t.cambiarA(hora ? horaLocal(hora, zona) : ""))) : t.siguiente}
                      ocupado={enviando}
                      zonaEvento={ev.zona}
                      cambiarZona={setZona}
                      t={t}
                    />
                  )}
                </div>
              )}
            </>
          )}

          {paso === "datos" && hora && (
            <form className="ag-form" onSubmit={enviar} noValidate ref={formulario}>
              <button type="button" className="ag-volver" onClick={() => setPaso("elegir")}>
                ← {t.volver}
              </button>
              <h2 className="ag-titulo" tabIndex={-1} ref={titulo}>
                {t.tusDatos}
              </h2>
              {sabidos.size > 0 && (
                <div className="ag-resumen">
                  <p>
                    {[sabidos.has("nombre") && datos.nombre, sabidos.has("email") && datos.email, sabidos.has("telefono") && ev.telefono !== "no" && `${datos.prefijo} ${datos.numero}`]
                      .filter(Boolean)
                      .map((x) => (
                        <span key={String(x)}>{x}</span>
                      ))}
                  </p>
                  {sabidos.has("email") && <p className="ag-ayuda">{t.resumenAyuda}</p>}
                  <button type="button" className="ag-enlace" onClick={() => setSabidos(new Set())}>
                    {t.cambiarDatos}
                  </button>
                </div>
              )}
              {!sabidos.has("nombre") && (
  <Campo id="ag-nombre" etiqueta={t.nombre} error={errores["nombre"]}>
                <input id="ag-nombre" autoComplete="name" maxLength={LIMITES.nombre} value={datos.nombre} onChange={(e) => (corrige("nombre"), setDatos({ ...datos, nombre: e.target.value }))} aria-invalid={!!errores["nombre"]} />
              </Campo>
              )}
              {!sabidos.has("email") && (
              <Campo id="ag-email" etiqueta={t.email} ayuda={t.emailAyuda} error={errores["email"]}>
                <input
                  id="ag-email"
                  type="email"
                  inputMode="email"
                  autoComplete="email"
                  maxLength={LIMITES.email}
                  value={datos.email}
                  onChange={(e) => (corrige("email"), setDatos({ ...datos, email: e.target.value }))}
                  aria-invalid={!!errores["email"]}
                />
              </Campo>
              )}
              {ev.telefono !== "no" && !sabidos.has("telefono") && (
                <Campo id="ag-numero" etiqueta={ev.telefono === "obligatorio" ? t.telefono : t.telefonoOpcional} error={errores["telefono"]}>
                  <div className="ag-telefono">
                    <select
                      aria-label={t.prefijo}
                      value={elPais?.codigo ?? (datos.prefijo || "otro")}
                      onChange={(e) => {
                        const pa = paisDe(e.target.value);
                        corrige("telefono");
                        setDatos({ ...datos, pais: pa?.codigo ?? "", prefijo: pa?.prefijo ?? (e.target.value === "otro" ? "" : e.target.value) });
                      }}
                    >
                      {PAISES.map((pa) => (
                        <option key={pa.codigo} value={pa.codigo}>
                          {pa.nombre} {pa.prefijo}
                        </option>
                      ))}
                      {!elPais && datos.prefijo && <option value={datos.prefijo}>{datos.prefijo}</option>}
                      <option value="otro">{t.otroPais}</option>
                    </select>
                    <input
                      id="ag-numero"
                      type="tel"
                      inputMode="tel"
                      autoComplete="tel-national"
                      aria-label={t.numero}
                      placeholder={datos.prefijo ? undefined : t.otroPaisEjemplo}
                      value={datos.numero}
                      onChange={(e) => (corrige("telefono"), setDatos({ ...datos, numero: e.target.value }))}
                      aria-invalid={!!errores["telefono"]}
                    />
                  </div>
                </Campo>
              )}
              {ev.preguntas.filter((q) => !sabidos.has(`pregunta:${q.id}`)).map((q) => (
                <CampoPregunta
                  key={q.id}
                  p={q}
                  valor={respuestas[q.id]}
                  otro={otros[q.id] ?? ""}
                  error={errores[`pregunta:${q.id}`]}
                  cambiar={(v) => (corrige(`pregunta:${q.id}`), setRespuestas({ ...respuestas, [q.id]: v }))}
                  cambiarOtro={(v) => (corrige(`pregunta:${q.id}`), setOtros({ ...otros, [q.id]: v }))}
                  t={t}
                />
              ))}
              {/* El campo trampa: invisible para las personas; los robots lo rellenan y su reserva no se guarda. */}
              <input className="ag-trampa" tabIndex={-1} autoComplete="off" aria-hidden="true" name="web_site" value={datos.trampa} onChange={(e) => setDatos({ ...datos, trampa: e.target.value })} />
              <button className="ag-boton" type="submit" disabled={enviando}>
                {enviando ? t.confirmando : t.confirmar}
              </button>
              {p.avisoLegal && <div className="ag-legal">{p.avisoLegal}</div>}
            </form>
          )}
        </section>
      </div>
    </div>
  );
}

/** Las respuestas como las pide el servidor: la opción «Otro» lleva lo que escribió la persona. */
function respuestasFinales(preguntas: Pregunta[], r: Record<string, string | string[]>, otros: Record<string, string>): Record<string, string | string[]> {
  const salida: Record<string, string | string[]> = {};
  for (const q of preguntas) {
    const v = r[q.id];
    if (v === undefined) continue;
    const otro = (otros[q.id] ?? "").trim();
    if (Array.isArray(v)) salida[q.id] = v.map((x) => (x === "__otro" ? (otro ? `Otro: ${otro}` : "") : x)).filter(Boolean);
    else salida[q.id] = v === "__otro" ? (otro ? `Otro: ${otro}` : "") : v;
  }
  return salida;
}

function Cabecera({ evento, t }: { evento: EventoPublico; t: Textos }) {
  return (
    <div className="ag-cabecera">
      {evento.foto_url && <img className="ag-foto" src={evento.foto_url} alt="" width={56} height={56} />}
      {evento.anfitrion && <p className="ag-anfitrion">{evento.anfitrion}</p>}
      <h1 className="ag-nombre">{evento.nombre}</h1>
      <ul className="ag-detalles">
        <li>{t.minutos(evento.minutos)}</li>
        <li>{evento.ubicacion_texto}</li>
      </ul>
      {evento.descripcion && (
        <div className="ag-descripcion">
          {evento.descripcion.split(/\n{2,}/).map((parrafo, i) => (
            <p key={i}>{parrafo}</p>
          ))}
        </div>
      )}
    </div>
  );
}

function Mes(p: {
  mes: { anio: number; mes: number };
  setMes: (m: { anio: number; mes: number }) => void;
  libres: Map<string, string[]>;
  primero: string;
  ultimo: string;
  dia: string | null;
  elegir: (d: string) => void;
  t: Textos;
}) {
  const { anio, mes } = p.mes;
  const primeroDelMes = new Date(Date.UTC(anio, mes - 1, 1));
  const hueco = (primeroDelMes.getUTCDay() + 6) % 7;
  const diasDelMes = new Date(Date.UTC(anio, mes, 0)).getUTCDate();
  const clave = (d: number) => `${anio}-${String(mes).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const mover = (n: number) => {
    const d = new Date(Date.UTC(anio, mes - 1 + n, 1));
    p.setMes({ anio: d.getUTCFullYear(), mes: d.getUTCMonth() + 1 });
  };
  // Con cinco semanas o menos por delante salen todas seguidas, aunque cambie el mes: a final de mes, los días libres del
  // siguiente quedaban escondidos detrás de la flecha. Con más, va mes a mes.
  const lunes = Date.parse(`${p.primero}T00:00:00Z`) - ((new Date(`${p.primero}T00:00:00Z`).getUTCDay() + 6) % 7) * DIA_MS;
  const semanas = Math.floor((Date.parse(`${p.ultimo}T00:00:00Z`) - lunes) / (7 * DIA_MS)) + 1;
  if (semanas <= 5) {
    const nombre = (d: string) => `${NOMBRES_MES[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;
    const titulo = nombre(p.primero) === nombre(p.ultimo) ? nombre(p.primero) : `${nombre(p.primero)} y ${nombre(p.ultimo)}`;
    return (
      <div className="ag-mes">
        <div className="ag-mes-cabecera ag-seguidas">
          <span className="ag-mes-nombre">{titulo}</span>
        </div>
        <div className="ag-rejilla" role="group" aria-label={titulo}>
          {INICIALES.map((l, i) => (
            <span key={l} className="ag-dia-semana" aria-hidden="true" title={NOMBRES_DIA[i]}>
              {l}
            </span>
          ))}
          {Array.from({ length: semanas * 7 }, (_, i) => {
            const k = new Date(lunes + i * DIA_MS).toISOString().slice(0, 10);
            // Los días de un mes que no está en el título, en el que no queda ninguna hora, se dejan en blanco.
            if (k.slice(0, 7) < p.primero.slice(0, 7) || k.slice(0, 7) > p.ultimo.slice(0, 7)) return <span key={k} aria-hidden="true" />;
            const libre = p.libres.has(k);
            const elegido = p.dia === k;
            return (
              <button
                key={k}
                type="button"
                className={`ag-dia ${libre ? "ag-libre" : ""} ${elegido ? "ag-elegido" : ""}`}
                disabled={!libre}
                aria-pressed={elegido}
                aria-label={`${NOMBRES_DIA[i % 7]} ${Number(k.slice(8))} de ${NOMBRES_MES[Number(k.slice(5, 7)) - 1]}${libre ? "" : ", sin horas"}`}
                onClick={() => p.elegir(k)}
              >
                {Number(k.slice(8))}
              </button>
            );
          })}
        </div>
      </div>
    );
  }
  const hayAntes = `${anio}-${String(mes).padStart(2, "0")}` > p.primero.slice(0, 7);
  const hayDespues = `${anio}-${String(mes).padStart(2, "0")}` < p.ultimo.slice(0, 7);
  return (
    <div className="ag-mes">
      <div className="ag-mes-cabecera">
        <button type="button" className="ag-flecha" onClick={() => mover(-1)} disabled={!hayAntes} aria-label={p.t.mesAnterior}>
          ‹
        </button>
        <span className="ag-mes-nombre" aria-live="polite">
          {NOMBRES_MES[mes - 1]} {anio}
        </span>
        <button type="button" className="ag-flecha" onClick={() => mover(1)} disabled={!hayDespues} aria-label={p.t.mesSiguiente}>
          ›
        </button>
      </div>
      {/* Son botones sueltos dentro de un grupo, no una cuadrícula: un role="grid" promete filas, celdas y moverse con las
          flechas. Cada día dice su día de la semana en su etiqueta, así que las iniciales de arriba son solo dibujo. */}
      <div className="ag-rejilla" role="group" aria-label={`${NOMBRES_MES[mes - 1]} ${anio}`}>
        {INICIALES.map((l, i) => (
          <span key={l} className="ag-dia-semana" aria-hidden="true" title={NOMBRES_DIA[i]}>
            {l}
          </span>
        ))}
        {Array.from({ length: hueco }, (_, i) => (
          <span key={`v${i}`} />
        ))}
        {Array.from({ length: diasDelMes }, (_, i) => {
          const k = clave(i + 1);
          const libre = p.libres.has(k);
          const elegido = p.dia === k;
          return (
            <button
              key={k}
              type="button"
              className={`ag-dia ${libre ? "ag-libre" : ""} ${elegido ? "ag-elegido" : ""}`}
              disabled={!libre}
              aria-pressed={elegido}
              aria-label={`${NOMBRES_DIA[(hueco + i) % 7]} ${i + 1} de ${NOMBRES_MES[mes - 1]}${libre ? "" : ", sin horas"}`}
              onClick={() => p.elegir(k)}
            >
              {i + 1}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function Lista(p: { dia: string; huecos: string[]; zona: string; hora: string | null; elegir: (h: string) => void; seguir: () => void; textoSeguir: string; ocupado: boolean; zonaEvento: string; cambiarZona: (z: string) => void; t: Textos }) {
  const grupos = new Map<ReturnType<typeof franjaDe>, string[]>();
  for (const h of p.huecos) {
    const f = franjaDe(h, p.zona);
    grupos.set(f, [...(grupos.get(f) ?? []), h]);
  }
  const fecha = new Date(`${p.dia}T12:00:00Z`);
  return (
    <div className="ag-horas">
      <p className="ag-horas-dia">{fechaEn(fecha, "UTC")}</p>
      {/* La zona sale del navegador de quien visita. Se lee debajo de la fecha y ahí mismo se cambia. */}
      <label className="ag-zona">
        <span>{p.t.zona}</span>
        <select value={p.zona} onChange={(e) => p.cambiarZona(e.target.value)}>
          {zonasDelSelector(p.zona, p.zonaEvento).map((z) => (
            <option key={z.zona} value={z.zona}>
              {z.nombre}
            </option>
          ))}
        </select>
      </label>
      {(["madrugada", "manana", "tarde", "noche"] as const)
        .filter((f) => grupos.has(f))
        .map((f) => (
          <div key={f} className={`ag-franja ${f === "noche" || f === "madrugada" ? "ag-de-noche" : ""}`}>
            <p className="ag-franja-nombre">
              {p.t.franjas[f]}
              {(f === "noche" || f === "madrugada") && <span className="ag-franja-aviso"> {p.t.nocheAviso}</span>}
            </p>
            <div className="ag-franja-horas">
              {grupos.get(f)!.flatMap((h, i, lista) => {
                const boton = (
                  <button key={h} type="button" className="ag-hora" aria-pressed={p.hora === h} onClick={() => p.elegir(h)}>
                    {horaLocal(h, p.zona)}
                  </button>
                );
                // Las horas van de dos en dos. «Siguiente» ocupa la fila entera justo debajo de la pareja de la hora elegida,
                // así el orden de las horas no se rompe.
                const elegida = p.hora ? lista.indexOf(p.hora) : -1;
                const finDeFila = elegida % 2 === 0 ? Math.min(elegida + 1, lista.length - 1) : elegida;
                if (elegida < 0 || i !== finDeFila) return [boton];
                return [
                  boton,
                  <button key="seguir" type="button" className="ag-boton ag-seguir" onClick={p.seguir} disabled={p.ocupado}>
                    {p.textoSeguir}
                  </button>,
                ];
              })}
            </div>
          </div>
        ))}
    </div>
  );
}

function Campo(p: { id: string; etiqueta: string; ayuda?: string | undefined; error?: string | undefined; children: ReactNode }) {
  return (
    <div className={`ag-campo ${p.error ? "ag-con-error" : ""}`}>
      <label htmlFor={p.id}>{p.etiqueta}</label>
      {p.children}
      {p.error ? (
        <p className="ag-error" role="alert">
          {p.error}
        </p>
      ) : (
        p.ayuda && <p className="ag-ayuda">{p.ayuda}</p>
      )}
    </div>
  );
}

function CampoPregunta(p: { p: Pregunta; valor: string | string[] | undefined; otro: string; error?: string | undefined; cambiar: (v: string | string[]) => void; cambiarOtro: (v: string) => void; t: Textos }) {
  const q = p.p;
  const id = `ag-p-${q.id}`;
  const etiqueta = `${q.texto}${q.obligatoria ? "" : " (opcional)"}`;
  if (q.tipo === "corta" || q.tipo === "larga") {
    return (
      <Campo id={id} etiqueta={etiqueta} ayuda={q.ayuda} error={p.error}>
        {q.tipo === "corta" ? (
          <input id={id} maxLength={LIMITES.respuestaCorta} value={(p.valor as string) ?? ""} onChange={(e) => p.cambiar(e.target.value)} aria-invalid={!!p.error} />
        ) : (
          <textarea id={id} rows={3} maxLength={LIMITES.respuestaLarga} value={(p.valor as string) ?? ""} onChange={(e) => p.cambiar(e.target.value)} aria-invalid={!!p.error} />
        )}
      </Campo>
    );
  }
  const varias = q.tipo === "varias";
  const marcadas = varias ? ((p.valor as string[]) ?? []) : [];
  const opciones = [...q.opciones, ...(q.otro ? ["__otro"] : [])];
  const marcada = (o: string) => (varias ? marcadas.includes(o) : p.valor === o);
  return (
    <fieldset className={`ag-campo ag-opciones ${p.error ? "ag-con-error" : ""}`}>
      <legend>{etiqueta}</legend>
      {q.ayuda && <p className="ag-ayuda">{q.ayuda}</p>}
      {opciones.map((o) => (
        <label key={o} className="ag-opcion">
          <input
            type={varias ? "checkbox" : "radio"}
            name={id}
            checked={marcada(o)}
            onChange={() => {
              if (!varias) p.cambiar(o);
              else p.cambiar(marcadas.includes(o) ? marcadas.filter((x) => x !== o) : [...marcadas, o]);
            }}
          />
          <span>{o === "__otro" ? p.t.otro : o}</span>
        </label>
      ))}
      {q.otro && marcada("__otro") && <input className="ag-otro" aria-label={p.t.otroCual} placeholder={p.t.otroCual} maxLength={LIMITES.respuestaCorta} value={p.otro} onChange={(e) => p.cambiarOtro(e.target.value)} />}
      {p.error && (
        <p className="ag-error" role="alert">
          {p.error}
        </p>
      )}
    </fieldset>
  );
}

function Confirmada(p: { c: Confirmacion; evento: EventoPublico; zona: string; t: Textos; titulo: React.RefObject<HTMLHeadingElement | null>; rutaGestionar: string; api: AgendaApi; cambio: boolean }) {
  const { c, evento, zona, t } = p;
  const r = c.reserva;
  const zonaR = r.zona ?? zona;
  const quien = c.closer?.nombre ?? evento.anfitrion;
  const gestionar = `${p.rutaGestionar.replace(/\/$/, "")}/${encodeURIComponent(c.token)}`;
  const absoluto = typeof window !== "undefined" ? new URL(gestionar, window.location.href).toString() : gestionar;
  const cal = enlacesCalendario({
    titulo: tituloLlamada(evento.nombre, c.closer?.nombre),
    inicio: r.inicio,
    fin: r.fin,
    detalles: [c.enlace_videollamada ? `Videollamada: ${c.enlace_videollamada}` : "", `Cambiar o cancelar: ${absoluto}`].filter(Boolean).join("\n"),
    lugar: c.enlace_videollamada,
  });
  return (
    <div className="ag-tarjeta ag-confirmada">
      <div className="ag-confirmada-dentro">
        <h2 className="ag-titulo" tabIndex={-1} ref={p.titulo}>
          {p.cambio ? t.cambiada : t.confirmada}
        </h2>
        <p className="ag-cuando">
          <strong>{fechaEn(r.inicio, zonaR)}</strong>, de {horaLocal(r.inicio, zonaR)} a {horaLocal(r.fin, zonaR)} (hora de {lugarDeZona(zonaR)})
        </p>
        <p>
          {evento.nombre}
          {quien ? ` · ${t.con(quien)}` : ""}
        </p>
        {evento.confirmacion && (
          <div className="ag-descripcion">
            {evento.confirmacion.split(/\n{2,}/).map((x, i) => (
              <p key={i}>{x}</p>
            ))}
          </div>
        )}
        <p className="ag-ayuda">{t.teLlega(r.email)}</p>
        {c.enlace_videollamada && (
          <a className="ag-boton" href={c.enlace_videollamada} target="_blank" rel="noopener noreferrer">
            {t.entrar}
          </a>
        )}
        <p className="ag-anadir">{t.anadir}</p>
        <div className="ag-calendarios">
          <a className="ag-boton ag-secundario" href={cal.google} target="_blank" rel="noopener noreferrer">
            {t.google}
          </a>
          <a className="ag-boton ag-secundario" href={cal.outlook} target="_blank" rel="noopener noreferrer">
            {t.outlook}
          </a>
          <a className="ag-boton ag-secundario" href={p.api.ics(c.token)}>
            {t.apple}
          </a>
        </div>
        <p className="ag-gestionar">
          <a href={gestionar}>{t.cambiarHora}</a> · <a href={gestionar}>{t.cancelarLlamada}</a>
        </p>
      </div>
    </div>
  );
}
