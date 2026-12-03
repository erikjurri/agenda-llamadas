# 5. Correos

La agenda manda ocho correos. Cada evento puede cambiar el asunto y el texto de cada uno, o apagarlo, desde Panel › Eventos › el evento › **Correos**, con vista previa.

## Cuáles salen y cuándo

| Correo | Para | Cuándo sale |
|---|---|---|
| `confirmacion` | Quien reserva | Al reservar. Lleva el día y la hora en su zona, con quién es, el enlace de la videollamada, los botones para añadirla a Google Calendar o a Apple y Outlook (.ics) y su enlace para cambiar o cancelar. |
| `cambio` | Quien reserva | Al cambiar la llamada de hora, desde su enlace o desde el panel. |
| `recordatorio_24h` | Quien reserva | 24 horas antes, si reservó con más de un día de margen. |
| `recordatorio_1h` | Quien reserva | 1 hora antes, si reservó con más de una hora y diez minutos de margen. |
| `cancelacion` | Quien reserva | Al cancelar la llamada, la cancele quien la cancele. Lleva el enlace para reservar otra hora. |
| `no_vino` | Quien reserva | 30 minutos después de marcar «No vino» en el panel, si no ha reservado otra llamada de ese evento. |
| `aviso_closer` | La persona del equipo | Cuando le toca una llamada nueva: nombre, correo, teléfono, respuestas y el enlace. |
| `cancelacion_closer` | La persona del equipo | Cuando se cancela una llamada suya o se pasa a otra persona, con el motivo. |

La persona del equipo deja de recibir los suyos si en Panel › Equipo se le quita «Recibe un correo con cada llamada».

Google Calendar manda además su propia invitación a quien reserva, salvo que el evento tenga apagado «Google invita a quien reserva».

## Qué correo ya no sale

Cada correo se comprueba justo antes de enviarlo, con la reserva como está en ese momento:

- Los recordatorios y la confirmación de una llamada cancelada, o que cambió de hora después de programarlos, no salen. Los de la hora nueva sí.
- El aviso a la persona del equipo no sale si la llamada pasó a otra persona antes de enviarlo.
- «No vino» no sale si esa persona ya reservó otra llamada del mismo evento, o si alguien quitó la marca.
- Un correo de una plantilla apagada en ese evento no sale.

En la lista de correos de la base quedan como «saltado», con el motivo.

## Escribir las plantillas

El texto se escribe como se lee: una frase por línea, una línea en blanco entre párrafos y los enlaces con la forma `[texto](dirección)`. Un enlace solo en su línea sale en negrita, como botón.

Las variables van entre llaves dobles: `{{nombre}}`.

- **Una línea con una variable vacía no sale.** «La haces con {{closer}}.» desaparece si la llamada no tiene persona asignada.
- **Con un interrogante, la variable vacía se quita y la línea se queda.** «Tu llamada{{con_closer?}} es mañana» da «Tu llamada con Ana es mañana» o «Tu llamada es mañana».
- Un asunto o un texto vacío vuelve al de serie. «Volver al texto de serie» en el panel hace lo mismo. Los cambios se guardan con el botón «Guardar» del evento.

| Variable | Vale |
|---|---|
| `{{nombre}}` | El nombre de pila de quien reserva: «Ana». |
| `{{nombre_completo}}` | Su nombre como lo escribió: «Ana López». |
| `{{email}}`, `{{telefono}}` | Su correo y su teléfono con el prefijo. |
| `{{evento}}`, `{{anfitrion}}`, `{{negocio}}` | El nombre del evento, quién ofrece la llamada y el nombre del negocio (Ajustes). |
| `{{closer}}`, `{{con_closer}}` | La persona del equipo que la atiende: «Ana» y « con Ana». |
| `{{fecha}}`, `{{hora}}`, `{{hora_fin}}`, `{{zona}}` | «jueves 4 de diciembre», «18:00», «18:45» y «hora de España», en la zona de quien reserva. |
| `{{cuando}}` | «jueves 4 de diciembre, de 18:00 a 18:45 (hora de España)». |
| `{{fecha_closer}}`, `{{hora_closer}}`, `{{cuando_closer}}` | Lo mismo, en la zona de la persona del equipo. |
| `{{lugar}}`, `{{lugar_closer}}` | Cómo se entra: el enlace de la videollamada, «Ana te llamará al…» o la dirección. |
| `{{enlace_videollamada}}` | El enlace del Meet o de la sala fija. |
| `{{enlace_gestion}}` | Su enlace para cambiar de hora o cancelar. |
| `{{enlace_reservar}}` | La página para reservar otra llamada de este evento. |
| `{{enlace_google_calendar}}`, `{{enlace_ics}}` | Añadir la llamada a Google Calendar, o descargarla para Apple, Outlook y otros. |
| `{{respuestas}}` | Sus respuestas a las preguntas, una por línea. |
| `{{motivo}}` | El motivo de la cancelación, si lo dio. |
| `{{firma}}` | La firma de Ajustes. |

El correo sale en dos versiones a la vez, texto y HTML sencillo (párrafos, saltos de línea y enlaces con el color del evento), que se lee igual con las imágenes bloqueadas. Todo lo que escribe quien reserva se escapa en el HTML.

## El proveedor

Los correos salen por **Resend** o por **Brevo**. Los dos tienen plan gratis y piden verificar el dominio desde el que se envía (unos registros DNS que te dan en su panel), para que los correos no acaben en spam.

1. Crea la cuenta, verifica tu dominio y saca la clave de la API.
2. Secretos: `CORREO_PROVEEDOR=resend` (o `brevo`), `CORREO_REMITENTE=Tu Negocio <agenda@tudominio.com>` y `RESEND_API_KEY` (o `BREVO_API_KEY`).
3. En Panel › Ajustes, «Responder a»: el correo al que llegan las respuestas de quien reserva (por ejemplo, el de atención). Sin él, responden al remitente.

Con `CORREO_PROVEEDOR=consola`, los correos no salen: se apuntan en el registro de la función (para probar).

## La cola

Los correos no se envían al reservar: se guardan en `agenda_correos` con su hora de envío y una clave única (`confirmacion:<reserva>`, `recordatorio_24h:<reserva>`…), así nunca se programa dos veces el mismo. Cada minuto, pg_cron llama a la función `agenda-correos` con la cabecera `x-agenda-clave`, y la función:

1. toma hasta 50 correos que ya tocan, marcándolos «enviando» (con `for update skip locked`: dos pasadas a la vez nunca toman el mismo);
2. comprueba si cada uno sigue valiendo, lo rellena con la reserva como está ahora y lo envía;
3. lo marca «enviado», «saltado» o «error».

Un error del proveedor (demasiados envíos, el servicio caído) se reintenta hasta 5 veces, cada vez más tarde: 1, 4, 9 y 16 minutos. Un error del propio correo (dirección que no existe, remitente sin verificar: 400, 401, 403, 404 o 422) no se reintenta. Un correo que se queda «enviando» más de 10 minutos (la función se cortó a medias) se vuelve a tomar. A Resend se le pasa la clave del correo como `Idempotency-Key`, así un reintento nunca manda dos.

Para ponerla en marcha, `supabase/cron.sql` una vez, con tu proyecto y tu `AGENDA_CRON_CLAVE` ([02-instalar.md](02-instalar.md)). Para ver cómo va:

```sql
select estado, count(*) from agenda_correos group by estado;
select plantilla, error, creado_en from agenda_correos where estado = 'error' order by creado_en desc limit 20;
```

El panel enseña arriba cuántos correos han fallado en los últimos 7 días.

Una vez de cada veinte, la cola borra lo viejo: los avisos en directo de más de una hora, los contadores de más de un día y los correos ya resueltos de hace más de 180 días.
