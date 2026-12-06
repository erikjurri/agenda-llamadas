# 6. El panel del equipo

El panel está en `https://tuweb.com/panel` (o en la ruta que le des). Se entra con el correo: la persona escribe su correo, le llega un enlace de Supabase Auth y entra. Solo entran los correos de la lista «Quién entra al panel», y solo con el correo confirmado.

## Los dos papeles

| Papel | Qué ve y qué hace |
|---|---|
| **admin** | Todo: reservas de todo el equipo, eventos, equipo y horarios, Google Calendar, ajustes y quién entra al panel. |
| **closer** | Sus llamadas («Mis llamadas»), con las respuestas de cada persona, y su horario («Mi horario»). Marca «Vino» o «No vino» en las suyas. No ve las de los demás ni puede cambiar eventos, personas ni ajustes. |

Para que una persona con papel «closer» vea sus llamadas, su correo de acceso tiene que ser el mismo que su correo en Equipo.

La primera cuenta admin se crea por SQL ([02-instalar.md](02-instalar.md)) y se ata a la primera cuenta que entra con ese correo ya confirmado. Las demás, desde Equipo › **Quién entra al panel**: al darlas de alta se les crea la cuenta sin contraseña y queda atada a su correo, así que nadie más puede registrarse con él. Entran con el enlace por correo; si tu web entra con correo y contraseña, la primera vez ponen la suya con la opción de recuperar la contraseña. Siempre queda al menos una cuenta admin: la última no se puede quitar.

## Las pestañas

**Reservas.** La lista se pone al día sola cuando entra o cambia una reserva. Arriba, cuántas llamadas hay por venir, cuántas están sin persona asignada (si alguna) y cuántos correos han fallado esta semana.

- Filtros: Por venir, Sin persona asignada, Pasadas, Canceladas; por evento; buscar por nombre, correo o teléfono; «Con las de prueba» (las hechas con un correo `+prueba` o con el correo de alguien del equipo).
- Cada reserva se abre y enseña sus respuestas, de dónde vino (`utm_source`, `utm_campaign`…), su enlace de videollamada y el error de Google si lo hubo.
- **Asignar o pasar a otra persona**: crea el evento en el calendario de la nueva y lo borra del de la anterior; avisa a las dos.
- **Cambiar hora**: a cualquier hora, también fuera del horario. Comprueba solo que esa persona no tenga otra llamada que se pise. Mueve el evento de Google y manda el correo «cambio».
- **Cancelar**, con motivo. Borra el evento y manda los correos de cancelación.
- **Vino / No vino**, después de la llamada. «No vino» programa su correo media hora después.
- **Copiar el enlace de gestionar**, para mandárselo a la persona por WhatsApp si no encuentra el correo.

**Eventos.** La lista con el enlace de cada evento para copiarlo, cuántas llamadas tiene por venir, editar, duplicar (la copia sale apagada) y borrar. Un evento con reservas no se borra: se apaga, deja de aceptar reservas y conserva su historial. El editor, en [08-eventos.md](08-eventos.md).

**Equipo.** Las personas que atienden llamadas, con su horario, su calendario y los eventos que atienden ([10-equipo.md](10-equipo.md)), y abajo, quién entra al panel.

**Google Calendar.** Si la agenda lee y escribe el calendario de cada persona, y los calendarios que ve la cuenta conectada ([03-google-calendar.md](03-google-calendar.md#comprobar-que-funciona)).

**Ajustes.**

| Campo | Para qué |
|---|---|
| Nombre del negocio | La firma y los correos (`{{negocio}}`). |
| Tu web | `https://tuweb.com`: de aquí salen los enlaces de los correos. |
| Ruta de la página de reservar | `/reservar` da `https://tuweb.com/reservar/<evento>`. Si la página está en otra ruta (por ejemplo `/agenda`), cámbiala aquí y en tu enrutador. |
| Responder a | El correo al que llegan las respuestas a los correos de la agenda. |
| Firma de los correos | La última línea de cada correo a quien reserva. Admite `{{negocio}}`. |
| Borrar los datos de una persona | Con su correo: borra su nombre, correo, teléfono y respuestas de todas sus reservas, y sus correos pendientes. Las llamadas siguen sumando en las cifras. No se puede deshacer ([12-privacidad-y-seguridad.md](12-privacidad-y-seguridad.md)). |

## Montar el panel en tu web

```tsx
import { PanelAgenda } from "@/agenda";
import { api, pulso } from "@/agenda/conexion";
import "@/agenda/agenda.css";

<PanelAgenda api={api} pulso={pulso} />
```

El panel no trae su propia pantalla de entrada: la pone tu web. La de ejemplo está en `src/app/main.tsx` (un formulario con el correo y `supabase.auth.signInWithOtp`). Si tu web ya tiene su zona privada con Supabase Auth (como un CRM en Lovable), pon el panel dentro: usa la misma sesión.

El panel llama a la función `agenda-panel` con la sesión. Esa función solo acepta sesiones con el correo confirmado, mira ese correo en `agenda_equipo`, comprueba que la cuenta es la que quedó atada a él y decide qué puede hacer cada papel. La base no deja leer ni escribir nada a nadie más: ni con la clave pública ni con una sesión cualquiera.
