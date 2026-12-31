# 2. Instalar

Hay tres caminos. Los tres terminan igual: una página `https://tuweb.com/reservar/<evento>`, un panel en `https://tuweb.com/panel` y las tres funciones en Supabase.

- **A. En tu ordenador, para probarla** (sin cuentas, en dos minutos).
- **B. En un proyecto de Lovable** (Lovable Cloud). Si lo hace Claude Code o el agente de Lovable, que siga [AGENTS.md](../AGENTS.md).
- **C. En un proyecto propio de React con Supabase.**

Si tu web no es de React (WordPress, Webflow, Wix, Framer, Systeme…), instala la agenda con B o C en un proyecto aparte y métela en tu web con dos líneas: [07-incrustar.md](07-incrustar.md).

## A. En tu ordenador

Necesitas Node 20 o más nuevo.

```bash
npm install
npm run local    # terminal 1: la base y las funciones en http://localhost:8787
npm run dev      # terminal 2: la web en http://localhost:5173
```

- Reservar: http://localhost:5173/reservar/llamada
- Panel: http://localhost:5173/panel (entra con `admin@ejemplo.com`, o con `persona1@ejemplo.com` para ver el panel de una persona del equipo)
- Correos enviados: http://localhost:5173/functions/v1/local/correos

La base es Postgres (PGlite, guardada en `.local/datos`) con la misma migración que en Supabase. Google Calendar es de mentira: los eventos y los Meet son inventados. Para probar con tu Google Calendar, copia `.env.example` a `.env` y rellena las tres variables `GOOGLE_*` ([03-google-calendar.md](03-google-calendar.md)). Para empezar de cero, borra la carpeta `.local`.

## B. En un proyecto de Lovable

Lovable Cloud es Supabase por debajo, así que la agenda entra tal cual. Lo más barato en créditos es hacerlo por GitHub (con el proyecto de Lovable conectado a su repositorio) y usar el chat de Lovable solo para lo que GitHub no puede hacer.

1. **Copia los archivos** al repositorio del proyecto:
   - `supabase/migrations/20261204000000_agenda.sql`, `20261206000000_arreglos_revision.sql`, `20261222000000_arreglos_diciembre.sql` y `20261231000000_arreglos_mucha_gente.sql` → `supabase/migrations/`
   - `supabase/functions/_compartido/`, `agenda/`, `agenda-panel/` y `agenda-correos/` → `supabase/functions/`
   - Los tres bloques de `supabase/config.toml` → al final del `supabase/config.toml` del proyecto (no lo sustituyas: el de Lovable lleva el id del proyecto)
   - `src/agenda/` → `src/agenda/`
   - `public/agenda-incrustar.js` → `public/` (solo si vas a incrustarla en otra web)
2. **Conecta la agenda con el cliente de Supabase del proyecto.** En `src/agenda/conexion.ts`, cambia `createClient(...)` por el cliente que ya trae Lovable:
   ```ts
   import { supabase } from "@/integrations/supabase/client";
   ```
   y quita la parte de `LOCAL` (en Lovable no hace falta). El archivo final está en [AGENTS.md](../AGENTS.md#3-la-conexión).
3. **Las rutas.** Añade las tres páginas al enrutador del proyecto ([07-incrustar.md](07-incrustar.md#en-tu-proyecto-de-react)).
4. **Aplica las cuatro migraciones, en orden.** Pide en el chat de Lovable: «Aplica las migraciones supabase/migrations/20261204000000_agenda.sql, supabase/migrations/20261206000000_arreglos_revision.sql, supabase/migrations/20261222000000_arreglos_diciembre.sql y supabase/migrations/20261231000000_arreglos_mucha_gente.sql, en ese orden, tal cual, sin cambiarlas». Lovable te pedirá que las apruebes.
5. **Los secretos**, en Cloud › Secrets (la lista, más abajo).
6. **Google Calendar**: la forma A de [03-google-calendar.md](03-google-calendar.md) (OAuth propio) o el conector de Google Calendar de Lovable (forma B).
7. **La cola de correos**: ejecuta `supabase/cron.sql` (con `TU-PROYECTO` cambiado por el tuyo) desde el chat de Lovable: «Ejecuta este SQL una vez». Mira cada 20 segundos si hay algo que hacer y necesita pg_cron 1.5 o más nuevo.
8. **La primera cuenta del panel**, también por SQL, con tu correo:
   ```sql
   select public.agenda_equipo_guardar('{"email":"tu-correo@tudominio.com","rol":"admin"}'::jsonb);
   ```
   Si ya tienes cuenta en la web con ese correo, queda atada a ella. Si no, se ata la primera vez que entras en `/panel` con ese correo ya confirmado, y desde ahí solo entra esa cuenta. Al resto del equipo lo das de alta desde el panel (Panel › Equipo), que les crea la cuenta en ese momento.
   Antes, deja encendida la confirmación de correo de Supabase Auth, «Confirm email» (en Supabase, Authentication › Sign In / Providers › Email; en Lovable Cloud, pídele a su chat que la deje encendida). Sin ella, cualquiera podría registrarse con el correo de alguien del equipo antes que esa persona y entrar en su lugar.
9. **Publica** el proyecto en Lovable, entra en `/panel` y sigue con [la puesta en marcha](#la-puesta-en-marcha).

## C. En un proyecto propio de React con Supabase

Lo mismo que en B, con la CLI de Supabase:

```bash
supabase link --project-ref TU-PROYECTO
supabase db push --remote --dry-run    # enseña lo que va a aplicar, sin tocar nada
supabase db push --remote --yes        # aplica las cuatro migraciones, en orden
supabase functions deploy agenda --no-verify-jwt --yes
supabase functions deploy agenda-panel --no-verify-jwt --yes
supabase functions deploy agenda-correos --no-verify-jwt --yes
supabase secrets set AGENDA_WEB=https://tuweb.com ... --yes
```

Son las órdenes de la versión 3 de la CLI. Desde ella, `db push` sin `--remote` va a la base de tu ordenador, y `--yes` es el permiso para cambiar tu proyecto cuando la orden la lanza un asistente. Con la versión 2, quita `--remote` y `--yes`.

Después, `supabase/cron.sql` y la primera cuenta del panel en el editor de SQL, y las rutas en tu web. `src/agenda/conexion.ts` lee `VITE_SUPABASE_URL` y `VITE_SUPABASE_PUBLISHABLE_KEY` (o `VITE_SUPABASE_ANON_KEY`).

En Supabase › Authentication › URL Configuration, añade `https://tuweb.com/panel` a las direcciones de vuelta: el panel entra con un enlace al correo y vuelve ahí.

## Los secretos

Van en los secretos de las funciones (Supabase: Project Settings › Edge Functions › Secrets; Lovable: Cloud › Secrets). `SUPABASE_URL` y la clave de servicio ya existen en cualquier proyecto: los proyectos nuevos la dan como `SUPABASE_SECRET_KEYS` (claves `sb_secret_…`) y los antiguos como `SUPABASE_SERVICE_ROLE_KEY`. La agenda usa la nueva si está y, si no, la antigua, sin que pongas nada.

| Secreto | Qué es | ¿Obligatorio? |
|---|---|---|
| `AGENDA_WEB` | La dirección pública de tu web, `https://tuweb.com`. Los enlaces de los correos salen de aquí hasta que la pongas en Panel › Ajustes. | Sí |
| `AGENDA_CRON_CLAVE` | La base crea sola la clave de la cola de correos y `supabase/cron.sql` la lee de ahí. Este secreto solo hace falta si ya lo tenías puesto y tu tarea de pg_cron usa ese valor. | No |
| `AGENDA_ORIGENES` | Las webs que pueden llamar a las funciones, separadas por comas: `https://tuweb.com,https://www.tuweb.com`. Admite un comodín de subdominio, `https://*.lovable.app`, para las vistas previas de Lovable (vale cualquier subdominio, nunca `lovable.app` solo). Vacío: cualquiera. | Recomendado |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN` | Google Calendar con OAuth propio. | Una de las dos formas |
| `GOOGLE_REFRESH_TOKEN_CORREO` | El permiso de enviar por Gmail con el OAuth propio, aparte del permiso del calendario ([05-correos.md](05-correos.md#gmail-con-el-oauth-propio)). Sin él, el correo usa `GOOGLE_REFRESH_TOKEN`. | No |
| `LOVABLE_API_KEY`, `GOOGLE_CALENDAR_API_KEY` | Google Calendar con el conector de Lovable. Los pone Lovable al conectarlo. | Una de las dos formas |
| `CORREO_PROVEEDOR` | `resend`, `brevo`, `gmail` o `consola` (los correos solo se apuntan en el registro). Con el conector «Gmail» de Lovable y sin Resend ni Brevo, se elige Gmail solo. | Sí, salvo con el conector «Gmail» |
| `CORREO_REMITENTE` | `Tu Negocio <agenda@tudominio.com>`, de un dominio verificado en el proveedor. Con Gmail, la dirección de la cuenta o un alias suyo. | Sí, salvo con Gmail |
| `RESEND_API_KEY` o `BREVO_API_KEY` | La clave del proveedor. | Con Resend o Brevo |
| `LOVABLE_API_KEY`, `GOOGLE_MAIL_API_KEY` | Gmail con el conector «Gmail» de Lovable. Los pone Lovable al conectarlo. Con el OAuth propio de Google no hacen falta: bastan `CORREO_PROVEEDOR=gmail`, el cliente de Google y el token sacado con `--gmail` en `GOOGLE_REFRESH_TOKEN_CORREO` ([05-correos.md](05-correos.md)). | Con Gmail, una de las dos formas |
| `AGENDA_FUNCIONES` | La dirección de las funciones si no es la de siempre (`SUPABASE_URL/functions/v1`). | No |

Sin Google, la agenda funciona con los horarios y las reservas, sin eventos ni Meet. Sin proveedor de correo, las reservas se hacen y los correos se quedan en la cola hasta que lo pongas.

## La puesta en marcha

Con todo instalado, en el panel:

1. **Ajustes**: el nombre del negocio, la web, la ruta de reservar (`/reservar`), a qué correo responden las personas y la firma de los correos.
2. **Equipo**: cada persona que atiende llamadas, con su correo, su calendario de Google, su zona y su horario ([10-equipo.md](10-equipo.md)).
3. **Google Calendar**: comprueba que la agenda lee y escribe el calendario de cada persona ([03-google-calendar.md](03-google-calendar.md#comprobar-que-funciona)).
4. **Eventos**: crea el primero, elige quién lo atiende y copia su enlace ([08-eventos.md](08-eventos.md)).
5. **Una reserva de prueba** con un correo tuyo terminado en `+prueba` (`tu-correo+prueba@gmail.com`): recorre todo (evento en Google, Meet, correos) y no suma en las cifras del panel. Lo mismo pasa con cualquier reserva hecha con el correo de alguien del equipo (una persona que atiende o una cuenta del panel): la base la marca de prueba sola. Cancélala desde el enlace del correo para ver también ese correo.
