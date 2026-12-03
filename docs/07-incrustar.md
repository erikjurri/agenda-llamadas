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
| `datosIniciales` | `{ nombre, email }` ya escritos, si tu web los tiene (de un test o un formulario anterior). |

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
