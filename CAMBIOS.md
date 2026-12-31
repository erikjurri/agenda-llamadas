# Cambios

## Diciembre de 2026

### Reservas y Google Calendar

- Si Google no deja borrar el evento de una llamada cancelada o movida, se apunta y la cola lo vuelve a intentar.
- Las reservas que se quedaron a medias (el servidor se cortó al crear el evento) se terminan solas, y el mismo envío que llega dos veces no crea otra llamada ni otro aviso.
- Si la reserva tarda, la página la reintenta sola con la misma clave de envío y no anuncia como ocupada la hora que ocupa la propia persona.
- Nuevo ajuste «De dónde salen las horas», apagado de serie: se puede reservar solo dentro de los eventos «Libre» de Google Calendar que tengan el nombre que elijas.

### Correos

- La clave de la cola de correos la crea la base: `supabase/cron.sql` solo pide el nombre de tu proyecto.
- El enlace del primer correo lleva siempre a la llamada que está en pie.
- Nuevo aviso «Cambio de hora» para la persona del equipo, con la hora de antes.
- La llamada se nombra una vez y cada respuesta va debajo de su pregunta.
- El motivo que escribe el equipo al cancelar le llega a la persona.
- «Vino» y «No vino» solo se apuntan en llamadas en pie que ya han empezado, así que un panel abierto hace rato no manda el correo de «No vino» a quien canceló.

### Página de reservar

- Si quedan cinco semanas o menos con horas, el calendario las enseña seguidas aunque cambie el mes. Con más, va mes a mes con sus flechas.
- En el móvil las horas salen debajo del calendario, con la zona horaria debajo de la fecha elegida.
- Las 12:00 salen en «Mañana» y las horas se escriben con am y pm en las zonas de América.
- `datosIniciales` admite nombre, correo, teléfono y respuestas que tu web ya tiene, con un resumen y «Cambiar».

### Panel

- Ficha de cada llamada, con WhatsApp, correo, videollamada y las acciones en la propia ficha.
- Quien atiende ve solo sus cifras y sus llamadas.
- El editor de un evento va en bloques plegables, con «Guardar» a la vista, aviso al salir sin guardar y el cursor en el campo que falta.
- En «Google Calendar» y en «Mi horario» se ve qué horas tiene abiertas cada persona y qué hay ocupado dentro de ellas.
- Las zonas horarias salen con los países primero.

## Cómo actualizar una agenda instalada

1. Trae los cambios con `git pull`. Si copiaste los archivos dentro de otro proyecto, vuelve a copiar `supabase/functions/`, `src/agenda/`, `public/agenda-incrustar.js` y la migración nueva, y conserva tu `src/agenda/conexion.ts`.
2. Aplica la migración `supabase/migrations/20261222000000_arreglos_diciembre.sql` (con `supabase db push --remote`, o pegándola en el editor de SQL). Conserva tus datos y se puede aplicar dos veces.
3. Vuelve a publicar las funciones `agenda`, `agenda-panel` y `agenda-correos`, y publica tu web.

Tu tarea de cada minuto y tu `AGENDA_CRON_CLAVE` siguen valiendo. Si quieres dejar de tener la clave copiada a mano, ejecuta otra vez `supabase/cron.sql`.

Si habías cambiado el texto de algún correo, revisa en Panel › Eventos › Correos cómo queda con las respuestas debajo de cada pregunta.
