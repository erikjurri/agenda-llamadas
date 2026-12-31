// Lo que aguanta muchas visitas a la vez sin tumbar a Google ni a la base.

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

  /** Lo más nuevo guardado con una clave que empieza así, si no pasa de `viejo`. Para cuando Google falla al mirarlo en el momento. */
  reciente<T>(prefijo: string, viejo: number): T | null {
    let mejor: { valor: unknown; en: number } | null = null;
    for (const [clave, g] of this.guardado) if (clave.startsWith(prefijo) && this.reloj() - g.en < viejo && (!mejor || g.en >= mejor.en)) mejor = g;
    return (mejor?.valor as T | undefined) ?? null;
  }

  async pedir<T>(clave: string, vida: number, viejo: number, buscar: () => Promise<T>): Promise<T> {
    const ya = this.guardado.get(clave);
    if (ya && this.reloj() - ya.en < vida) return ya.valor as T;
    const camino = this.enCamino.get(clave);
    if (camino) return camino as Promise<T>;
    this.consultas += 1;
    const p = buscar()
      .then((valor) => {
        this.guardado.set(clave, { valor, en: this.reloj() });
        if (this.guardado.size > 500) {
          const primera = this.guardado.keys().next().value;
          if (primera !== undefined) this.guardado.delete(primera);
        }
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
 * La lista de calendarios cambia poco: 5 minutos (y vale la de hasta 1 hora si Google falla). Lo ocupado, 45 segundos
 * (y vale lo de hasta 15 minutos si Google falla). Las reservas de la base se leen siempre, en cada visita. */
export const VIDA_CACHE = { lista: 5 * 60_000, listaVieja: 60 * 60_000, ocupado: 45_000, ocupadoViejo: 15 * 60_000, huecosViejos: 2 * 60_000 };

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
