# 1. Vista general

La agenda tiene tres partes y una base de datos:

| Parte | Qué es | Dónde está |
|---|---|---|
| La página de reservar | Lo que ve quien reserva: el calendario del mes, las horas libres, el formulario y la confirmación. También la página de cambiar o cancelar, a la que se llega desde el correo. | `src/agenda/ReservaLlamada.tsx`, `src/agenda/GestionarReserva.tsx` |
| El panel del equipo | Las reservas en directo, los eventos, el equipo con sus horarios, los calendarios de Google, los correos y los ajustes. Se entra con el correo. | `src/agenda/panel/` |
| Tres funciones de servidor | `agenda` (pública: horas, reservar, cambiar, cancelar, .ics), `agenda-panel` (con sesión) y `agenda-correos` (la cola: correos, lo que quedó a medias y Google Calendar). Son las únicas que tocan la base y Google. | `supabase/functions/` |
| La base | Quince tablas en Postgres (Supabase) con todas las reglas que no se pueden saltar: ninguna reserva que pise otra llamada de la misma persona, el mismo envío una sola vez, los correos en cola. | `supabase/migrations/` (cuatro migraciones, en orden) |

## El recorrido de una reserva

1. **Quien reserva abre el enlace del evento**, por ejemplo `https://tuweb.com/reservar/diagnostico`. La página pide las horas libres a la función `agenda`.
2. **La función calcula las horas libres**: el horario de cada persona del evento (en su zona), lo que tiene ocupado en su Google Calendar, las reservas que ya tiene (de este evento y de cualquier otro), los márgenes, la antelación mínima y el máximo de llamadas al día. Una hora sale si al menos una persona está libre, y sale una sola vez aunque haya tres libres. Detalle en [04-como-funciona.md](04-como-funciona.md).
3. **Elige día y hora** en su zona horaria (la detecta el navegador y se puede cambiar), escribe nombre, correo, teléfono y las respuestas a las preguntas del evento.
4. **Al confirmar**, la función vuelve a comprobar esa hora con Google en ese momento, elige a una persona libre (al azar o a la que menos llamadas tiene) y guarda la reserva. Si otra persona acaba de quedarse esa hora con la misma persona del equipo, la base lo impide y se prueba con la siguiente.
5. **Se crea el evento en el Google Calendar de esa persona** con su sala de Google Meet y la invitación a quien reserva. Si Google falla o tarda, la reserva se guarda igual y la cola termina el evento sola.
6. **Se programan los correos**: la confirmación, el aviso a la persona del equipo y los recordatorios de 24 horas y de 1 hora antes. La cola los envía a su hora, y la confirmación, a los pocos segundos de reservar.
7. **Las páginas abiertas se enteran en unos segundos** (el «pulso» de Supabase Realtime) y vuelven a pedir las horas: la hora ocupada desaparece de la pantalla de los demás.
8. **Quien reservó puede cambiar o cancelar** desde el enlace del correo, sin cuenta. Al cambiar con la misma persona, el evento de Google se mueve y conserva el mismo Meet.
9. **Lo que se toca en Google Calendar llega a la agenda**: una llamada movida o borrada allí se cambia o se cancela aquí.

## Lo que hace cada pieza que se puede configurar

| Quieres… | Dónde | Documento |
|---|---|---|
| Crear o cambiar un evento (duración, horas, preguntas, después de reservar) | Panel › Eventos | [08-eventos.md](08-eventos.md) |
| Añadir preguntas al formulario | Panel › Eventos › el evento › Formulario | [09-preguntas.md](09-preguntas.md) |
| Añadir a una persona que atiende llamadas y su horario | Panel › Equipo | [10-equipo.md](10-equipo.md) |
| Conectar Google Calendar | Secretos de las funciones | [03-google-calendar.md](03-google-calendar.md) |
| Cambiar los textos de los correos | Panel › Eventos › el evento › Correos | [05-correos.md](05-correos.md) |
| Ponerla en tu web | Tu código | [07-incrustar.md](07-incrustar.md) |
| Dar acceso al panel | Panel › Equipo › Accesos | [06-panel.md](06-panel.md) |

## Lo que cuesta tenerla funcionando

| Servicio | Para qué | Plan gratis |
|---|---|---|
| Supabase (o Lovable Cloud) | La base, las funciones y el aviso en directo | 500 MB de base y 500.000 llamadas a funciones al mes |
| Google Calendar | Leer lo ocupado, crear eventos y Meet | Gratis con cualquier cuenta de Google |
| Resend o Brevo | Mandar los correos | Resend: 3.000 al mes (100 al día). Brevo: 300 al día |

Una reserva gasta unas 6 llamadas a funciones y 4 correos. Con el plan gratis caben de sobra cientos de reservas al mes. Los límites de cada servicio cambian con el tiempo: revísalos en su web antes de lanzar algo grande.
