# 4. Cómo funciona por dentro

Todo el cálculo está en `supabase/functions/_compartido/`, sin nada de Deno ni de Supabase, así se prueba entero en Node (`pruebas/`).

| Archivo | Qué hace |
|---|---|
| `disponibilidad.ts` | Qué horas se ofrecen y quién está libre en cada una. Cálculo puro. |
| `reservar.ts` | Reservar, cambiar, cancelar, asignar y crear o mover el evento de Google. |
| `google.ts` | Las peticiones a Google Calendar (OAuth propio o la pasarela de Lovable). |
| `correos.ts` | Las diez plantillas, las variables, cuándo sale cada correo y los proveedores. |
| `servidor.ts` | Las tres funciones como `Request → Response`: rutas, topes y permisos. |
| `cola.ts` | La cola: lo que quedó a medias, lo que se toca en Google Calendar y los correos. |
| `base.ts` | La única puerta a la base: llama a las funciones SQL `agenda_*`. |
| `cache.ts` | Lo guardado de Google y el tope por minuto. |
| `tiempo.ts`, `calendario.ts`, `validar.ts`, `paises.ts` | Fechas y zonas, el .ics, las reglas del formulario y los prefijos de teléfono. |

## Qué horas se ofrecen

Una hora se ofrece si **al menos una persona** del evento está libre en ella. Una persona está libre a una hora si se cumplen las cuatro condiciones:

1. **La llamada entera cabe en una de sus franjas.** Su horario va en SU zona: una persona en Bogotá pone «de 9:00 a 13:00» y la agenda lo pasa a la zona del negocio. Una fecha concreta manda sobre la semana, y una fecha sin franjas es «ese día no». Las franjas que se tocan se juntan, así una franja de 22:00 a 24:00 y otra de 00:00 a 02:00 del día siguiente son un solo tramo.
2. **No pisa nada ocupado de su Google Calendar**, con los márgenes del evento (antes y después).
3. **No pisa ninguna de sus reservas**, de este evento o de cualquier otro, con los márgenes de los dos eventos.
4. **No ha llegado a su máximo de llamadas de ese día** (sumando todos los eventos, en su zona).

Además, del evento:

- **La rejilla.** Las horas salen cada `intervalo` minutos desde las 00:00 en la zona del negocio (sin intervalo, cada duración). Tres personas libres a las 18:00 dan una sola «18:00», aunque cada una tenga su horario en su país.
- **La ventana.** Desde ahora más la antelación mínima hasta los días hacia delante (una ventana que se mueve), recortada por «Desde» y «Hasta» si el evento los tiene (por ejemplo, los días de un lanzamiento). Con «Si se llenan, hasta (días)», cuando en esos días caben menos de 6 llamadas más, se abren los siguientes de uno en uno hasta ese número.
- **El máximo del evento por día**, sumando a todo el equipo.
- **Una reserva a la que le falta su evento** porque Google falló ocupa las horas de su persona como cualquier otra. Una que se quedó sin persona (porque se quitó a quien la tenía) resta un sitio en su hora exacta, para no dar más llamadas de las que el equipo puede atender.

La página recibe solo las horas, agrupadas por día en la zona del negocio, y las enseña en la zona de quien reserva. No recibe nada del equipo: ni nombres, ni correos, ni quién está libre.

## A quién le toca cada llamada

Entre las personas libres a esa hora, según el reparto del evento:

- **Al azar**: cada vez una distinta, sin orden.
- **Equilibrado**: la que menos llamadas de este evento tiene por venir; si empatan, al azar.

Después se intenta guardar la reserva con la primera. Si la base dice que esa persona ya tiene una llamada que se pisa (otra reserva se la acaba de quedar), se prueba con la segunda, y así hasta que entra o no queda nadie (y entonces quien reserva ve «Esa hora se acaba de ocupar» y la lista de horas se recarga).

## Reservar, paso a paso

`reservar()` en `reservar.ts`:

1. Lee el evento, su equipo con los horarios, las reservas que ocupan horas y los ajustes, en una sola consulta (`agenda_datos`).
2. Si el mismo envío del formulario ya hizo una reserva (la `clave_envio` que genera la página), devuelve esa misma: un doble clic o la red que reintenta dan una sola reserva.
3. Comprueba los datos campo a campo (nombre, correo, prefijo y número, cada pregunta). Las reglas son las mismas en la página y en el servidor (`validar.ts`). El teléfono se guarda como se marca desde fuera, sin lo que solo se marca dentro de cada país.
4. Calcula quién está libre a esa hora **sin Google**, y solo a esos les mira Google **en ese momento**.
5. Guarda la reserva con la persona elegida, marcada «asignando».
6. Crea el evento en su Google Calendar con su Meet. Si sale bien, la reserva pasa a «asignada» con el enlace del Meet. Si Google falla o tarda, pasa a `sin_closer` con el error, quien reserva ve igualmente su confirmación y la cola termina el evento sola.
7. Si el evento es de «una persona, una llamada», cancela sus otras reservas de ese evento que no han pasado y borra sus eventos.
8. Programa los correos ([05-correos.md](05-correos.md)) y la función pone en marcha la cola.

Sin Google conectado, los pasos 4 y 6 no miran ni crean nada: la reserva es de su persona por horario y queda «asignada».

## Cambiar de hora

Desde el enlace del correo, quien reservó elige una hora nueva. Es una reserva nueva que **libera la de antes en la misma transacción**: si la hora nueva no cabe, la de antes se queda como estaba; si cabe, la de antes pasa a cancelada («cambio de hora») a la vez que entra la nueva. Al calcular la nueva, la hora de antes se trata como libre, así se puede mover media hora una llamada de 45 minutos.

- **Con la misma persona**, el evento de Google se mueve y conserva el Meet. Google avisa a quien reservó del cambio.
- **Con otra**, se crea el evento en el calendario de la nueva y se borra el de antes. La persona de antes recibe «Llamada cancelada» con el motivo «cambio de hora».
- Sale el correo «Tu llamada cambia de hora» y los recordatorios se programan para la hora nueva. Los de la hora de antes ya no salen.

Desde el panel, «Cambiar hora» mueve la misma reserva a cualquier hora (también fuera del horario, para casos especiales) y comprueba solo que la persona no tenga otra llamada que se pise. Si Google no lo apunta en ese momento, el cambio queda guardado y la cola lo termina.

Desde Google Calendar, mover la llamada también la cambia aquí ([03-google-calendar.md](03-google-calendar.md#lo-que-se-toca-en-google-calendar)).

## Cancelar

Desde el enlace del correo (quien reservó, con un motivo opcional), desde el panel o borrando el evento en Google Calendar. La reserva pasa a cancelada, se borra el evento de Google (Google avisa a quien reservó), la hora vuelve a ofrecerse al momento y salen los correos de cancelación. Cancelar dos veces no hace nada la segunda vez. Quien reservó no puede cancelar una llamada que ya empezó.

## Los estados de una reserva

| Campo | Valores |
|---|---|
| `estado` | `reservada`, `cancelada` |
| `asignacion` | `asignando` (un instante, mientras se crea el evento), `asignada`, `sin_closer` (Google falló y la cola lo vuelve a intentar, o se quitó a la persona y alguien la asigna desde el panel) |
| `resultado` | vacío, `asistio`, `no_vino` (lo marca el equipo después de la llamada) |
| `respuesta_google` | vacío, `accepted`, `declined`, `tentative`, `needsAction` (lo que contesta quien reservó a la invitación de Google) |

## El aviso en directo

Los cambios en reservas, eventos, personas, horarios y calendarios de Google dejan una fila en `agenda_pulso`: solo la hora y el nombre de la tabla, sin ningún dato de nadie, y como mucho una cada dos segundos. Lo que solo le interesa al panel va marcado `panel` y las páginas de reservar no lo escuchan. Esa tabla está en Supabase Realtime y es la única que el navegador puede leer. Las páginas abiertas la escuchan y, al llegar una fila, esperan entre 0,3 y 1 segundo al azar, vuelven a pedir las horas y repasan otra vez unos segundos después. Además las piden solas cada 45 segundos si no tienen el aviso en directo y cada 5 minutos si lo tienen (más un rato al azar), y al volver a la pestaña o recuperar la conexión. Con la pestaña tapada no piden nada. Las filas de más de una hora se borran solas. Los ritmos están en `src/agenda/pulso.ts`.

Detalle de la carga, los topes y la concurrencia en [11-escala-y-concurrencia.md](11-escala-y-concurrencia.md).

## La API

La función `agenda` (pública, sin sesión):

| Método y ruta | Qué hace | Respuestas |
|---|---|---|
| `GET /agenda/horas?evento=<slug>` | El evento (lo público) y sus horas libres por día. Con `&r=<clave>`, la hora de la llamada que se va a cambiar sale libre | 200 `{ ok, evento, dias: [{ dia, huecos: [iso] }] }`, 200 `{ ok: false, motivo: "cerrado" }`, 404 |
| `POST /agenda/reservar` | `{ evento, inicio, nombre, email, prefijo, numero, zona, respuestas, clave_envio, origen }` | 200 confirmada, 422 `datos` con `errores` por campo, 409 `ocupada` u `otra_reserva` (el mismo correo reservó otra a la vez y vale la más reciente), 429 `demasiadas` (con `por: "correo"` o `por: "conexion"` y `Retry-After: 3600` si es un tope de una hora) |
| `GET /agenda/gestionar?r=<token>` | La reserva para la página de gestionar | 200, 404 |
| `POST /agenda/cambiar` | `{ r, inicio, zona, clave_envio }` | como reservar, más 409 `no_se_puede_cambiar` |
| `POST /agenda/cancelar` | `{ r, motivo }` | 200, 409, 404 |
| `GET /agenda/ics?r=<token>` | El archivo .ics (cancelada: el .ics que la quita) | `text/calendar` |
| `GET /agenda/salud` | Si algo falla y qué es, sin ningún dato: `{ ok, problemas: [código] }`. Los códigos son `cola`, `correo_permiso`, `correo_tope`, `correos_error`, `google_permiso`, `google`, `calendario` y `sin_evento` | 200 si va todo bien, 503 si no |

La función `agenda-panel` recibe siempre `POST` con `{ accion, ...datos }` y la sesión de Supabase Auth en `Authorization: Bearer`. Las acciones están en `servidorPanel()` de `servidor.ts`.
