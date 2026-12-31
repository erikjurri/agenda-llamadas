# 12. Privacidad y seguridad

## Qué se guarda

De cada reserva: nombre, correo, teléfono, zona horaria, respuestas a las preguntas, de dónde vino (`utm_*`), la hora, el estado, el enlace de la videollamada y la respuesta a la invitación de Google. Nada más: ni el navegador ni cookies propias. La IP no se guarda con la reserva; para el tope de llamadas por hora se apunta en un contador aparte, que se borra cuando pasa más de un día.

De cada persona del equipo: nombre, correo, zona, horario, su id de calendario y su enlace de videollamada.

Los correos enviados se guardan 180 días con su estado; después se borran solos.

## Quién puede leer qué

- **La base no deja leer ni escribir nada desde el navegador**: todas las tablas tienen RLS activado y ninguna política, y todas las funciones `agenda_*` son solo para el papel `service_role`. La única excepción es `agenda_pulso`, que se puede leer para el aviso en directo y solo tiene horas y nombres de tablas.
- **La función pública** devuelve las horas libres y lo público del evento. Nunca devuelve nada del equipo ni de otras reservas. `GET /agenda/salud` dice solo si algo falla, con un código por fallo.
- **La página de gestionar** se abre con la clave de la reserva: 32 caracteres al azar (24 bytes), imposibles de adivinar. Quien tiene el enlace del correo ve y cambia esa reserva, nada más.
- **El panel** solo entra con una sesión de Supabase Auth de un correo confirmado que esté en «Quién entra al panel». El papel «closer» solo ve sus llamadas.
- **La cola de correos** solo funciona con su clave (la que crea la base, o `AGENDA_CRON_CLAVE` si la pusiste), que se compara en un tiempo que no depende de dónde difieren las claves.
- **Las claves de Google, de Resend o de Brevo** están solo en los secretos de las funciones. Nunca llegan al navegador.

## Lo que no sale de la agenda

- Al llevar a la página de gracias, la dirección lleva el evento, la hora y la zona, nunca el nombre, el correo ni el teléfono.
- El aviso `agenda:reservada` a la página de fuera (cuando va incrustada) lleva el evento y la hora, sin datos de la persona.
- El enlace del correo para cambiar o cancelar lleva solo la clave.
- La confirmación sale de tu cuenta hacia el correo que escriba quien reserva, que puede ser el de otra persona. Por eso un nombre con un enlace no se acepta, y las direcciones web que lleven el nombre o las respuestas dejan de ser enlaces en lo que recibe.

## Contra el abuso

Topes por conexión y por correo, el campo trampa para robots, la lista de webs que pueden llamar a las funciones (`AGENDA_ORIGENES`) y la comprobación de cada dato en el servidor ([11-escala-y-concurrencia.md](11-escala-y-concurrencia.md#los-topes)). Lo que escribe quien reserva se escapa en los correos y en el panel.

## Derechos de las personas (RGPD)

- **Ver sus datos**: el panel, buscando por su correo.
- **Borrarlos**: Panel › Ajustes › «Borrar los datos de una persona». Borra nombre, correo, teléfono, respuestas y origen de todas sus reservas, y sus correos pendientes. Las llamadas siguen sumando en las cifras, sin nadie detrás. El evento de Google Calendar no se toca: si quedaba alguno por venir, cancela antes la reserva o bórralo en el calendario.
- **Cancelar**: desde su enlace, sin pedírselo a nadie.

## Lo que tienes que poner tú

- **Tu política de privacidad**, con un enlace debajo del botón de confirmar: la propiedad `avisoLegal` de `ReservaLlamada` ([07-incrustar.md](07-incrustar.md#lo-que-admite-reservallamada)). Tiene que decir quién guarda los datos, para qué, cuánto tiempo y que pasan por Supabase, Google y tu proveedor de correo.
- **Los encargados del tratamiento**: Supabase (la base y las funciones), Google (el calendario) y Resend o Brevo (los correos). Los tres ofrecen su contrato de encargado del tratamiento en su web.
- **La región de la base**: al crear el proyecto de Supabase, una región de la UE si tus clientes son de la UE.

Este repositorio no es asesoramiento legal: revisa lo anterior con quien lleve la parte legal de tu negocio.
