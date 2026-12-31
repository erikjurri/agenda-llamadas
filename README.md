# Agenda de llamadas

Una agenda para reservar llamadas dentro de tu web, como Calendly, gratis y conectada a Google Calendar. Varios eventos, varias personas que atienden, preguntas, correos con plantilla, cambiar y cancelar desde el correo, y un panel para el equipo. Se instala en cualquier proyecto de React con Supabase (también en Lovable) y se mete en cualquier otra web con dos líneas.

## Lo que hace

- **Varios eventos**, cada uno con su enlace (`/reservar/diagnostico`, `/reservar/mentoria`), su duración, sus horas, sus preguntas, sus correos y su color.
- **Varias personas por evento.** Cada persona pone su horario en su zona horaria. Una hora se ofrece si al menos una está libre, y cada llamada va a una de las libres, al azar o a quien menos tiene.
- **Google Calendar.** Lee lo que cada persona tiene ocupado, crea el evento con su sala de Google Meet en el calendario de quien atiende la llamada e invita a quien reserva. Si la llamada cambia de hora, el evento se mueve y conserva el Meet. Y lo que se mueve, se borra o se contesta en Google Calendar cambia también en la agenda.
- **Diez correos con plantilla editable** en cada evento: confirmación, cambio de hora, el enlace de la videollamada cuando Google tarda en darlo, recordatorios de 24 horas y de 1 hora, cancelación, «no vino», y los avisos de llamada nueva, de cambio de hora y de cancelación a la persona del equipo.
- **Cambiar y cancelar sin cuenta**, desde el enlace del correo.
- **Horas desde tu calendario**, si lo prefieres al horario del panel: un ajuste, apagado de serie, para reservar solo dentro de los eventos «Libre» con el nombre que elijas.
- **Si algo falla a mitad**, la agenda reintenta: el envío del formulario, el evento de Google y su Meet, los correos, los eventos por borrar y las reservas que se quedaron sin terminar. Lo que sigue fallando sale en el panel y en `GET /agenda/salud`.
- **Si los días se llenan**, se abren los siguientes hasta el número que pongas (apagado de serie).
- **En la zona horaria de quien reserva**, detectada por el navegador y con selector. Las horas de noche y de madrugada se ven a simple vista.
- **Preguntas** de cuatro tipos (corta, párrafo, elegir una, marcar varias), con «Otro» y obligatorias.
- **Panel del equipo**: reservas en directo, asignar a otra persona, cambiar de hora, cancelar, marcar «Vino» o «No vino», eventos, equipo con horarios, comprobación de los calendarios, correos y ajustes. Dos papeles: admin y closer (solo sus llamadas y su horario).
- **En directo**: si alguien reserva una hora, desaparece de las demás pantallas abiertas en unos segundos.
- **Muchas reservas a la vez**: la base no deja que una reserva pise otra llamada de la misma persona. Solo puede pasar si su dueña la arrastra así en su Google Calendar. Probado con 50 personas pidiendo la misma hora y 200 reservando a la vez.
- **Origen de cada reserva**: guarda los `utm_*` del enlace y avisa a tu web para el píxel de Meta o Google Analytics.

## Pruébala en tu ordenador

Con Node 20 o más nuevo, sin cuentas ni claves:

```bash
npm install
npm run local    # terminal 1: la base y las funciones
npm run dev      # terminal 2: la web
```

- Reservar: http://localhost:5173/reservar/llamada
- Panel: http://localhost:5173/panel (entra con `admin@ejemplo.com`)
- Los correos que se habrían enviado: http://localhost:5173/functions/v1/local/correos

## Ponerla en tu web

| Tu web | Cómo |
|---|---|
| Un proyecto de Lovable | [AGENTS.md](AGENTS.md) es el paso a paso para que lo haga Claude Code o el agente de Lovable. Sustituye también un Calendly que ya esté puesto. |
| Un proyecto propio de React con Supabase | [docs/02-instalar.md](docs/02-instalar.md) |
| WordPress, Webflow, Wix, Framer, Systeme… | Instálala en un proyecto de React aparte y pega dos líneas en tu web: [docs/07-incrustar.md](docs/07-incrustar.md#3-en-cualquier-otra-web-wordpress-webflow-wix-framer-systeme) |

Lo que hace falta: un proyecto de Supabase o Lovable Cloud (plan gratis), una cuenta de Google para el calendario y una cuenta de Resend o Brevo para los correos (las dos con plan gratis).

## Documentación

1. [Vista general](docs/01-vista-general.md): las piezas y el recorrido de una reserva.
2. [Instalar](docs/02-instalar.md): en tu ordenador, en Lovable o en tu proyecto, y los secretos.
3. [Google Calendar](docs/03-google-calendar.md): compartir los calendarios y conectar la cuenta.
4. [Cómo funciona por dentro](docs/04-como-funciona.md): las horas, el reparto, reservar, cambiar, cancelar y la API.
5. [Correos](docs/05-correos.md): cuáles salen, las plantillas, las variables y la cola.
6. [El panel](docs/06-panel.md): los papeles y cada pestaña.
7. [Ponerla en tu web](docs/07-incrustar.md): el enlace, React, otras webs y el aspecto.
8. [Eventos](docs/08-eventos.md): cada campo del editor.
9. [Preguntas](docs/09-preguntas.md): los tipos y dónde salen las respuestas.
10. [El equipo](docs/10-equipo.md): las personas, sus horarios y el reparto.
11. [Muchas reservas a la vez](docs/11-escala-y-concurrencia.md): por qué nunca se pisan dos llamadas y cómo no se satura Google.
12. [Privacidad y seguridad](docs/12-privacidad-y-seguridad.md): qué se guarda, quién lo ve y los derechos de las personas.
13. [Conectarla con tu CRM](docs/13-conectar-con-tu-crm.md): que cada reserva, cambio y cancelación llegue a la ficha de la persona.

## Cómo está hecho

```
supabase/
  migrations/…_agenda.sql    la base: tablas, reglas, funciones SQL y permisos
  functions/_compartido/     el cálculo y el servidor, sin dependencias (se prueba en Node)
  functions/agenda/          la función pública
  functions/agenda-panel/    la función del panel (con sesión)
  functions/agenda-correos/  la cola: correos, lo que quedó a medias y Google Calendar
  cron.sql                   la tarea de pg_cron, cada 20 segundos
src/agenda/                  los componentes de React: reservar, gestionar y el panel
src/app/                     la web de ejemplo
public/agenda-incrustar.js   para meter la agenda en otras webs
scripts/local.ts             la agenda entera en tu ordenador (PGlite)
scripts/token-google.mjs     saca los permisos de Google Calendar y de Gmail
pruebas/                     280 pruebas, contra Postgres (PGlite) las del servidor
```

## Pruebas

```bash
npm test           # las pruebas
npm run comprobar  # tipos, pruebas y compilación
```

Los cambios de cada versión y cómo actualizar, en [CAMBIOS.md](CAMBIOS.md).

Cubren las horas (zonas horarias, cambios de hora, franjas que cruzan la medianoche, márgenes, máximos), el reparto, reservar, cambiar y cancelar, Google que falla, lo que se toca en Google Calendar, la carga (50 personas a la misma hora, 200 a la vez, el mismo envío 20 veces), la API con sus topes y permisos, y la cola con sus reintentos y los topes de los proveedores.

## Licencia

MIT: úsala, cámbiala y véndela en tus proyectos y en los de tus clientes.
