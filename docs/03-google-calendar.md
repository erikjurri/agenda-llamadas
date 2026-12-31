# 3. Conectar Google Calendar

La agenda se conecta a **una sola cuenta de Google**, la del negocio (por ejemplo, `agenda@tunegocio.com` o la cuenta de quien dirige). Cada persona del equipo le comparte su calendario a esa cuenta. Con eso, la agenda:

- lee lo que cada persona tiene ocupado (sus citas personales también la bloquean),
- crea el evento de cada llamada **en el calendario de la persona que la atiende**, con su sala de Google Meet,
- invita a quien reserva (Google le manda la invitación y los cambios),
- mueve el evento si la llamada cambia de hora y lo borra si se cancela,
- lee lo que se mueve, se borra o se contesta en Google Calendar y lo pasa a la agenda.

Nadie del equipo tiene que conectar nada en la agenda: solo compartir su calendario.

## Paso 1. Que cada persona comparta su calendario

Cada persona del equipo, en Google Calendar desde el ordenador:

1. Rueda dentada › **Configuración** › en la columna de la izquierda, su calendario (debajo de «Configuración de mis calendarios»).
2. **Compartir con determinadas personas o grupos** › Añadir personas › la cuenta del negocio.
3. Permiso: **Hacer cambios en eventos**. Con «Ver todos los detalles» la agenda lee pero no puede crear la llamada.

La cuenta del negocio recibe un correo con el enlace «Añadir este calendario». Hay que abrirlo con esa cuenta: así el calendario sale en su lista y el panel puede comprobarlo.

Si la persona del equipo es la propia cuenta del negocio, no hace falta compartir nada.

## Paso 2. Conectar la cuenta del negocio

Hay dos formas. Elige una.

### Forma A. OAuth propio (cualquier proyecto)

1. Entra en https://console.cloud.google.com con la cuenta del negocio y crea un proyecto (por ejemplo, «Agenda»).
2. **APIs y servicios › Biblioteca** › busca «Google Calendar API» › Habilitar.
3. **APIs y servicios › Pantalla de consentimiento de OAuth**: tipo «Externo», nombre de la app, tu correo de soporte. En «Usuarios de prueba», añade la cuenta del negocio.
4. **Publica la app** (botón «Publicar app», estado «En producción»). Con la app en «Prueba», Google caduca el permiso a los 7 días y la agenda deja de crear eventos. Al publicarla, Google avisa de que la app no está verificada: para tu propia cuenta no hace falta verificarla.
5. **APIs y servicios › Credenciales › Crear credenciales › ID de cliente de OAuth**, tipo **Aplicación de escritorio**. Copia el ID de cliente y el secreto.
6. En tu ordenador, dentro de este repositorio:
   ```bash
   npm run token-google -- TU_CLIENT_ID TU_CLIENT_SECRET
   ```
   Abre el enlace que sale **con la cuenta del negocio**. Google dirá «Google no ha verificado esta aplicación»: Configuración avanzada › Ir a Agenda › marca el permiso del calendario › Continuar. En la terminal sale `GOOGLE_REFRESH_TOKEN=…`. Este es el permiso del calendario.
7. Guarda los tres secretos en las funciones: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` y `GOOGLE_REFRESH_TOKEN`.
8. Solo si los correos salen por Gmail: habilita también la «Gmail API» en la Biblioteca y saca el segundo permiso, con la misma cuenta:
   ```bash
   npm run token-google -- TU_CLIENT_ID TU_CLIENT_SECRET --gmail
   ```
   Guarda lo que sale, `GOOGLE_REFRESH_TOKEN_CORREO=…`, como otro secreto. Van separados porque Google retira los permisos que incluyen Gmail cuando se cambia la contraseña de la cuenta, y así las llamadas siguen entrando en el calendario mientras vuelves a conectar el correo ([05-correos.md](05-correos.md#gmail-con-el-oauth-propio)).

Cada refresh token da acceso a la cuenta: trátalo como una contraseña. Nunca va en el código ni en GitHub, solo en los secretos.

### Forma B. El conector de Google Calendar de Lovable (proyectos de Lovable Cloud)

En Lovable, conecta Google Calendar desde los conectores del proyecto con la cuenta del negocio. Lovable añade a los secretos `LOVABLE_API_KEY` y `GOOGLE_CALENDAR_API_KEY`, y la agenda los usa sin más cambios: sus peticiones van por la pasarela de conectores de Lovable.

Si están las dos formas, manda la A.

## Lo que se toca en Google Calendar

La cola lee cada calendario del equipo cada 2 minutos si tiene llamadas por venir y cada 30 si no las tiene. Mientras Google falla, los lee cada 2 minutos para saber cuándo ha vuelto.

| En Google Calendar | En la agenda |
|---|---|
| Se mueve la llamada | Cambia de hora y quien reservó recibe el correo «cambio». Vale aunque quede encima de otra llamada: manda el calendario de su dueña. Moverla al pasado o pasarla a «todo el día» no cambia nada. |
| Se alarga o se acorta sin cambiar la hora de inicio | Cambia lo que ocupa, sin avisar a nadie. |
| Se borra la llamada | Se cancela y quien reservó recibe el correo de cancelación, con el enlace para elegir otra hora. |
| Se pasa a otro calendario en el que la cuenta del negocio puede escribir | La llamada sigue en pie. |
| Quien reservó contesta la invitación | Se guarda la respuesta, y si dice que no, el panel enseña «Dice que no puede venir». |

Hay un minuto de margen para deshacer antes de que un cambio pase a la agenda. Si desaparecen más de 10 llamadas a la vez de un calendario, no se cancela ninguna ni se avisa a nadie, y sale un aviso en el panel.

## Comprobar que funciona

Panel › **Google Calendar**. Para cada persona del equipo sale:

- ✔ si la agenda lee su calendario y puede crear eventos en él;
- el error de Google si no (casi siempre, que no lo ha compartido o lo compartió con «Ver todos los detalles»);
- qué calendarios la ocupan.

Debajo, la lista de calendarios que ve la cuenta del negocio con su permiso. Un calendario que sale con «reader» o «freeBusyReader» se puede leer pero no se pueden crear llamadas en él.

## Opciones de cada persona (Panel › Equipo › la persona)

| Campo | Qué hace |
|---|---|
| **Su calendario** | El id de su Google Calendar, casi siempre su correo de Google. Ahí se crean sus llamadas y ahí se mira lo ocupado. Vacío: solo cuenta su horario y sus reservas, y sus llamadas no crean evento. |
| **Otros calendarios que la ocupan** | Más ids de Google (uno por línea) cuyas citas también la ocupan: por ejemplo, el calendario familiar o el de otro trabajo, si se los ha compartido a la cuenta del negocio. |
| **Mirar todos los calendarios de la cuenta conectada** | Solo para la persona dueña de la cuenta conectada: la ocupa cualquier calendario que esa cuenta pueda cambiar, menos los del resto del equipo. Así las llamadas de las demás personas no la bloquean a ella. |
| **Su enlace de videollamada fijo** | Su sala fija de Zoom, Teams o lo que use. Con él, sus llamadas no crean Meet y el evento lleva ese enlace. |

## Lo que hace la agenda con Google, en detalle

- **Lo ocupado** se pide con una sola consulta para todo el equipo (`freeBusy`) y se guarda 45 segundos: cien visitas a la vez hacen una consulta. Cuando una hora se libera, lo guardado deja de valer. Si Google no contesta, vale lo último bueno de hasta 15 minutos, también al reservar. Al reservar, a las personas libres a esa hora se les vuelve a mirar Google en ese momento.
- **El evento** lleva un id sacado del de la reserva: si la red corta y se reintenta, Google no crea dos eventos ni dos Meet.
- **Si Google falla o tarda al crear el evento**, la reserva se queda guardada (quien reserva ve su confirmación) y sale en el panel como «Sin persona asignada», con el error. La cola lo vuelve a intentar con la misma persona, con esperas de 1, 2, 4, 8, 15 y 30 minutos, y después cada 30, hasta la hora de la llamada. Si el fallo era de Google, las termina todas en cuanto vuelve a contestar. Desde el panel también se puede dar a otra persona.
- **Si la sala de Meet todavía no está lista**, la cola recoge el enlace después, y la confirmación lo espera hasta 10 minutos ([05-correos.md](05-correos.md)).
- **Si la cuenta llega a su tope de invitaciones de Google Calendar**, el evento se crea sin invitar y quien reserva recibe el enlace en su correo de confirmación.
- **Al cambiar de hora con la misma persona**, el evento se mueve y conserva su Meet. Con otra persona, se crea en su calendario y se borra el de antes.
- **Las peticiones** esperan 8 segundos como mucho. Si Google falla (5xx) o no contesta, se reintentan dos veces, y si pide ir más despacio (429, o 403 por ritmo), hasta seis, cada vez más tarde. Mientras una persona espera delante de la pantalla hay además un plazo total, y lo que no llega a tiempo lo termina la cola.
- **El token de acceso** se renueva solo y se pide uno para todas las peticiones que llegan a la vez.
- **El título del evento** se cambia en cada evento (Panel › Eventos › el evento › Al reservar › Título en Google Calendar). Admite `{{evento}}` y `{{nombre}}`.
- **La invitación de Google** a quien reserva se puede apagar en cada evento («Google invita a quien reserva»). Apagada, el evento solo está en el calendario de la persona del equipo y quien reserva tiene el enlace en el correo de confirmación.
