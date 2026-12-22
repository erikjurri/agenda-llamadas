// La comprobación de calendarios de cada persona: qué horas tiene abiertas, qué eventos se las tapan y qué avisos le salen.
import type { Comprobacion, PersonaComprobada } from "../../../supabase/functions/_compartido/reservar.ts";
import { fechaEn, horaLocal } from "../../../supabase/functions/_compartido/tiempo.ts";

/** «martes, 8 de diciembre, de 16:00 a 17:00», en la zona de la persona. */
function rato(r: { inicio: string; fin: string }, zona: string): string {
  const dia = fechaEn(r.inicio, zona);
  const hasta = fechaEn(r.fin, zona);
  return `${dia}, de ${horaLocal(r.inicio, zona)} a ${horaLocal(r.fin, zona)}${hasta === dia ? "" : ` del ${hasta}`}`;
}

export function Huecos({ c, persona, zona }: { c: Pick<Comprobacion, "dias" | "nombre_hueco">; persona: PersonaComprobada; zona: string }) {
  const { total_huecos: total, ocupado_en_huecos: tapan, huecos, avisos, ok } = persona;
  if (!ok && total === 0) return null;
  const enPlazo = c.dias === 1 ? "en las próximas 24 horas" : `en los próximos ${c.dias} días`;
  return (
    <div className="agp-huecos">
      <p className="agp-sub">
        {c.nombre_hueco
          ? total === 0
            ? `No tiene ningún evento «${c.nombre_hueco}» marcado como «Libre» ${enPlazo}.`
            : `Tiene ${total} ${total === 1 ? "hueco abierto" : "huecos abiertos"} ${enPlazo}.`
          : total === 0
            ? `Su horario no abre ninguna hora ${enPlazo}.`
            : `Su horario abre ${total} ${total === 1 ? "franja" : "franjas"} ${enPlazo}.`}
      </p>
      {c.nombre_hueco && huecos.length > 0 && (
        <ul className="agp-lista">
          {huecos.map((h) => (
            <li key={h.inicio}>{rato(h, zona)}</li>
          ))}
        </ul>
      )}
      {tapan.length > 0 && (
        <details className="agp-como">
          <summary>Qué hay ocupado dentro de esas horas</summary>
          <p className="agp-ayuda">Google da estos ratos por ocupados y por eso no se ofrecen. Si alguno es un evento que no debería quitar horas, márcalo como «Libre» en Google Calendar.</p>
          <ul className="agp-lista">
            {tapan.map((h) => (
              <li key={h.inicio}>{rato(h, zona)}</li>
            ))}
          </ul>
        </details>
      )}
      {avisos.map((a, i) => (
        <p className="agp-aviso agp-mal" key={i}>
          «{a.titulo}», {fechaEn(a.inicio, zona)}. {a.texto}
        </p>
      ))}
    </div>
  );
}
