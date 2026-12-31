# Cambios

## Enero de 2027

### Reservas y Google Calendar

- La llamada que se queda sin evento de Google o sin enlace de Meet la termina la cola sola, con esperas de 1, 2, 4, 8, 15 y 30 minutos, y después cada 30. Cuando Google vuelve a contestar, las termina todas en unos dos minutos.
- Mover, borrar, pasar a otro calendario o contestar la invitación en Google Calendar cambia la agenda.
- Si desaparecen más de 10 llamadas a la vez de un calendario, no se cancela ninguna y sale un aviso en el panel.
- Nuevo campo del evento, «Si se llenan, hasta (días)», vacío de serie: cuando caben menos de 6 llamadas más en los días que se ofrecen, se abren los siguientes.
- Los topes por conexión pasan a 600 consultas de horas y 40 intentos de reserva por minuto, con un máximo nuevo de 30 llamadas nuevas por hora.
- Dos reservas de la misma persona desde dos aparatos en el mismo instante dejan una sola.
- Con «Una llamada por persona», la de antes se cancela si coinciden el correo y, además, el teléfono o el nombre de pila. Escribir el correo de otra persona no le quita su llamada.
- El máximo de llamadas al día se comprueba también dentro de la base, así que no entra ninguna de más aunque reserven muchas personas a la vez.
- Al cambiar de hora salen también las horas que tapaba su propia llamada, y se puede cambiar con el evento apagado.
- Si el servidor se corta justo después de crear el evento de Google, la agenda lo encuentra por el id de la reserva: no lo crea dos veces, y lo borra si la llamada se cancela o pasa a otra persona del equipo.
- Si la plataforma corta una reserva a medias, volver a pulsar el botón da esa misma reserva.

### Correos

- La cola se mira cada 20 segundos, se pone en marcha después de cada reserva, manda primero lo urgente y va al ritmo del proveedor.
- Con un tope de envíos o el permiso retirado esperan todos los correos y no se pierde ninguno. Un fallo pasajero tiene hasta 8 intentos, y si el proveedor vuelve a ir bien antes, salen todos entonces.
- Aunque Google Calendar no conteste, los recordatorios y las confirmaciones salen en cada vuelta de la cola.
- Un nombre con un enlace no se acepta, y una dirección web escrita en el nombre o en las respuestas no le llega como enlace a quien reserva. El equipo la recibe tal cual.
- Correo nuevo, `enlace`: si la confirmación salió sin el enlace de la videollamada, se manda cuando está listo. Son diez correos.
- Los recordatorios dicen el día y el tiempo que falta en el momento en que salen, con las variables nuevas `{{dia}}` y `{{falta}}`.
- El permiso de Gmail puede ir aparte del permiso del calendario, en `GOOGLE_REFRESH_TOKEN_CORREO`.

### Panel y páginas

- El panel enseña arriba lo que le falla a la agenda, y `GET /agenda/salud` responde 200 o 503 para vigilarla desde fuera. Si tu CRM tiene avisos propios, salen con ellos ([docs/13-conectar-con-tu-crm.md](docs/13-conectar-con-tu-crm.md#que-el-panel-avise-si-una-reserva-no-entra-en-el-crm)).
- En las reservas sale «Dice que no puede venir» cuando la persona rechaza la invitación de Google.
- Las páginas de reservar, de gestionar y el panel se refrescan solas.
- El panel no deja mover una llamada a una hora que ya ha pasado.
- Al corregir un campo del formulario se quita su aviso.

### Teléfono

- Vale el de cualquier país: el selector tiene «Otro país», para escribirlo entero con su prefijo, y distingue los países que comparten el +1.
- Se guarda como se marca desde fuera, para que el enlace de WhatsApp y tu CRM lo encuentren: sin el 0 de delante, sin el 044, el 045, el 01 y el 1 de México, sin el 15 de Argentina y sin el prefijo repetido. El enlace de WhatsApp del panel pone el 9 de los móviles de Argentina.
- Si le faltan o le sobran cifras para su país, se dice cuántas tiene que tener.
- `datosIniciales` admite `telefono`, el número entero con su prefijo, en lugar de `prefijo` y `numero`.

### Cómo actualizar

1. Trae los cambios con `git pull`. Si copiaste los archivos dentro de otro proyecto, vuelve a copiar `supabase/functions/`, `src/agenda/`, `public/agenda-incrustar.js` y la migración nueva, y conserva tu `src/agenda/conexion.ts`.
2. Aplica la migración `supabase/migrations/20261231000000_arreglos_mucha_gente.sql` (con `supabase db push --remote`, o pegándola en el editor de SQL). Conserva tus datos y se puede aplicar dos veces. Si todavía no tienes la de diciembre, aplica antes `20261222000000_arreglos_diciembre.sql`.
3. Vuelve a desplegar las funciones `agenda`, `agenda-panel` y `agenda-correos`.
4. Ejecuta otra vez `supabase/cron.sql`, con `TU-PROYECTO` cambiado por el tuyo. Necesita pg_cron 1.5 o más nuevo.
5. Vuelve a publicar tu web.

Tu `GOOGLE_REFRESH_TOKEN` sigue valiendo. Si envías por Gmail y quieres separar los dos permisos, sigue [docs/05-correos.md](docs/05-correos.md#gmail-con-el-oauth-propio). Si habías cambiado el texto de un recordatorio, usa `{{dia}}` y `{{falta}}` en lugar de «Mañana» y «una hora».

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

### Cómo actualizar

1. Trae los cambios con `git pull`. Si copiaste los archivos dentro de otro proyecto, vuelve a copiar `supabase/functions/`, `src/agenda/`, `public/agenda-incrustar.js` y la migración nueva, y conserva tu `src/agenda/conexion.ts`.
2. Aplica la migración `supabase/migrations/20261222000000_arreglos_diciembre.sql` (con `supabase db push --remote`, o pegándola en el editor de SQL). Conserva tus datos y se puede aplicar dos veces.
3. Vuelve a publicar las funciones `agenda`, `agenda-panel` y `agenda-correos`, y publica tu web.

Tu tarea de cada minuto y tu `AGENDA_CRON_CLAVE` siguen valiendo. Si quieres dejar de tener la clave copiada a mano, ejecuta otra vez `supabase/cron.sql`.

Si habías cambiado el texto de algún correo, revisa en Panel › Eventos › Correos cómo queda con las respuestas debajo de cada pregunta.
