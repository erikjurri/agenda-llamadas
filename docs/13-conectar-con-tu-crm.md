# 13. Conectarla con tu CRM

Esta guía es para quien ya tiene un CRM propio en el mismo proyecto de Supabase (por ejemplo, el de una web hecha con Lovable) y quiere que cada llamada que se reserva, se cambia o se cancela en la agenda llegue sola a la ficha de esa persona. Antes, con Calendly, esa información se leía de su API. Con esta agenda no hace falta leer nada de fuera: las reservas ya están en tu base de datos, en la tabla `agenda_reservas`, y basta con avisar a tu CRM cuando cambian.

Lo puede montar tu Claude (o el agente de Lovable) siguiendo esta página. Tú solo tienes que decirle cómo se llaman las tablas de tu CRM y en qué etapa quieres que quede cada persona.

## Qué tabla y qué campos mirar

La tabla es `public.agenda_reservas`. Una fila es una llamada. Los campos que le interesan a un CRM:

| Campo | Qué es |
|---|---|
| `id` | Identificador único de la reserva. Es la clave para no duplicar nada en el CRM. |
| `estado` | `reservada` o `cancelada`. |
| `resultado` | Vacío hasta que el equipo lo marca en el panel: `asistio` o `no_vino`. |
| `nombre`, `email`, `telefono` | Los datos que escribió la persona. El correo ya viene en minúsculas. El teléfono viene con su prefijo, un espacio y el número sin nada más (`+34 600112233`), y puede estar vacío. |
| `inicio`, `fin` | La hora de la llamada, en UTC. Al enseñarla, conviértela a la zona de tu equipo. |
| `evento_id` | El tipo de llamada. Su nombre está en `agenda_eventos.nombre`. |
| `closer_id` | Quién la atiende. Su nombre está en `agenda_closers.nombre`. Se elige en el momento de reservar y cambia si la llamada pasa a otra persona del equipo. |
| `meet_url` | El enlace de la videollamada, cuando ya existe. |
| `respuestas` | Las respuestas a las preguntas del evento (JSON). |
| `origen` | De dónde vino la visita: los `utm_*`, `fbclid`, `gclid`, `ref`, la página de origen (JSON). Es lo que sustituye a las UTM de Calendly. |
| `es_prueba` | `true` si es una reserva de prueba (correo con `+prueba` o de alguien del equipo). El CRM debe ignorarlas. |
| `reagendada_de` | Si la reserva viene de un cambio de hora, el `id` de la reserva anterior. |
| `cancelada_por` | Por qué se canceló: `persona` (desde el enlace del correo), `equipo` (desde el panel o borrando el evento en Google Calendar), `cambio_de_hora` (la persona eligió otra hora) o `nueva_reserva` (la persona reservó otra hora del mismo evento y, con «Una llamada por persona», la anterior se liberó). |

Dos detalles que cambian cómo se escribe la conexión:

1. **Un cambio de hora desde el enlace del correo son dos filas.** Desde el panel o desde Google Calendar es la misma fila con otro `inicio`. Con el enlace, la reserva antigua pasa a `cancelada` con `cancelada_por = 'cambio_de_hora'` y se crea una reserva nueva con `reagendada_de` apuntando a la antigua. Para el CRM eso no es una cancelación: la persona sigue con su llamada, con otra hora. Lo mismo pasa cuando el evento tiene marcada «Una llamada por persona» (viene marcada de serie) y la persona reserva otra hora sin usar el enlace: la anterior se cancela con `cancelada_por = 'nueva_reserva'`. Cuando una reserva se cancela por `cambio_de_hora` o por `nueva_reserva`, el CRM no debe moverla a «perdida».
2. **La reserva se completa después de crearse.** Se inserta con `asignacion = 'asignando'` y, unos segundos después, la agenda actualiza la fila con quién la atiende y el enlace de la videollamada. Si Google falla o tarda, el enlace llega más tarde, en otra actualización. La función del CRM tiene que poder ejecutarse varias veces sobre la misma reserva sin duplicar nada: se busca por el `id` de la reserva y se actualiza.

## Cómo conectarlo: un disparador en la base de datos

La forma más segura es un disparador (trigger) de Postgres sobre `agenda_reservas` que llama a una función tuya. Está en la misma base, no depende de ningún servicio de fuera ni de ningún secreto, y se ejecuta en el mismo momento en que se guarda la reserva.

Pídele a tu Claude que cree una migración nueva en `supabase/migrations/` (nunca edites las de la agenda: `20261204000000_agenda.sql`, `20261206000000_arreglos_revision.sql` y `20261222000000_arreglos_diciembre.sql` no se tocan después de aplicarlas). La plantilla, para adaptar:

```sql
-- Conecta la agenda con el CRM: cada reserva que se crea, se cambia o se cancela actualiza la ficha de la persona.

-- 1. La función del CRM. Recibe la reserva y deja la ficha como toca. Se puede ejecutar varias veces sobre la misma
--    reserva sin duplicar nada.
create or replace function public.crm_registrar_reserva(r public.agenda_reservas) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_contacto uuid;
  v_closer text;
  v_evento text;
begin
  select c.nombre into v_closer from public.agenda_closers c where c.id = r.closer_id;
  select e.nombre into v_evento from public.agenda_eventos e where e.id = r.evento_id;

  -- ADAPTA ESTA PARTE a las tablas de tu CRM. Aquí se usa una tabla de ejemplo, «crm_contactos», con las columnas
  -- correo, telefono, nombre, etapa, fecha_cita y datos (jsonb). Cambia los nombres por los tuyos.

  -- Buscar a la persona por correo o, si no, por teléfono.
  select id into v_contacto from public.crm_contactos
   where correo = r.email or (r.telefono is not null and telefono = r.telefono)
   order by (correo = r.email) desc, creado_en limit 1;

  if v_contacto is null then
    insert into public.crm_contactos (nombre, correo, telefono, etapa, fecha_cita, datos)
    values (r.nombre, r.email, r.telefono, 'llamada_agendada', r.inicio, '{}'::jsonb)
    returning id into v_contacto;
  end if;

  if r.estado = 'reservada' then
    -- La llamada está en pie: la ficha pasa a «llamada agendada» (sin hacer retroceder a quien ya va más avanzado)
    -- con la hora nueva.
    update public.crm_contactos
       set etapa = case when etapa in ('nuevo', 'contactado') then 'llamada_agendada' else etapa end,
           fecha_cita = r.inicio
     where id = v_contacto;
  elsif coalesce(r.cancelada_por, '') not in ('cambio_de_hora', 'nueva_reserva') then
    -- Cancelada por la persona o por el equipo (no es un cambio de hora ni una reserva nueva): se quita la cita.
    -- La etapa la decides tú.
    update public.crm_contactos
       set fecha_cita = null,
           etapa = case when etapa = 'llamada_agendada' then 'contactado' else etapa end
     where id = v_contacto and fecha_cita is not distinct from r.inicio;
  end if;

  if r.resultado = 'no_vino' then
    update public.crm_contactos set etapa = 'no_vino' where id = v_contacto;
  elsif r.resultado = 'asistio' then
    update public.crm_contactos set etapa = 'llamada_hecha' where id = v_contacto;
  end if;

  -- Todo lo útil de la reserva se guarda en la ficha, con la reserva como clave para no repetirlo.
  update public.crm_contactos
     set datos = jsonb_set(coalesce(datos, '{}'::jsonb), array['agenda', r.id::text], jsonb_build_object(
           'evento', v_evento, 'closer', v_closer, 'inicio', r.inicio, 'estado', r.estado,
           'resultado', r.resultado, 'meet', r.meet_url, 'origen', r.origen, 'respuestas', r.respuestas))
   where id = v_contacto;
end $$;

revoke all on function public.crm_registrar_reserva(public.agenda_reservas) from public, anon, authenticated;

-- 2. El disparador. Si el CRM falla, la reserva se guarda igualmente y el fallo queda como aviso en los registros.
create or replace function public.crm_al_cambiar_reserva() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.es_prueba then return null; end if;
  begin
    perform public.crm_registrar_reserva(new);
  exception when others then
    raise warning 'crm_registrar_reserva falló para la reserva %: %', new.id, sqlerrm;
  end;
  return null;
end $$;

drop trigger if exists crm_reserva_alta on public.agenda_reservas;
create trigger crm_reserva_alta after insert on public.agenda_reservas
  for each row execute function public.crm_al_cambiar_reserva();

drop trigger if exists crm_reserva_cambio on public.agenda_reservas;
create trigger crm_reserva_cambio after update on public.agenda_reservas
  for each row
  when (old.estado is distinct from new.estado or old.inicio is distinct from new.inicio
        or old.closer_id is distinct from new.closer_id or old.resultado is distinct from new.resultado
        or old.meet_url is distinct from new.meet_url)
  execute function public.crm_al_cambiar_reserva();
```

Lo que hace cada pieza y por qué:

- **`security definer` y `revoke`.** La función corre con los permisos de quien la creó y nadie desde la web puede llamarla: solo los disparadores de la base.
- **`exception when others`.** Un fallo en el CRM nunca debe impedir que alguien reserve. Si falla, la reserva se guarda y el motivo queda en los registros de Postgres (en Supabase, Logs › Postgres) con el `id` de la reserva, para repetir esa ficha a mano.
- **`new.es_prueba`.** Las reservas de prueba del equipo no ensucian el CRM.
- **`when (...)` en el disparador de cambios.** Solo salta cuando cambia algo que le importa al CRM, no en cada ajuste interno de la agenda.

## Que el panel avise si una reserva no entra en el CRM

Con el disparador de arriba, un fallo solo queda en los registros de Postgres. Para verlo sin buscarlo, apunta la reserva que falla en una tabla y crea la función `public.agenda_salud_propia()`. Si existe, la agenda añade sus avisos a los suyos: salen arriba del panel y en `GET /agenda/salud`.

```sql
create table public.crm_pendientes (
  reserva_id uuid primary key references public.agenda_reservas (id) on delete cascade,
  desde timestamptz not null default now()
);
alter table public.crm_pendientes enable row level security;
revoke all on public.crm_pendientes from public, anon, authenticated;

create or replace function public.agenda_salud_propia() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce((select jsonb_build_array(jsonb_build_object('que', 'crm', 'desde', min(desde), 'texto', 'Reservas que no han entrado en el CRM: ' || count(*) || '.'))
                     from public.crm_pendientes having count(*) > 0), '[]'::jsonb)
$$;
revoke all on function public.agenda_salud_propia() from public, anon, authenticated;
```

En `crm_al_cambiar_reserva()`, detrás del `raise warning`, añade `insert into public.crm_pendientes (reserva_id) values (new.id) on conflict do nothing;`, y detrás del `perform`, `delete from public.crm_pendientes where reserva_id = new.id;`. Para repetirlas sin tocar nada, un trabajo de `pg_cron` puede llamar cada minuto a `crm_registrar_reserva` con las que haya en la tabla: guardar dos veces la misma reserva no cambia nada.

## Qué pedirle a tu Claude

Una frase que funciona:

> Lee `docs/13-conectar-con-tu-crm.md`. Crea una migración nueva que, cada vez que se crea, se cambia de hora o se cancela una reserva de `agenda_reservas`, actualice la ficha de la persona en mi CRM (tablas `…`). Cuando se reserva la ficha pasa a «…», cuando se cancela vuelve a «…», y un cambio de hora no cuenta como cancelación. Ignora las reservas de prueba. No toques la migración de la agenda.

Dile también qué hace tu CRM hoy con cada etapa (si una etapa dispara un correo o una tarea), para que no se active nada sin querer.

## Comprobar que funciona

1. **A mano, sin crear nada real.** Haz una reserva con un correo de prueba (`nombre+prueba@gmail.com`). El disparador la ignora, y es lo esperado. Después, en el editor de SQL de Supabase, llama a la función a mano sobre esa reserva:
   ```sql
   select public.crm_registrar_reserva(r) from public.agenda_reservas r where r.email = 'nombre+prueba@gmail.com' order by creada_en desc limit 1;
   ```
   Mira la ficha en tu CRM: tiene que estar creada, con la hora de la llamada y la etapa que esperabas. Ejecútalo una segunda vez: no debe aparecer nada repetido.
2. **El caso real.** Reserva con un correo tuyo que no lleve `+prueba` ni sea de nadie del equipo. Tiene que aparecer la ficha en el CRM en el mismo momento, y con quién la atiende y el enlace de la videollamada unos segundos después.
3. **Cambiar de hora** desde el enlace del correo: la ficha mantiene su etapa y cambia la hora. No pasa a perdida. Lo mismo si la persona reserva otra hora del mismo evento desde la página.
4. **Cancelar:** la ficha pierde la cita y vuelve a la etapa que decidiste.
5. **Marcar en el panel «Asistió» o «No vino»:** la ficha cambia de etapa.
6. Borra a mano la ficha y las reservas de las pruebas del paso 2 en adelante.

Si algo no llega, mira primero los registros de Postgres (Supabase › Logs › Postgres) buscando `crm_registrar_reserva falló`: ahí está el motivo exacto.

## Si tu CRM no está en la misma base

Si el CRM es otro servicio o otro proyecto de Supabase, el disparador no puede escribir en él directamente. Se necesita un aviso hacia fuera (un webhook) cuando se guarda una reserva. Esa parte todavía no viene hecha en esta agenda: requiere una función de la base que haga una petición `net.http_post` (la extensión `pg_net`, la misma que usa la cola de correos de `supabase/cron.sql`) a la dirección de tu CRM, con una clave compartida en una cabecera, y una cola con reintentos para que un fallo de la red no pierda avisos. Pídele a tu Claude que lo diseñe como una tabla de avisos pendientes más un trabajo de `pg_cron` que los envíe, siguiendo el patrón de `agenda_correos` y `docs/05-correos.md`, y apunta primero qué datos de la persona salen de tu proyecto: el aviso lleva su nombre, correo y teléfono (`docs/12-privacidad-y-seguridad.md`).
