// Lo que aguanta muchas visitas a la vez sin tumbar a Google ni a la base.

/** Cómo se lee algo de Google pasando antes por lo guardado. Los tiempos, en milisegundos. */
export type ComoLeer<T> = {
  /** Más nuevo que esto, vale sin preguntar. */
  vida: number;
  /** Lo guardado con otro nombre que empieza así también sirve cuando Google tarda o falla (se leyó con otra versión de la base). */
  prefijo?: string;
  /** Más nuevo que esto, vale si ya lo está preguntando otra visita. `meToca` lo dice cuando esa visita está en otro servidor. */
  siPreguntaOtro?: number;
  meToca?: () => Promise<boolean>;
  /** Si Google tarda más que `paciencia`, no se espera más y vale lo que se leyó hace menos de `viejo`. */
  paciencia?: number;
  viejo?: number;
  /** Si Google falla, vale lo que se leyó hace menos que esto. */
  caido: number;
  /** ¿Sirve lo guardado? Que estén los mismos calendarios. */
  sirve?: (valor: T) => boolean;
  /** Con lo recién leído: dejarlo en la base para los demás servidores. */
  alLeer?: (clave: string, valor: T) => void;
};

/**
 * Lo que se guarda de Google para no preguntarle en cada visita. Con cien personas abriendo la agenda a la vez, una o dos
 * consultas por minuto en lugar de cien. Cada clave vive un tiempo; mientras una consulta está en camino, las demás
 * esperan a esa misma. Si Google falla, vale lo último bueno durante `viejo` milisegundos.
 */
export class CacheAgenda {
  private guardado = new Map<string, { valor: unknown; en: number }>();
  private enCamino = new Map<string, Promise<unknown>>();
  /** Cuántas veces se ha preguntado a Google (para las pruebas de carga). */
  consultas = 0;
  constructor(private reloj: () => number = () => Date.now()) {}

  /** Olvida lo guardado de las claves que empiezan así. Al cancelar o mover una llamada, lo ocupado de Google ya no
   * vale: la siguiente visita vuelve a preguntar y la hora libre sale enseguida. */
  olvidar(prefijo: string): void {
    for (const clave of [...this.guardado.keys()]) if (clave.startsWith(prefijo)) this.guardado.delete(clave);
  }

  /** Lo más nuevo guardado con una clave que empieza así, si no pasa de `viejo`. Para cuando Google falla o tarda en contestar. */
  reciente<T>(prefijo: string, viejo: number): T | null {
    let mejor: { valor: unknown; en: number } | null = null;
    for (const [clave, g] of this.guardado) if (clave.startsWith(prefijo) && this.reloj() - g.en < viejo && (!mejor || g.en >= mejor.en)) mejor = g;
    return (mejor?.valor as T | undefined) ?? null;
  }

  private poner(clave: string, valor: unknown, en: number): void {
    this.guardado.set(clave, { valor, en });
    if (this.guardado.size > 500) {
      const primera = this.guardado.keys().next().value;
      if (primera !== undefined) this.guardado.delete(primera);
    }
  }

  /** Lo que leyó otro servidor y está en la base. No tapa lo que esta copia haya leído después. */
  sembrar(clave: string, valor: unknown, en: number): void {
    const ya = this.guardado.get(clave);
    if (Number.isFinite(en) && (!ya || ya.en < en)) this.poner(clave, valor, en);
  }

  /** Lo que contesta Google o, si no hace falta preguntarle, tarda o falla, lo guardado que sirva. `de_antes` dice por qué no es lo de ahora. */
  async leer<T>(clave: string, como: ComoLeer<T>, buscar: () => Promise<T>): Promise<{ valor: T; de_antes?: string }> {
    const guardado = (edad: number | undefined): T | null => {
      const g = edad === undefined ? null : this.reciente<T>(como.prefijo ?? clave, edad);
      return g !== null && (como.sirve?.(g) ?? true) ? g : null;
    };
    const suyo = this.guardado.get(clave);
    const edad = suyo ? this.reloj() - suyo.en : Infinity;
    if (suyo && edad >= como.vida && edad < (como.siPreguntaOtro ?? 0)) {
      if (this.enCamino.has(clave) || !(await (como.meToca?.() ?? Promise.resolve(true)).catch(() => true))) return { valor: suyo.valor as T };
    }
    const pregunta = this.pedir(clave, como.vida, 0, async () => {
      const valor = await buscar();
      como.alLeer?.(clave, valor);
      return valor;
    });
    try {
      if (!como.paciencia) return { valor: await pregunta };
      let reloj: ReturnType<typeof setTimeout> | undefined;
      const harta = new Promise<null>((r) => (reloj = setTimeout(() => r(null), como.paciencia)));
      const primero = await Promise.race([pregunta.then((valor) => ({ valor })), harta]).finally(() => clearTimeout(reloj));
      if (primero) return primero;
      const antes = guardado(como.viejo);
      if (antes === null) return { valor: await pregunta };
      // Google sigue por detrás, y lo que conteste vale para la visita siguiente.
      pregunta.catch(() => undefined);
      return { valor: antes, de_antes: "tarda en contestar" };
    } catch (e) {
      const antes = guardado(como.caido);
      if (antes === null) throw e;
      return { valor: antes, de_antes: e instanceof Error ? e.message : String(e) };
    }
  }

  async pedir<T>(clave: string, vida: number, viejo: number, buscar: () => Promise<T>): Promise<T> {
    const ya = this.guardado.get(clave);
    if (ya && this.reloj() - ya.en < vida) return ya.valor as T;
    const camino = this.enCamino.get(clave);
    if (camino) return camino as Promise<T>;
    this.consultas += 1;
    const p = buscar()
      .then((valor) => {
        this.poner(clave, valor, this.reloj());
        return valor;
      })
      .catch((e: unknown) => {
        const ultimo = this.guardado.get(clave);
        if (ultimo && this.reloj() - ultimo.en < viejo) return ultimo.valor as T;
        throw e;
      })
      .finally(() => this.enCamino.delete(clave));
    this.enCamino.set(clave, p);
    return p;
  }
}

/** Cuando las horas salen del calendario, sin Google no se puede confirmar ninguna: lo guardado vale solo 2 minutos (huecosViejos).
 * Con el horario del panel, lo ocupado vale 45 segundos en la página y 10 al reservar, y se comparte entre todos los servidores por la base:
 * con cien personas a la vez son unas pocas preguntas a Google en vez de cien. Si Google tarda, la página enseña lo de hasta 15 minutos
 * (ocupadoViejo). Si falla, vale lo último que se sepa del último día (caido), que es mejor que reservar a ciegas. La lista de calendarios
 * cambia poco: 5 minutos. Las reservas de la base se leen siempre, en cada visita. */
export const VIDA_CACHE = { lista: 5 * 60_000, ocupado: 45_000, ocupadoAlReservar: 10_000, ocupadoViejo: 15 * 60_000, caido: 24 * 60 * 60_000, huecosViejos: 2 * 60_000 };

/**
 * Un tope por minuto en la memoria del servidor, sin escribir en la base en cada visita: cuántas veces puede pedir algo
 * una misma clave (la conexión) en 60 segundos. Cada servidor lleva su cuenta; basta para frenar a quien pide sin parar.
 */
export class TopeMinuto {
  private cuentas = new Map<string, { desde: number; n: number }>();
  constructor(
    private tope: number,
    private reloj: () => number = () => Date.now(),
  ) {}
  /** Suma una y dice si todavía cabe. */
  cabe(clave: string): boolean {
    const ahora = this.reloj();
    const c = this.cuentas.get(clave);
    if (!c || ahora - c.desde >= 60_000) {
      if (this.cuentas.size > 5_000) for (const [k, v] of this.cuentas) if (ahora - v.desde >= 60_000) this.cuentas.delete(k);
      this.cuentas.set(clave, { desde: ahora, n: 1 });
      return true;
    }
    c.n += 1;
    return c.n <= this.tope;
  }
}
