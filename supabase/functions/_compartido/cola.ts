// La cola: todo lo que la agenda hace sin nadie delante. La llama pg_cron cada pocos segundos si hay algo que hacer (supabase/cron.sql) y la
// propia agenda después de cada reserva. Cada vuelta, una sola a la vez:
//   1. lee lo que se ha tocado en Google Calendar: una llamada movida, borrada o contestada allí cambia también aquí,
//   2. termina lo que quedó a medias con Google (reservar.ts), si Google contesta,
//   3. manda los correos que ya tocan, al ritmo que admite el proveedor y lo urgente primero.
// Y vuelve a empezar hasta que no queda nada o se acaba su tiempo. Al final, si hace diez minutos que nadie ha leído lo ocupado de los días
// que se ofrecen, lo lee y lo deja en la base.
import type { CalendarioPorLeer } from "./base.ts";
import { type Cartero, componer, ErrorCorreo, type NombrePlantilla, NOMBRES_PLANTILLAS, sigueValiendo, tipoDeFallo, variablesDe } from "./correos.ts";
import { ErrorGoogle, type EventoTocado, type GoogleCalendar, PERMISO_RETIRADO, reintentable } from "./google.ts";
import { conPlazo, descripcionDe, type Deps, enlacesDe, filasDeCorreo, type InformePendientes, motivoDe, PLAZO, refrescarOcupado, terminarPendientes } from "./reservar.ts";
import { MINUTO, zonaValida } from "./tiempo.ts";
import type { Closer } from "./tipos.ts";

const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ───────────────────────── Los correos ─────────────────────────

export type InformeCorreos = {
  tomados: number;
  enviados: number;
  saltados: number;
  errores: number;
  /** Los que esperan el enlace de su llamada, que Google todavía no ha dado. */
  esperan: number;
  /** El proveedor no deja mandar más por ahora: todos esperan. */
  parados: "tope" | "permiso" | null;
};

/** Lo que espera una confirmación a que Google dé el enlace de la llamada. Pasado ese rato sale sin él, y el enlace va en otro correo. */
export const ESPERA_ENLACE = { hasta: 10 * MINUTO, cada: 30 };

/** Cuándo salió el último correo de este servidor, para ir al ritmo del proveedor también entre una vuelta y la siguiente. */
let ultimoCorreo = 0;

/**
 * Envía los correos que ya tocan. Devuelve cuántos ha mandado, cuántos ya no valían y cuántos fallaron. `hasta`: el momento (ms) en que
 * deja de mandar; los que ha tomado y no llega a mandar vuelven a la cola sin gastar intento.
 */
export async function enviarCorreos(deps: Deps, cartero: Cartero, lote = 50, hasta = Infinity): Promise<InformeCorreos> {
  const informe: InformeCorreos = { tomados: 0, enviados: 0, saltados: 0, errores: 0, esperan: 0, parados: null };
  const tomados = await deps.base.tomarCorreos(lote);
  informe.tomados = tomados.length;
  let seguidos = 0;
  for (const [i, t] of tomados.entries()) {
    if (Date.now() >= hasta) {
      const resto = tomados.slice(i).map((x) => x.id);
      await deps.base.devolverCorreos(resto, "Se acabó el tiempo de esta vuelta");
      informe.tomados -= resto.length;
      break;
    }
    const ahora = deps.ahora();
    const saltar = async (motivo: string) => {
      await deps.base.resultadoCorreo(t.id, "saltado", motivo);
      informe.saltados += 1;
    };
    // Un correo que falla (una zona mala, un dato raro) se apunta con su error y no frena al resto de la cola.
    try {
      const c = t.contexto;
      const plantilla = t.plantilla as NombrePlantilla;
      if (!c || !NOMBRES_PLANTILLAS.includes(plantilla)) {
        await saltar("La reserva ya no existe");
        continue;
      }
      const datos = t.datos as { inicio_programado?: string | null; closer_programado?: string | null; motivo?: string | null; closer_id?: string | null; antes?: string | null };
      if (!sigueValiendo(plantilla, c.reserva, { ...datos, otra_futura: t.otra_futura }, ahora)) {
        await saltar("La reserva cambió o ya no toca: este correo no vale");
        continue;
      }
      // La confirmación lleva el enlace de la llamada: si Google todavía no lo ha dado, se le espera un rato.
      if ((plantilla === "confirmacion" || plantilla === "cambio") && faltaElEnlace(deps, c) && ahora.getTime() - Date.parse(t.creado_en ?? "") < ESPERA_ENLACE.hasta && Date.parse(c.reserva.inicio) - ahora.getTime() > 45 * MINUTO) {
        await deps.base.devolverCorreos([t.id], "Espera el enlace de la videollamada", ESPERA_ENLACE.cada);
        informe.esperan += 1;
        continue;
      }
      // A la persona del equipo: la que dice el correo (al pasar una llamada a otra, la de antes recibe su aviso).
      let closer = c.closer;
      if (t.para === "closer" && datos.closer_id && datos.closer_id !== c.closer?.id) {
        closer = (await deps.base.rpc("agenda_closer", { id: datos.closer_id })) as Closer | null;
      }
      const para = t.para === "closer" ? closer?.email : c.reserva.email;
      if (!para || para.endsWith("@invalid")) {
        await saltar("Sin correo al que mandarlo");
        continue;
      }
      // Una zona guardada que no existe (a mano en la base) no puede impedir el correo: se usa la del evento.
      const zonaEvento = zonaValida(c.evento.zona) ? c.evento.zona : "Europe/Madrid";
      const sana = (z: string | null | undefined) => (zonaValida(z) ? z : null);
      const evento = { ...c.evento, zona: zonaEvento };
      const reserva = { ...c.reserva, zona: sana(c.reserva.zona) };
      const aQuien = t.para === "closer" ? closer : c.closer;
      const v = variablesDe({
        reserva,
        evento,
        closer: aQuien ? { ...aQuien, zona: sana(aQuien.zona) ?? zonaEvento } : aQuien,
        ajustes: c.ajustes,
        enlaces: enlacesDe(deps, c.ajustes),
        motivo: datos.motivo ?? null,
        antes: datos.antes ?? null,
        ahora,
      });
      if (t.para === "closer" && closer) v["closer"] = closer.nombre;
      const correo = componer(plantilla, v, c.evento.correos, c.evento.color);
      if (!correo) {
        await saltar("Plantilla apagada en este evento");
        continue;
      }
      const falta = ultimoCorreo + (cartero.pausa ?? 0) - Date.now();
      if (cartero.pausa && falta > 0) await dormir(falta);
      try {
        ultimoCorreo = Date.now();
        await cartero.enviar({
          para,
          nombre: t.para === "closer" ? closer?.nombre : c.reserva.nombre,
          asunto: correo.asunto,
          texto: correo.texto,
          html: correo.html,
          responderA: t.para === "persona" ? c.ajustes.responder_a : null,
          clave: t.clave,
        });
        await deps.base.resultadoCorreo(t.id, "enviado");
        informe.enviados += 1;
        // El primero que sale dice que la cuenta deja mandar. Con tres seguidos, el proveedor va bien del todo y los que fallaron antes no esperan
        // a su siguiente intento.
        seguidos += 1;
        if (informe.enviados === 1 || seguidos === 3) await deps.base.apuntarCola({ correo: null, vuelve: seguidos === 3 }).catch(() => undefined);
      } catch (e) {
        const motivo = motivoDe(e);
        const tipo = tipoDeFallo(e);
        if (tipo === "tope" || tipo === "permiso") {
          // No es de este correo: la cuenta no deja mandar ninguno. Vuelven todos a la cola, sin gastar intento, hasta que deje.
          const tras = (e instanceof ErrorCorreo ? e.tras : null) ?? MINUTO;
          await deps.base.apuntarCola({ correo: { tipo, motivo, segundos: Math.ceil(tras / 1000) } });
          await deps.base.devolverCorreos(tomados.slice(i).map((x) => x.id), motivo);
          deps.log(`[agenda] el proveedor no deja mandar más correos (${tipo}): esperan todos`, { motivo, segundos: Math.ceil(tras / 1000) });
          informe.tomados -= tomados.length - i;
          informe.parados = tipo;
          break;
        }
        await deps.base.resultadoCorreo(t.id, "error", motivo, tipo === "pasajero");
        deps.log("[agenda] no se pudo enviar un correo", { correo: t.id, plantilla, motivo });
        informe.errores += 1;
        seguidos = 0;
      }
    } catch (e) {
      const motivo = motivoDe(e);
      await deps.base.resultadoCorreo(t.id, "error", motivo, true).catch(() => undefined);
      deps.log("[agenda] no se pudo preparar un correo", { correo: t.id, plantilla: t.plantilla, motivo });
      informe.errores += 1;
    }
  }
  return informe;
}

/** ¿Va a tener enlace de Google Meet y todavía no lo tiene? */
const faltaElEnlace = (deps: Pick<Deps, "google">, c: { reserva: { meet_url: string | null }; evento: { ubicacion: string }; closer: Pick<Closer, "calendario" | "enlace_propio"> | null }): boolean =>
  !!deps.google && c.evento.ubicacion === "meet" && !c.reserva.meet_url && !!c.closer?.calendario && !c.closer.enlace_propio;

// ───────────────────────── Lo que se toca en Google Calendar ─────────────────────────

export type InformeCalendarios = { leidos: number; fallos: number; movidas: number; canceladas: number; contestadas: number };

/** Si su dueña arrastra una llamada y la suelta donde no era, o la borra y lo deshace, tiene este rato antes de que se avise a nadie. */
const MARGEN_DESHACER = MINUTO;
/** Si desaparecen más llamadas de golpe, parece un accidente (un calendario vaciado): no se cancela ninguna hasta que alguien lo mire. */
const BORRADAS_DE_GOLPE = 10;

/**
 * Lee lo que se ha tocado en el Google Calendar de cada persona del equipo y lo pasa a la agenda, como hace Calendly:
 *   · una llamada que se mueve allí cambia de hora aquí, y quien reservó recibe el correo con la hora nueva;
 *   · una que se borra allí se cancela aquí, y quien reservó recibe el correo para elegir otra hora;
 *   · la respuesta a la invitación («No voy a ir») se guarda en la reserva;
 *   · cualquier otra cita nueva o borrada hace que las páginas abiertas vuelvan a pedir las horas.
 * También dice si Google sigue dejando entrar.
 */
export async function leerCalendarios(deps: Deps, hasta = Infinity): Promise<InformeCalendarios> {
  const informe: InformeCalendarios = { leidos: 0, fallos: 0, movidas: 0, canceladas: 0, contestadas: 0 };
  if (!deps.google?.cambios) return informe;
  for (const c of await deps.base.calendariosPorLeer()) {
    if (Date.now() >= hasta) break;
    const conPrisa = conPlazo(deps, PLAZO.cola);
    const ahora = deps.ahora();
    try {
      const tocados = await conPrisa.google!.cambios!(c.calendario, new Date(c.desde));
      const r = await aplicarCambios(conPrisa, conPrisa.google!, c, tocados, informe);
      await deps.base.calendarioLeido({ calendario: c.calendario, hasta: r.pendiente ? null : ahora.toISOString(), pronto: r.pendiente, cambios: r.cambios, problema: r.problema });
      await deps.base.apuntarCola({ google: null });
      informe.leidos += 1;
    } catch (e) {
      informe.fallos += 1;
      const motivo = motivoDe(e);
      deps.log("[agenda] no se pudo leer un calendario", { motivo });
      if (e instanceof ErrorGoogle && e.razon === PERMISO_RETIRADO) {
        await deps.base.apuntarCola({ google: { tipo: "permiso", motivo } });
        break;
      }
      if (reintentable(e)) await deps.base.apuntarCola({ google: { tipo: "pasajero", motivo } });
      else await deps.base.calendarioLeido({ calendario: c.calendario, problema: `La agenda no puede leer el calendario ${c.calendario}. Hay que volver a compartirlo con «Hacer cambios en eventos».` });
    }
  }
  return informe;
}

async function aplicarCambios(
  deps: Deps,
  google: GoogleCalendar,
  c: CalendarioPorLeer,
  tocados: EventoTocado[],
  informe: InformeCalendarios,
): Promise<{ pendiente: boolean; cambios: boolean; problema: string | null }> {
  const suyas = new Map(c.reservas.map((r) => [r.google_evento_id, r]));
  const salida = { pendiente: false, cambios: tocados.some((t) => !suyas.has(t.id)), problema: null as string | null };
  const reciente = (t: EventoTocado) => t.tocado !== null && deps.ahora().getTime() - t.tocado < MARGEN_DESHACER;
  const borradas = tocados.filter((t) => t.borrado && suyas.has(t.id));
  const deGolpe = borradas.length > BORRADAS_DE_GOLPE;
  if (deGolpe) {
    salida.pendiente = true;
    salida.problema = `Han desaparecido ${borradas.length} llamadas a la vez del calendario ${c.calendario}. La agenda no ha cancelado ninguna ni ha avisado a nadie: cancélalas en el panel si es lo que querías.`;
  }
  for (const t of tocados) {
    const r = suyas.get(t.id);
    if (!r) continue;
    try {
      if (t.borrado) {
        if (deGolpe) continue;
        if (reciente(t)) salida.pendiente = true;
        else if (await cancelarDesdeGoogle(deps, google, c.calendario, r)) {
          informe.canceladas += 1;
          salida.cambios = true;
        }
        continue;
      }
      const respuesta = t.invitados.find((i) => i.email === r.email)?.respuesta;
      if (respuesta && respuesta !== (r.respuesta_google ?? "needsAction")) {
        if (await deps.base.cambiarSi(r.id, { respuesta_google: respuesta }, { si_estado: "reservada", si_evento: t.id })) informe.contestadas += 1;
      }
      // Sin hora es que lo han pasado a «todo el día», y una llamada tiene hora: se queda la que tenía.
      if (t.inicio === null || t.fin === null || t.fin <= t.inicio) continue;
      const igual = t.inicio === Date.parse(r.inicio);
      if (igual && t.fin === Date.parse(r.fin)) continue;
      if (reciente(t)) {
        salida.pendiente = true;
        continue;
      }
      const campos = { inicio: new Date(t.inicio).toISOString(), fin: new Date(t.fin).toISOString() };
      const si = { si_estado: "reservada" as const, si_inicio: r.inicio, si_evento: t.id, forzar: true };
      if (igual) {
        // Más larga o más corta, a la misma hora: cambia lo que ocupa y no hay nada que avisar.
        await deps.base.cambiarSi(r.id, campos, si);
        salida.cambios = true;
        continue;
      }
      // Hacia el pasado no se mueve una llamada. Lo demás se confirma leyendo el evento, por si ha vuelto a cambiar.
      if (t.inicio <= deps.ahora().getTime() || (await google.inicioEvento(c.calendario, t.id)) !== t.inicio) continue;
      const antes = await deps.base.leer({ id: r.id });
      if (!antes) continue;
      const nueva = { ...antes, reserva: { ...antes.reserva, ...campos } };
      // El correo con la hora nueva se guarda con el cambio. La mueve su dueña: a ella no hace falta decírselo.
      const correos = filasDeCorreo(deps, "cambiada", nueva.reserva, null, { antes: { ...antes.reserva, inicio: r.inicio }, marca: `google-${Date.parse(r.inicio)}-${Math.floor(deps.ahora().getTime() / MINUTO)}` });
      if (!(await deps.base.cambiarSi(r.id, campos, si, correos))) continue;
      informe.movidas += 1;
      salida.cambios = true;
      // La descripción del evento dice la hora de la llamada: se rehace, sin avisar otra vez a nadie.
      await google
        .moverEvento(c.calendario, t.id, new Date(t.inicio), new Date(t.fin), nueva.evento.zona, false, descripcionDe(deps, nueva))
        .catch((e: unknown) => deps.log("[agenda] no se pudo rehacer la descripción de un evento movido", { reserva: r.id, e: motivoDe(e) }));
    } catch (e) {
      deps.log("[agenda] no se pudo pasar a la agenda un cambio de Google Calendar", { reserva: r.id, e: motivoDe(e) });
      salida.pendiente = true;
    }
  }
  return salida;
}

/** La llamada ya no está en el calendario de su dueña. Si solo la ha pasado a otro de sus calendarios, sigue en pie. */
async function cancelarDesdeGoogle(deps: Deps, google: GoogleCalendar, calendario: string, r: CalendarioPorLeer["reservas"][number]): Promise<boolean> {
  if ((await google.inicioEvento(calendario, r.google_evento_id)) !== null) return false;
  const si = { si_estado: "reservada" as const, si_inicio: r.inicio, si_evento: r.google_evento_id };
  for (const otro of await google.lista()) {
    if (otro.id === calendario || !/^(owner|writer)/.test(otro.accessRole ?? "")) continue;
    if ((await google.inicioEvento(otro.id, r.google_evento_id)) === null) continue;
    await deps.base.cambiarSi(r.id, { google_calendario: otro.id }, si);
    return false;
  }
  const antes = await deps.base.leer({ id: r.id });
  if (!antes) return false;
  const correos = filasDeCorreo(deps, "cancelada", { ...antes.reserva, estado: "cancelada", cancelada_por: "equipo" }, null);
  return await deps.base.cambiarSi(r.id, { estado: "cancelada", cancelada_por: "equipo", google_evento_id: null, google_calendario: null }, si, correos);
}

// ───────────────────────── La vuelta ─────────────────────────

export type InformeVuelta = InformeCorreos & {
  /** Otra vuelta está en marcha: esta no ha hecho nada. */
  ocupada: boolean;
  pendientes: InformePendientes | null;
  calendarios: InformeCalendarios | null;
};

/**
 * Lo que dura una vuelta como mucho, en segundos. En el plan gratis de Supabase cada copia de la función vive 150 y deja de recibir peticiones a la
 * mitad: una vuelta que empieza justo entonces tiene 75, y en ellos caben estos y lo que tarde lo último que empiece (PLAZO.cola).
 */
export const SEGUNDOS_VUELTA = 50;

/** La parte de ese tiempo que puede gastar Google antes de cada tanda de correos. Aunque no conteste, los recordatorios salen a su hora. */
const PARTE_GOOGLE = 0.4;

const sumar = <T extends object>(a: T | null, b: T | null): T | null => {
  if (!a || !b) return a ?? b;
  const s = { ...a } as Record<string, unknown>;
  for (const [k, v] of Object.entries(b)) s[k] = typeof v === "number" ? ((s[k] as number) ?? 0) + v : (v ?? s[k]);
  return s as T;
};

/** Lo ocupado de los días que se ofrecen, si hace diez minutos que no lo lee nadie. Con visitas ya lo leen ellas. */
async function refrescar(deps: Deps, hasta: number): Promise<void> {
  for (const slug of await deps.base.porLeer()) {
    if (Date.now() >= hasta) return;
    await refrescarOcupado(deps, slug);
  }
}

/** Da una vuelta a la cola. Una sola a la vez: si otra está en marcha, vuelve sin hacer nada. */
export async function darVuelta(deps: Deps, cartero: Cartero | null, o: { segundos?: number; lote?: number } = {}): Promise<InformeVuelta> {
  const segundos = o.segundos ?? SEGUNDOS_VUELTA;
  const nada: InformeCorreos = { tomados: 0, enviados: 0, saltados: 0, errores: 0, esperan: 0, parados: null };
  const quien = crypto.randomUUID();
  // El turno dura algo más que la vuelta: lo que pueda tardar lo último que empiece. Si este servidor se corta, caduca solo.
  if (!(await deps.base.turno(quien, segundos + 25))) return { ...nada, ocupada: true, pendientes: null, calendarios: null };
  const hasta = Date.now() + segundos * 1000;
  const sin = (que: string) => (e: unknown) => {
    deps.log(`[agenda] error en la cola: ${que}`, motivoDe(e));
    return null;
  };
  let correos: InformeCorreos | null = null;
  let pendientes: InformePendientes | null = null;
  let calendarios: InformeCalendarios | null = null;
  try {
    for (;;) {
      // Primero Google: así la confirmación que esperaba el enlace sale en esta misma vuelta. Los calendarios dicen si contesta; si acaba de
      // fallar, lo que quedó a medias espera a que vuelva.
      const google = Math.min(hasta, Date.now() + segundos * 1000 * PARTE_GOOGLE);
      const c = await leerCalendarios(deps, google).catch(sin("los calendarios"));
      const p = c?.fallos && !c.leidos ? null : await terminarPendientes(deps, google).catch(sin("lo que quedó a medias"));
      const m = cartero ? await enviarCorreos(deps, cartero, o.lote ?? 10, hasta) : null;
      pendientes = sumar(pendientes, p);
      calendarios = sumar(calendarios, c);
      correos = sumar(correos, m);
      const hecho = (p?.eventos_borrados ?? 0) + (p?.reservas_retomadas ?? 0) + (m ? m.tomados - m.esperan : 0);
      if (hecho === 0 || Date.now() >= hasta - 1_000) break;
    }
    // Solo si Google acaba de contestar: con Google caído sería esperarle para nada.
    if (calendarios?.leidos && !calendarios.fallos) await refrescar(deps, hasta).catch(sin("lo ocupado de los próximos días"));
  } finally {
    await deps.base.soltarTurno(quien).catch(() => undefined);
  }
  return { ...nada, ...correos, ocupada: false, pendientes, calendarios };
}

/**
 * Pone en marcha la cola desde la propia agenda, sin esperar a pg_cron: después de cada reserva (`ya`), para que la confirmación llegue en
 * segundos, y con cualquier visita si pg_cron lleva un rato sin llamarla. Nunca lanza. Como mucho una vez cada cinco segundos por servidor.
 */
export function empujon(deps: Pick<Deps, "base" | "funciones" | "log">, pedir: (url: string, init: RequestInit) => Promise<Response> = (u, i) => fetch(u, i)): (ya: boolean) => Promise<void> {
  let ultimo = 0;
  let ultimaVisita = 0;
  return async (ya) => {
    const ahora = Date.now();
    if (!deps.funciones || (ya ? ahora - ultimo < 5_000 : ahora - ultimaVisita < 60_000)) return;
    if (ya) ultimo = ahora;
    else ultimaVisita = ahora;
    try {
      // Un momento, para que la reserva y las que llegan con ella ya tengan sus correos en la cola.
      if (ya) await dormir(1_500);
      const { clave } = ((await deps.base.rpc("agenda_cola_llave", { ya })) as { clave?: string | null } | null) ?? {};
      if (!clave) return;
      const corte = new AbortController();
      // La cola sigue aunque se deje de esperar su respuesta (supabase/functions/agenda-correos).
      const reloj = setTimeout(() => corte.abort(), 3_000);
      await pedir(`${deps.funciones}/agenda-correos`, { method: "POST", headers: { "Content-Type": "application/json", "x-agenda-clave": clave }, body: "{}", signal: corte.signal })
        .catch(() => undefined)
        .finally(() => clearTimeout(reloj));
    } catch (e) {
      deps.log("[agenda] no se pudo poner en marcha la cola", motivoDe(e));
    }
  };
}
