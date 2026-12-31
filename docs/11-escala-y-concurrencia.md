# 11. Muchas reservas a la vez

Un lanzamiento, un anuncio que funciona o una historia con el enlace pueden mandar a cientos de personas a la agenda en pocos minutos. La agenda está hecha para que en ese momento nadie reciba una hora que ya no está libre, ninguna reserva pise otra llamada de la misma persona del equipo y Google no se sature.

## Ninguna reserva pisa otra llamada

La garantía está en la base, porque en Supabase varias copias de la función atienden a la vez y ninguna sabe lo que hacen las demás:

1. **Un índice único** sobre `(closer_id, inicio)` de las reservas vivas: dos reservas de la misma persona a la misma hora exacta no pueden existir.
2. **Un disparador** (`agenda_sin_solape`) que, antes de guardar o mover una reserva, bloquea a esa persona con un candado de transacción (`pg_advisory_xact_lock`) y comprueba que la nueva no pisa ninguna de sus llamadas, con los márgenes de los dos eventos. El candado es por persona: las reservas de personas distintas no se esperan entre sí.

El mismo disparador comprueba, con el candado puesto, el máximo de llamadas al día de la persona y el del evento.

La única excepción es una llamada que su dueña arrastra en su Google Calendar encima de otra: la agenda la guarda como está en el calendario.

Cuando la base rechaza una reserva por eso, la función prueba con la siguiente persona libre a esa hora. Si no queda ninguna, quien reserva ve «Esa hora se acaba de ocupar. Elige otra» y la lista de horas se recarga.

## El mismo envío, una sola reserva

La página genera una clave por cada envío del formulario. La base tiene un índice único sobre esa clave: un doble clic, o la red que reintenta, dan la misma reserva y el mismo evento de Google. El evento de Google lleva además un id sacado de la reserva, así un reintento tampoco crea dos.

## Cambiar de hora sin perder la de antes

Cambiar de hora es una reserva nueva que cancela la de antes **en la misma transacción**: o se hacen los dos cambios o ninguno. Si la hora nueva se acaba de ocupar, la persona conserva su llamada de antes.

## Google no se satura

- **Lo ocupado del equipo** se pide en una sola consulta para todas las personas y se guarda 45 segundos. Mientras una consulta está en camino, las demás visitas la esperan a ella. Cien visitas a la vez hacen una consulta (`pruebas/reservar.test.ts`).
- **Si Google falla o tarda**, vale lo guardado de hasta 15 minutos, y la página sigue funcionando. Lo que no se llega a crear lo termina la cola.
- **Al reservar** se vuelve a preguntar a Google solo por las personas libres a esa hora.
- **Al cancelar o mover** una llamada, lo guardado deja de valer en todas las copias de la función: la hora libre sale enseguida. Una reserva nueva no obliga a volver a preguntar.
- **Las reservas de la base se leen en cada visita**, sin guardar nada: lo que acaba de reservar otra persona siempre cuenta.

## Todas las pantallas, al día

Los cambios en las horas dejan una fila en `agenda_pulso` (solo la hora y el nombre de la tabla), como mucho una cada dos segundos, porque Supabase reparte 100 mensajes por segundo en el plan gratis. Supabase Realtime la manda a todas las páginas abiertas, que esperan entre 0,3 y 1 segundo al azar, vuelven a pedir las horas y repasan unos segundos después. Si el aviso en directo se corta o no caben más páginas en él, cada una las pide sola cada 45 segundos o algo más ([04-como-funciona.md](04-como-funciona.md#el-aviso-en-directo)).

## Los topes

| Tope | Cuánto | Dónde |
|---|---|---|
| Pedir horas | 600 por minuto por conexión | Memoria de la función |
| Intentar reservar o cambiar | 40 por minuto por conexión | Memoria de la función |
| Llamadas nuevas | 30 por hora por conexión | Base (vale para todas las copias de la función) |
| Reservas por correo | 8 por hora por correo | Base (vale para todas las copias de la función) |
| Robots | El campo trampa `web_site`, invisible para las personas | Formulario |

Se cambian en `servidorPublico(deps, { topeHoras, topeReservas, topeCorreoHora, topeConexionHora })`. Una petición que se pasa recibe 429 con `Retry-After`, y la página dice qué tope ha sido. Los topes por conexión son altos porque en el móvil muchas personas salen a internet con la misma.

## Lo que dicen las pruebas

`pruebas/carga.test.ts`, contra Postgres (PGlite) con las migraciones:

- **50 personas piden la misma hora a la vez con 3 en el equipo**: entran 3, una por persona del equipo; las otras 47 ven «ocupada»; 3 eventos en Google; ningún solape.
- **200 personas reservan a la vez repartidas por la semana con 2 en el equipo**: ningún error, ningún solape, cada reserva confirmada con su evento, y después ninguna hora llena se vuelve a ofrecer.
- **El mismo envío 20 veces a la vez**: una reserva y un evento.
- **La base rechaza por sí sola** dos llamadas que se pisan de la misma persona (misma hora, 15 minutos de solape, o dentro del margen), aunque lleguen sin pasar por la función.

PGlite ejecuta las consultas de una en una, así que estas pruebas comprueban la lógica de reparto y reintento. En Supabase, con transacciones en paralelo, la garantía la dan el índice único y el candado del disparador, que la última prueba ejercita directamente.

## Cuánto aguanta

La función pública hace unas tres consultas a la base por visita y una a Google cada 45 segundos para todo el equipo. En el plan gratis de Supabase, el límite lo marcan las llamadas a funciones al mes y las conexiones a la base. Antes de un lanzamiento grande, revisa los límites de tu plan de Supabase y la cuota de Google Calendar API, que es por proyecto de Google Cloud y se ve en su consola.
