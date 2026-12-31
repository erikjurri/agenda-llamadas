# 7. Ponerla en tu web

Cada evento tiene su enlace, `https://tuweb.com/reservar/<evento>`, y se puede poner de tres formas. Las tres están listas para copiar en Panel › Eventos › el evento › **Ponerlo en tu web**.

## 1. El enlace

Para la bio de Instagram, un correo, WhatsApp o un botón de tu web. Si el enlace lleva `utm_source`, `utm_medium`, `utm_campaign`, `utm_content`, `utm_term`, `fbclid`, `gclid` o `ref`, se guardan con la reserva y salen en el panel.

## 2. En tu proyecto de React

Las tres páginas, cada una en su ruta. Con React Router:

```tsx
import { Route, useParams, useSearchParams } from "react-router-dom";
import { GestionarReserva, PanelAgenda, ReservaLlamada } from "@/agenda";
import { api, pulso } from "@/agenda/conexion";
import "@/agenda/agenda.css";

function PaginaReservar() {
  const { evento = "" } = useParams();
  const [q] = useSearchParams();
  return <ReservaLlamada api={api} pulso={pulso} evento={evento} incrustada={q.has("incrustada")} />;
}

function PaginaGestionar() {
  const { token = "" } = useParams();
  return <GestionarReserva api={api} pulso={pulso} token={token} />;
}

// Dentro de <Routes>. La de gestionar va antes que la de reservar.
<Route path="/reservar/gestionar/:token" element={<PaginaGestionar />} />
<Route path="/reservar/:evento" element={<PaginaReservar />} />
<Route path="/panel" element={<PaginaPanel />} />   // con tu entrada de Supabase Auth: 06-panel.md
```

La ruta de gestionar tiene que ser `<ruta de reservar>/gestionar/:token`, porque los enlaces de los correos se forman así con la ruta de Ajustes.

### En TanStack Start (el proyecto que crea Lovable hoy)

Si tu proyecto tiene la carpeta `src/routes/` y el archivo `src/routeTree.gen.ts`, usa TanStack Start y no React Router. Aquí cada página es un archivo dentro de `src/routes/`, y el nombre del archivo es la dirección. El símbolo `$` marca la parte que cambia. No escribas el árbol de rutas a mano: `src/routeTree.gen.ts` se regenera solo al guardar los archivos nuevos (con `npm run dev` en marcha o al compilar).

Crea estos tres archivos.

`src/routes/reservar.$evento.tsx`:

```tsx
import { createFileRoute } from "@tanstack/react-router";
import { ReservaLlamada } from "@/agenda";
import { api, pulso } from "@/agenda/conexion";
import "@/agenda/agenda.css";

export const Route = createFileRoute("/reservar/$evento")({
  // Lee ?incrustada para la versión que va dentro de un iframe.
  validateSearch: (s: Record<string, unknown>): { incrustada?: boolean } => (s["incrustada"] !== undefined ? { incrustada: true } : {}),
  head: () => ({ meta: [{ title: "Reservar una llamada" }] }),
  component: PaginaReservar,
});

function PaginaReservar() {
  const { evento } = Route.useParams();
  const { incrustada } = Route.useSearch();
  return <ReservaLlamada api={api} pulso={pulso} evento={evento} incrustada={!!incrustada} />;
}
```

`src/routes/reservar.gestionar.$token.tsx`:

```tsx
import { createFileRoute } from "@tanstack/react-router";
import { GestionarReserva } from "@/agenda";
import { api, pulso } from "@/agenda/conexion";
import "@/agenda/agenda.css";

export const Route = createFileRoute("/reservar/gestionar/$token")({
  // Esta página lleva el enlace privado de la persona: que ningún buscador la guarde.
  head: () => ({ meta: [{ title: "Tu llamada" }, { name: "robots", content: "noindex" }] }),
  component: PaginaGestionar,
});

function PaginaGestionar() {
  const { token } = Route.useParams();
  return <GestionarReserva api={api} pulso={pulso} token={token} />;
}
```

`src/routes/panel.tsx`:

```tsx
import { createFileRoute } from "@tanstack/react-router";
import { PanelAgenda } from "@/agenda";
import { api, pulso } from "@/agenda/conexion";
import "@/agenda/agenda.css";

export const Route = createFileRoute("/panel")({
  head: () => ({ meta: [{ title: "Agenda" }, { name: "robots", content: "noindex" }] }),
  component: () => <PanelAgenda api={api} pulso={pulso} />,
});
```

Lo que conviene saber:

- **Cada ruta es un archivo, y la de gestionar no choca con la de reservar.** TanStack elige la más concreta, así que no importa el orden. Si tu proyecto ya tiene una zona privada con su entrada (`Marco`, `RequireAuth` o similar), envuelve `PanelAgenda` con ella, como en `docs/06-panel.md`.
- **Qué corre en el servidor y qué en el navegador.** TanStack Start pinta la primera versión de cada página en el servidor. Los componentes de la agenda ya lo tienen previsto: lo que solo existe en el navegador (la hora de la persona, el aviso en directo de Supabase, el portapapeles, la dirección de la página) se lee dentro de efectos o detrás de una comprobación de `window`, y las horas se cargan después de pintar la página. No necesitas hacer nada. Si aun así aparece un error de hidratación en la consola, añade `ssr: false` dentro del `createFileRoute(...)` de esa ruta y la página se pintará solo en el navegador.
- **Variables de entorno.** En `src/agenda/conexion.ts` se leen con corchetes, `import.meta.env["VITE_SUPABASE_URL"]`, y no con punto, para que compile con `noPropertyAccessFromIndexSignature` (la opción que llevan los `tsconfig` estrictos de Lovable).
- **Los enlaces de los correos.** Salen de Panel › Ajustes › Ruta de la página de reservar. Con estos archivos la ruta es `/reservar` y no hay que tocarla.

**Dentro de una página que ya existe**, por ejemplo debajo de la VSL de una landing, va el mismo componente con el evento fijo:

```tsx
<section id="agenda">
  <ReservaLlamada api={api} pulso={pulso} evento="diagnostico" />
</section>
```

Así un botón «Reservar mi llamada» de la misma página lleva a `#agenda` y la persona reserva sin salir de la landing.

### Lo que admite `ReservaLlamada`

| Propiedad | Para qué |
|---|---|
| `api` | La conexión (de `@/agenda/conexion`). |
| `evento` | El enlace del evento: `"diagnostico"`. |
| `pulso` | El aviso en directo: las horas que otra persona reserva desaparecen solas. |
| `alConfirmar` | Se llama al confirmar, con la reserva: el sitio para el píxel de Meta o Google Analytics. |
| `origen` | De dónde viene la visita, si no quieres que se lean los `utm_*` de la dirección. |
| `textos` | Cambiar cualquier texto de la página (`src/agenda/textos.ts`), por ejemplo `{ confirmar: "Quiero mi llamada" }`. |
| `avisoLegal` | Un texto debajo del botón de confirmar, por ejemplo el enlace a tu política de privacidad. |
| `rutaGestionar` | La ruta de la página de gestionar, si no es `/reservar/gestionar`. |
| `incrustada` | Dentro de un iframe: avisa a la página de fuera de su altura y de la reserva. |
| `datosIniciales` | `{ nombre, email, telefono, respuestas }` que la persona ya escribió en tu web (en un test o un formulario). El teléfono va entero, con su prefijo (`+34600112233`), o partido en `prefijo` y `numero`. Lo que sea válido sale en un resumen con «Cambiar» y no se le vuelve a preguntar. Pásalo desde tu código, nunca en la dirección de la página. |
| `volver` | Una función. Pone el botón «Volver a mi llamada» al elegir otra hora. La usa la página de gestionar; en una web normal no hace falta. |

`crearApi` (en `src/agenda/conexion.ts`) admite `tiempoMaximo`, los milisegundos que espera a que el servidor conteste antes de dar la petición por perdida (25000 por defecto). Si una reserva se pierde por la red o por tiempo, la agenda la reintenta sola con la misma clave de envío, así que nunca se duplica.

Ejemplo con el píxel de Meta y la política de privacidad:

```tsx
<ReservaLlamada
  api={api}
  pulso={pulso}
  evento="diagnostico"
  alConfirmar={() => window.fbq?.("track", "Schedule")}
  avisoLegal={<>Al confirmar aceptas la <a href="/privacidad">política de privacidad</a>.</>}
/>
```

### El aspecto

La agenda toma la letra de tu web y su color del evento (Panel › Eventos › el evento › Color). Todo lo demás se cambia con variables de CSS en tu hoja de estilos, sin tocar `agenda.css`:

```css
.agenda {
  --ag-acento: #7a4b9c;            /* botones, día y hora elegidos (el color del evento manda sobre este) */
  --ag-tinta: #1d2433;             /* texto */
  --ag-tinta-2: rgb(29 36 51 / .7);/* texto secundario */
  --ag-linea: #e2e5ea;             /* bordes */
  --ag-fondo: #ffffff;             /* fondo de la tarjeta */
  --ag-suave: #f6f8fb;             /* fondos claros (la columna de quien ofrece la llamada) */
  --ag-noche: #f3f4f7;             /* fondo de las horas de noche y madrugada */
  --ag-error: #b42318;             /* avisos de error */
  --ag-radio: 8px;                 /* esquinas de la tarjeta */
  --ag-radio-p: 6px;               /* esquinas de botones y campos */
}
```

Por debajo de 760 px de ancho, la tarjeta pasa a una columna: primero quién ofrece la llamada, después el calendario y las horas.

## 3. En cualquier otra web (WordPress, Webflow, Wix, Framer, Systeme…)

La agenda tiene que estar instalada en un proyecto de React (el de tu web principal o uno aparte solo para ella, por ejemplo en Lovable). En la otra web, en un bloque HTML:

```html
<div data-agenda="diagnostico"></div>
<script src="https://tuweb.com/agenda-incrustar.js" data-web="https://tuweb.com" async></script>
```

- `data-agenda`: el enlace del evento.
- `data-web`: la web donde vive la página de reservar.
- `data-ruta` (opcional, en el `div`): si la página de reservar no está en `/reservar`.

El script mete la página en un iframe, ajusta la altura sola, le pasa los `utm_*` de la página de fuera y, al reservar, lanza el evento `agenda:reservada` en la página de fuera, para el píxel o la analítica:

```html
<script>
  window.addEventListener("agenda:reservada", function (e) {
    fbq("track", "Schedule");   // e.detail lleva el evento y la hora, sin datos de la persona
  });
</script>
```

Puede haber varios `div data-agenda` en la misma página, cada uno con su evento.

## Después de reservar

Por defecto, la persona ve «Llamada confirmada» con el día y la hora en su zona, con quién es, el enlace de la videollamada, los botones para añadirla a su calendario y el texto de confirmación del evento.

Si el evento tiene «Llevar a otra página al reservar» (por ejemplo, una página de gracias con un vídeo), la agenda manda allí a la persona con `?evento=…&inicio=…&zona=…` en la dirección. Nunca pone su nombre, su correo ni su teléfono en la dirección: esos datos acabarían en el historial del navegador y en las herramientas de analítica. Si la página de gracias los necesita, usa `alConfirmar`.
