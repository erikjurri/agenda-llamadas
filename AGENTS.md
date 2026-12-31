# Implementar la agenda en un proyecto: instrucciones para el agente

Estas instrucciones son para el agente que monta la agenda en una web que ya existe (Claude Code, el agente de Lovable, Cursor…). Sirven para un proyecto de React con Supabase, con Lovable Cloud como caso principal, y para sustituir un Calendly que ya esté puesto.

El resultado: la página de reservar en `https://<web>/reservar/<evento>` (o dentro de la página que la persona diga), la de cambiar o cancelar en `/reservar/gestionar/<clave>`, el panel en `/panel`, las tres funciones desplegadas, la cola de correos en marcha y una reserva de prueba que ha recorrido todo.

## 0. Antes de tocar nada

1. Lee `README.md`, `docs/02-instalar.md` y `docs/07-incrustar.md`.
2. Mira el proyecto de destino:
   - El marco y su enrutador, que decide cómo se hacen las rutas del paso 4: si existe `src/routes/` con `src/routeTree.gen.ts` (lo habitual en los proyectos nuevos de Lovable), es TanStack Start; si `package.json` lleva `react-router-dom`, es React Router. Mira también si tiene el alias `@/` hacia `src/` y qué `tsconfig` compila `src/`.
   - Supabase: en Lovable Cloud existen `src/integrations/supabase/client.ts`, `supabase/config.toml` y `.env` con `VITE_SUPABASE_URL` y `VITE_SUPABASE_PUBLISHABLE_KEY`.
   - La zona privada: si ya tiene Supabase Auth y un CRM o un panel, el panel de la agenda puede ir dentro.
   - El Calendly que hay ahora: busca `calendly` en `src/` y en `index.html` (paso 5).
3. Reúne lo que necesitas de la persona y pregúntalo todo junto en un solo mensaje si falta:
   - los eventos: nombre, duración y si alguno tiene preguntas;
   - quién atiende las llamadas: nombre, correo, su Google Calendar, su zona horaria y su horario;
   - el correo con el que entrará al panel;
   - la cuenta de Google del negocio que se conectará (docs/03);
   - el dominio desde el que saldrán los correos y si usa Resend o Brevo;
   - la dirección pública de la web.

No inventes ninguno de esos datos. Si algo falta y no bloquea el código, sigue y déjalo apuntado al final.

## 1. Copiar los archivos

| De este repositorio | Al proyecto | Nota |
|---|---|---|
| `supabase/migrations/20261204000000_agenda.sql`, `20261206000000_arreglos_revision.sql`, `20261222000000_arreglos_diciembre.sql` y `20261231000000_arreglos_mucha_gente.sql` | `supabase/migrations/` | Tal cual, las cuatro. Si el proyecto tiene migraciones con fecha posterior, cámbiales el número del nombre por uno posterior a la última, sin cambiar su orden: primero la de la agenda, después la de la revisión, luego la de diciembre y al final la de los días de mucha gente. |
| `supabase/functions/_compartido/` | `supabase/functions/_compartido/` | Las carpetas que empiezan por `_` no se despliegan como función. |
| `supabase/functions/agenda/`, `agenda-panel/`, `agenda-correos/` | `supabase/functions/` | |
| Los tres bloques de `supabase/config.toml` | Al final del `supabase/config.toml` del proyecto | No sustituyas el archivo: el del proyecto lleva su `project_id`. |
| `src/agenda/` | `src/agenda/` | |
| `public/agenda-incrustar.js` | `public/` | Solo si la agenda se va a meter también en otra web. |

No copies `src/app/`, `scripts/`, `pruebas/`, `index.html`, `vite.config.ts` ni `package.json`: son la web de ejemplo y las herramientas de este repositorio.

La agenda solo necesita `@supabase/supabase-js` 2, React 18 o 19 y TypeScript; un proyecto de Lovable ya los tiene.

## 2. TypeScript

Los archivos importan con la extensión (`./api.ts`), como pide Deno en las funciones. Si al compilar sale «An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled», añade en el `tsconfig` que compila `src/` (en Lovable, `tsconfig.app.json`):

```json
"allowImportingTsExtensions": true,
"noEmit": true
```

`src/agenda/` importa tipos y funciones de `supabase/functions/_compartido/`. Es código sin dependencias y funciona igual en el navegador.

Los `tsconfig` de los proyectos de Lovable son estrictos (`strict`, `exactOptionalPropertyTypes`, `noPropertyAccessFromIndexSignature`, `noImplicitReturns`). `src/agenda/` y los archivos de `supabase/functions/_compartido/` que importa compilan con todo eso, así que no hace falta aflojar el `tsconfig`: si sale un error dentro de esos archivos, es un fallo de la copia. Para comprobarlo: `npx tsc --noEmit -p tsconfig.app.json` (o el `tsconfig` que incluya `src/`). Las funciones de Deno (`agenda`, `agenda-panel`, `agenda-correos`) quedan fuera de esa comprobación.

## 3. La conexión

`src/agenda/conexion.ts` crea su propio cliente de Supabase. En un proyecto que ya tiene el suyo (Lovable), cambia el archivo entero por este, para que el panel use la misma sesión que el resto de la web:

```ts
// La conexión de la agenda con el proyecto: la api y el aviso en directo.
import { supabase } from "@/integrations/supabase/client";
import { crearApi } from "./api.ts";
import type { FuentePulso } from "./pulso.ts";

const URL_SUPABASE = import.meta.env["VITE_SUPABASE_URL"] as string;
const CLAVE_PUBLICA = import.meta.env["VITE_SUPABASE_PUBLISHABLE_KEY"] as string;

export { supabase };
export const api = crearApi({
  funciones: `${URL_SUPABASE}/functions/v1`,
  claveAnon: CLAVE_PUBLICA,
  sesion: async () => (await supabase.auth.getSession()).data.session?.access_token ?? null,
});
export const pulso: FuentePulso = { supabase };
export const esLocal = false;
```

## 4. Las rutas

Tres rutas, con el enrutador que encontraste en el paso 0. Importa el CSS en cada una: `import "@/agenda/agenda.css";`.

- **TanStack Start** (hay `src/routes/`): crea `src/routes/reservar.$evento.tsx`, `src/routes/reservar.gestionar.$token.tsx` y `src/routes/panel.tsx`, con el código listo de `docs/07-incrustar.md#en-tanstack-start-el-proyecto-que-crea-lovable-hoy`. No toques `src/routeTree.gen.ts`: se regenera solo.
- **React Router**: con `<Route>`, y la de gestionar antes que la de reservar. Ejemplo en `docs/07-incrustar.md#2-en-tu-proyecto-de-react`.

Las tres hacen lo mismo:

- `/reservar/:evento` → `<ReservaLlamada api={api} pulso={pulso} evento={evento} incrustada={?incrustada} />`
- `/reservar/gestionar/:token` → `<GestionarReserva api={api} pulso={pulso} token={token} />`
- `/panel` → `<PanelAgenda api={api} pulso={pulso} />` detrás de una entrada con Supabase Auth. Si el proyecto ya tiene zona privada, ponlo dentro como una pestaña más; si no, usa la entrada de `src/app/main.tsx` (correo y enlace mágico con `signInWithOtp`, volviendo a `/panel`).

Si la persona quiere la agenda dentro de una página que ya existe (por ejemplo, debajo de la VSL de una landing), pon `<ReservaLlamada … evento="<evento>" />` en una sección con `id="agenda"` y haz que los botones de esa página lleven a `#agenda`. La ruta `/reservar/:evento` hace falta igualmente: los correos enlazan a ella para reservar otra hora.

Si la ruta de reservar no es `/reservar`, ponla también en Panel › Ajustes › Ruta de la página de reservar, y la de gestionar tiene que ser esa ruta más `/gestionar/:token`.

## 5. Sustituir Calendly

Busca `calendly` en `src/` e `index.html`. Lo habitual y su cambio:

| Lo que hay | Qué va en su lugar |
|---|---|
| `<InlineWidget url="https://calendly.com/…" />` (paquete `react-calendly`) | `<ReservaLlamada api={api} pulso={pulso} evento="<evento>" />` |
| `<div class="calendly-inline-widget" data-url="…">` y el script `assets.calendly.com/assets/external/widget.js` | El mismo componente. Quita el script y su CSS. |
| `PopupButton`, `PopupModal`, `Calendly.initPopupWidget(…)` | Un botón o enlace a `#agenda` (si la agenda está en la página) o a `/reservar/<evento>`. |
| Enlaces `https://calendly.com/…` | `/reservar/<evento>`. |
| Un `window.addEventListener("message", …)` que escucha `calendly.event_scheduled` (para el píxel o la analítica) | La propiedad `alConfirmar` de `ReservaLlamada`, que se llama al confirmar. |
| `prefill` de nombre y correo | La propiedad `datosIniciales={{ nombre, email }}`. |
| La redirección de Calendly a una página de gracias | Panel › Eventos › el evento › Al reservar › «Llevar a otra página al reservar». |
| `utm` en la URL de Calendly | Nada: la agenda lee los `utm_*` de la dirección de la página y los guarda con la reserva. |

Cuando ya no quede ninguna referencia, quita `react-calendly` de `package.json` si estaba.

Las preguntas que tenía el Calendly, su duración, su antelación y sus correos se rehacen en el panel (paso 7): apúntalos antes de quitarlo.

## 6. La base, los secretos y la cola

1. **Las migraciones.** En Lovable Cloud las aplica Lovable: en su chat, «Aplica las migraciones supabase/migrations/<agenda>.sql, supabase/migrations/<arreglos_revision>.sql, supabase/migrations/<arreglos_diciembre>.sql y supabase/migrations/<arreglos_mucha_gente>.sql, en ese orden, tal cual, sin cambiarlas» y la persona las aprueba. Con la CLI de Supabase (versión 3), `supabase db push --remote --dry-run`, enséñale a la persona lo que va a aplicar y, con su sí, `supabase db push --remote --yes`. Cada una se puede aplicar dos veces sin romper nada.
2. **Las funciones.** Lovable despliega `supabase/functions/` al sincronizar. Si no salen en Cloud › Edge Functions, en su chat: «Despliega las funciones agenda, agenda-panel y agenda-correos». Con la CLI, `supabase functions deploy <nombre> --no-verify-jwt --yes`.
3. **Los secretos.** La lista está en `docs/02-instalar.md#los-secretos`. Los pone la persona (en Lovable, Cloud › Secrets): dile cuáles y de dónde sale cada uno, y nunca los escribas tú en el código ni en un archivo del repositorio. Si los correos salen por Gmail, el permiso de enviar va aparte del permiso del calendario, en `GOOGLE_REFRESH_TOKEN_CORREO`: así, si uno se retira, el otro sigue. `AGENDA_CRON_CLAVE` ya no hace falta en una instalación nueva: la clave de la cola la crea la base.
4. **La cola de correos.** `supabase/cron.sql` con `TU-PROYECTO` (lo que va antes de `.supabase.co` en `VITE_SUPABASE_URL`). Mira cada 20 segundos si hay algo que hacer y necesita pg_cron 1.5 o más nuevo. La clave no se copia: la tarea la lee de la base. En Lovable, por su chat: «Ejecuta este SQL una vez».
5. **La primera cuenta del panel**, con el correo que dio la persona, por la función y nunca con un `insert` directo:
   ```sql
   select public.agenda_equipo_guardar('{"email":"<su correo>","rol":"admin"}'::jsonb);
   ```
   Si ya tiene cuenta con ese correo, queda atada a ella; si no, se ata la primera vez que entra en `/panel` con el correo confirmado. Comprueba con ella que la confirmación de correo de Supabase Auth («Confirm email») está encendida: sin ella, otra persona podría registrarse antes con ese correo y quedarse la cuenta. El resto del equipo se da de alta desde el panel.
6. **Supabase Auth**: la dirección `https://<web>/panel` en las direcciones de vuelta permitidas (en Supabase, Authentication › URL Configuration; en Lovable, los ajustes de autenticación de Cloud).

## 7. Google Calendar, el equipo y los eventos

`docs/03-google-calendar.md`: cada persona del equipo comparte su calendario con la cuenta del negocio con «Hacer cambios en eventos», y la cuenta del negocio se conecta (OAuth propio con `npm run token-google`, y otra vez con `--gmail` si los correos salen por Gmail, o el conector de Google Calendar de Lovable). Lo hace la persona: el agente le da los pasos.

Después, en el panel, con los datos del paso 0: Ajustes, Equipo (cada persona con su horario), Google Calendar (todo en verde) y Eventos.

## 7 bis. Conectar con el CRM

Si el proyecto tiene un CRM propio en el mismo Supabase (tablas de contactos, etapas) y la persona quiere que las reservas lleguen a sus fichas, sigue `docs/13-conectar-con-tu-crm.md`: una migración nueva con un disparador sobre `agenda_reservas`. Pregúntale antes cómo se llaman sus tablas y en qué etapa debe quedar cada ficha al reservar, cancelar y marcar «Asistió» o «No vino». No edites la migración de la agenda.

## 8. Comprobar

- [ ] El proyecto compila (`npm run build` o lo que use).
- [ ] `/reservar/<evento>` enseña horas; en una ventana privada, también.
- [ ] Una reserva con un correo `+prueba` (`nombre+prueba@gmail.com`): confirmación en pantalla, evento con Meet en el calendario de la persona que le tocó, correo de confirmación y aviso a la persona del equipo en menos de dos minutos.
- [ ] Desde el enlace del correo, cambiar de hora (el evento de Google se mueve) y cancelar (el evento se borra, llega la cancelación).
- [ ] Con dos pestañas abiertas en la misma página de reservar, una reserva en una hace desaparecer esa hora en la otra en menos de cinco segundos.
- [ ] `https://<proyecto>.supabase.co/functions/v1/agenda/salud` contesta 200. Si contesta 503, el panel dice arriba qué falla y cómo se arregla.
- [ ] Mueve la llamada de prueba en Google Calendar: en unos cinco minutos cambia en el panel y sale el correo del cambio.
- [ ] El panel entra con el correo admin y enseña la reserva de prueba con «Con las de prueba».
- [ ] No queda ninguna referencia a Calendly.
- [ ] Ningún secreto en el código ni en el historial de git.

## Reglas

- La migración no se edita después de aplicarla: los cambios van en una migración nueva.
- La lógica de horas, reparto, reservas y correos está en `supabase/functions/_compartido/` y tiene pruebas en este repositorio. Si la cambias, cámbiala aquí y pasa `npm test`.
- El aspecto se cambia con las variables `--ag-*` y el color de cada evento (`docs/07-incrustar.md#el-aspecto`), y los textos con la propiedad `textos`, sin editar los componentes.
- Las claves de Google, Resend o Brevo y la clave de servicio de Supabase solo van en los secretos de las funciones.
- Los textos que ve quien reserva están en español de España. Si la web es para otro país, cambia lo que haga falta con `textos` y las plantillas de los correos en el panel.
