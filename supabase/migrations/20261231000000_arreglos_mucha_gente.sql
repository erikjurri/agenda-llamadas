-- Arreglos para los días de mucha gente a la vez. Va después de 20261222000000_arreglos_diciembre.sql. Se puede ejecutar las veces
-- que haga falta (todo es `create or replace`, `if not exists` u `on conflict do nothing`) y no borra ningún dato.
--
--   1. La llamada que se quedó sin su evento de Google o sin su enlace la termina la cola, con esperas que crecen.
--   2. La cola da una vuelta cada vez, manda primero lo urgente y no pierde ningún correo por un tope del proveedor.
--   3. Lo que se mueve, se borra o se contesta en Google Calendar llega a la agenda.
--   4. Si los días que se ofrecen se llenan, se abren los siguientes (apagado de serie).
--   5. La agenda dice qué le falla.
--   6. El aviso en directo a las páginas sale solo cuando cambian las horas, y como mucho uno cada dos segundos.
--   7. Dos reservas de la misma persona en el mismo instante dejan una sola.

-- ───────────────────────── 1. Las llamadas sin su evento o sin su enlace ─────────────────────────

-- Cuántas veces se ha intentado terminar su parte de Google y cuándo toca la siguiente.
alter table public.agenda_reservas add column if not exists google_intentos integer not null default 0;
alter table public.agenda_reservas add column if not exists google_proximo timestamptz;
-- Lo que ha contestado quien reservó en la invitación de Google Calendar.
alter table public.agenda_reservas add column if not exists respuesta_google text;
alter table public.agenda_reservas drop constraint if exists agenda_reservas_respuesta_google_valida;
alter table public.agenda_reservas add constraint agenda_reservas_respuesta_google_valida
  check (respuesta_google is null or respuesta_google in ('accepted', 'declined', 'tentative', 'needsAction'));

-- Su dueña la ha puesto a esa hora en su propio calendario, encima de otra llamada: manda su calendario.
alter table public.agenda_reservas add column if not exists forzada boolean not null default false;
drop index if exists public.agenda_reservas_closer_hora;
create unique index agenda_reservas_closer_hora on public.agenda_reservas (closer_id, inicio)
  where closer_id is not null and estado = 'reservada' and not forzada;

create index if not exists agenda_reservas_asignando on public.agenda_reservas (actualizada_en) where asignacion = 'asignando';
create index if not exists agenda_reservas_evento_google on public.agenda_reservas (google_evento_id) where google_evento_id is not null;

-- Qué le falta a cada llamada por venir y desde cuándo se puede retomar:
--   «evento»   se cortó antes de crear su evento, o Google falló al crearlo (tiene persona, pero no evento).
--   «enlace»   el evento está, pero Google todavía no había dado la sala de Meet.
--   «correos»  se guardó y se cortó antes de programar su confirmación.
create or replace function public.agenda_faltas() returns table (id uuid, falta text, sin_correos boolean, desde timestamptz)
language sql stable set search_path = public as $$
  select x.id, x.falta, x.sin_correos,
         case when x.falta = 'evento' and x.asignacion <> 'asignando' or x.falta = 'enlace' then coalesce(x.google_proximo, x.actualizada_en + interval '15 seconds')
              else x.actualizada_en + interval '2 minutes' end
  from (
    select r.id, r.asignacion, r.google_proximo, r.actualizada_en, q.sin_correos,
           case when r.asignacion = 'asignando' or (r.asignacion = 'sin_closer' and r.closer_id is not null) then 'evento'
                when r.asignacion = 'asignada' and r.meet_url is null and r.google_evento_id is not null and e.ubicacion = 'meet' and k.enlace_propio is null then 'enlace'
                when q.sin_correos and r.creada_en > now() - interval '1 day' then 'correos' end as falta
    from public.agenda_reservas r
    join public.agenda_eventos e on e.id = r.evento_id
    left join public.agenda_closers k on k.id = r.closer_id
    cross join lateral (select not exists (select 1 from public.agenda_correos c where c.reserva_id = r.id and c.plantilla in ('confirmacion', 'cambio')) as sin_correos) q
    where r.estado = 'reservada' and (r.inicio > now() or r.asignacion = 'asignando')) x
  where x.falta is not null
$$;

-- Toma las que ya toca retomar. Cada intento deja el siguiente para más tarde: 1, 2, 4, 8, 15 y 30 minutos. `avisada_sin_enlace`:
-- quien reservó ya ha recibido algún correo y le falta el enlace de ahora.
create or replace function public.agenda_reservas_a_medias(_p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare v jsonb;
begin
  with elegidas as (
    select r.id, f.falta, f.sin_correos
    from public.agenda_reservas r join public.agenda_faltas() f on f.id = r.id
    where f.desde <= now()
    order by r.inicio
    limit greatest(1, least(50, coalesce((_p ->> 'limite')::int, 10)))
    for update of r skip locked),
  tomadas as (
    update public.agenda_reservas r
       set google_intentos = r.google_intentos + 1,
           google_proximo = now() + make_interval(mins => least(30, case when r.google_intentos >= 4 then 15 * (r.google_intentos - 3) else (2 ^ r.google_intentos)::int end))
      from elegidas e where r.id = e.id
    returning r.id, r.inicio, e.falta, e.sin_correos)
  select coalesce(jsonb_agg(public.agenda_reserva_contexto(t.id) || jsonb_build_object('sin_correos', t.sin_correos, 'falta', t.falta,
           'avisada_sin_enlace', exists (select 1 from public.agenda_correos c where c.reserva_id = t.id and c.para = 'persona' and c.estado in ('enviando', 'enviado')
                                           and c.plantilla in ('confirmacion', 'cambio', 'recordatorio_24h', 'recordatorio_1h')))
         order by t.inicio), '[]'::jsonb)
    into v from tomadas t;
  return v;
end $$;

-- Una llamada que se cancela, o que pasa a otra persona, mientras se estaba creando su evento: si el servidor se cortó justo después de
-- crearlo, nadie apuntó que está en el calendario. Su id se sabe (el de la reserva sin guiones, idEvento en google.ts), así que se manda
-- borrar por si existe.
create or replace function public.agenda_evento_a_medias() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.agenda_eventos_por_borrar (calendario, evento_google, avisar, reserva_id, inicio, proximo)
  select k.calendario, replace(new.id::text, '-', ''), e.invitar_google, new.id, greatest(new.inicio, now() + interval '1 day'), now() + interval '2 minutes'
    from public.agenda_closers k, public.agenda_eventos e
   where k.id = old.closer_id and k.calendario is not null and e.id = new.evento_id
     and (new.estado = 'cancelada' or not exists (select 1 from public.agenda_closers n where n.id = new.closer_id and n.calendario = k.calendario))
  on conflict (calendario, evento_google) do nothing;
  return null;
end $$;
drop trigger if exists agenda_evento_a_medias on public.agenda_reservas;
create trigger agenda_evento_a_medias after update on public.agenda_reservas
  for each row when (old.estado = 'reservada' and old.closer_id is not null and old.google_evento_id is null and new.google_evento_id is null
                     and old.asignacion in ('asignando', 'sin_closer') and (new.estado = 'cancelada' or new.closer_id is distinct from old.closer_id))
  execute function public.agenda_evento_a_medias();

-- Las reservas canceladas que todavía conservan su evento dos minutos después: el servidor se cortó antes de borrarlo. En un cambio de hora,
-- ese evento puede estar ya a la hora nueva, así que se borra aunque la hora de antes haya pasado.
create or replace function public.agenda_reservas_con_evento_suelto() returns setof public.agenda_reservas
language sql stable set search_path = public as $$
  select r.* from public.agenda_reservas r
  where r.estado = 'cancelada' and r.google_evento_id is not null and r.google_calendario is not null and r.cancelada_en < now() - interval '2 minutes'
    and (r.inicio > now() or (r.cancelada_por = 'cambio_de_hora' and r.cancelada_en > now() - interval '1 day'))
$$;

-- Toma los eventos que toca borrar ahora, con los de esas reservas. El evento que ya usa otra reserva viva no se toca: es el de un cambio
-- de hora que se movió de sitio. Cada intento deja el siguiente para dentro de diez minutos.
create or replace function public.agenda_eventos_sobrantes_tomar(_p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare v jsonb;
begin
  with sueltas as (
    select r.id, r.google_calendario, r.google_evento_id, r.inicio, e.invitar_google
    from public.agenda_reservas r
    join public.agenda_eventos e on e.id = r.evento_id
    where r.id in (select s.id from public.agenda_reservas_con_evento_suelto() s)
    for update of r skip locked),
  apuntadas as (
    insert into public.agenda_eventos_por_borrar (calendario, evento_google, avisar, reserva_id, inicio)
    select s.google_calendario, s.google_evento_id, s.invitar_google, s.id, greatest(s.inicio, now() + interval '1 day') from sueltas s
    on conflict (calendario, evento_google) do nothing)
  update public.agenda_reservas r set google_evento_id = null, google_calendario = null
    from sueltas s where r.id = s.id;

  delete from public.agenda_eventos_por_borrar b
   where b.inicio <= now()
      or exists (select 1 from public.agenda_reservas r
                 where r.estado = 'reservada' and r.google_evento_id = b.evento_google and r.google_calendario = b.calendario);

  with elegidos as (
    select b.calendario, b.evento_google from public.agenda_eventos_por_borrar b
    where b.proximo <= now()
    order by b.proximo
    limit greatest(1, least(50, coalesce((_p ->> 'limite')::int, 20)))
    for update skip locked),
  tomados as (
    update public.agenda_eventos_por_borrar b
       set intentos = b.intentos + 1, proximo = now() + interval '10 minutes'
      from elegidos e where b.calendario = e.calendario and b.evento_google = e.evento_google
    returning b.*)
  select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) into v from tomados t;
  return v;
end $$;

-- ───────────────────────── 2. La cola ─────────────────────────

-- Una sola fila: quién está dando la vuelta y qué le pasa a cada proveedor. Los correos se paran enteros cuando la cuenta llega a su
-- tope o pierde el permiso, y así ninguno gasta sus intentos contra una puerta cerrada.
create table if not exists public.agenda_cola (
  id smallint primary key default 1 check (id = 1),
  turno_de text,
  turno_hasta timestamptz,
  vuelta_en timestamptz,
  correo_tipo text check (correo_tipo in ('tope', 'permiso')),
  correo_motivo text,
  correo_desde timestamptz,
  correo_hasta timestamptz,
  google_tipo text check (google_tipo in ('pasajero', 'permiso', 'otro')),
  google_motivo text,
  google_desde timestamptz,
  google_bien_en timestamptz
);
insert into public.agenda_cola (id) values (1) on conflict (id) do nothing;

-- Una vuelta cada vez: con dos a la vez, cada una mandaría correos a su ritmo y juntas pasarían el tope del proveedor. Si una se corta,
-- su turno caduca solo.
create or replace function public.agenda_cola_turno(_p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
begin
  update public.agenda_cola c
     set turno_de = _p ->> 'quien', turno_hasta = now() + make_interval(secs => greatest(5, least(300, coalesce((_p ->> 'segundos')::int, 90)))), vuelta_en = now()
   where c.id = 1 and (c.turno_hasta is null or c.turno_hasta < now() or c.turno_de = _p ->> 'quien');
  return jsonb_build_object('ok', found);
end $$;

create or replace function public.agenda_cola_soltar(_p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
begin
  update public.agenda_cola c set turno_de = null, turno_hasta = null where c.id = 1 and c.turno_de = _p ->> 'quien';
  return jsonb_build_object('ok', found);
end $$;

-- Lo que le pasa a un proveedor: { correo: { tipo, motivo, segundos } } o { google: { tipo, motivo } }. Con null, vuelve a ir bien, y lo que
-- esperaba a su siguiente intento se hace ya (con el correo, solo si llega también `vuelve`).
create or replace function public.agenda_cola_apuntar(_p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
begin
  if _p ? 'correo' then
    if jsonb_typeof(_p -> 'correo') = 'null' then
      update public.agenda_cola set correo_tipo = null, correo_motivo = null, correo_desde = null, correo_hasta = null where id = 1 and correo_tipo is not null;
      if coalesce((_p ->> 'vuelve')::boolean, false) then
        update public.agenda_correos set enviar_en = now() where estado = 'pendiente' and intentos > 0 and enviar_en > now();
      end if;
    else
      update public.agenda_cola set correo_tipo = _p -> 'correo' ->> 'tipo', correo_motivo = left(_p -> 'correo' ->> 'motivo', 500),
             correo_desde = coalesce(correo_desde, now()),
             correo_hasta = now() + make_interval(secs => greatest(5, least(90000, coalesce((_p -> 'correo' ->> 'segundos')::int, 60))))
       where id = 1;
    end if;
  end if;
  if _p ? 'google' then
    if jsonb_typeof(_p -> 'google') = 'null' then
      if exists (select 1 from public.agenda_cola q where q.id = 1 and q.google_desde is not null) then
        update public.agenda_reservas set google_intentos = 0, google_proximo = now() where estado = 'reservada' and google_proximo > now();
        update public.agenda_eventos_por_borrar set proximo = now() where intentos > 0 and proximo > now();
      end if;
      update public.agenda_cola set google_tipo = null, google_motivo = null, google_desde = null, google_bien_en = now() where id = 1;
    else
      update public.agenda_cola set google_tipo = _p -> 'google' ->> 'tipo', google_motivo = left(_p -> 'google' ->> 'motivo', 500), google_desde = coalesce(google_desde, now()) where id = 1;
    end if;
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- Lo que sale antes cuando hay muchos esperando: quien entra a su llamada dentro de una hora, quien acaba de reservar y, al final, los
-- avisos al equipo, que ya tiene cada llamada en su calendario.
create or replace function public.agenda_correo_orden(_plantilla text) returns integer
language sql immutable as $$
  select case when _plantilla = 'recordatorio_1h' then 0
              when _plantilla in ('confirmacion', 'cambio', 'enlace', 'cancelacion') then 1
              when _plantilla = 'recordatorio_24h' then 2
              when _plantilla = 'no_vino' then 3
              else 4 end
$$;

-- Programa correos. La misma reserva y la misma plantilla no salen dos veces para la misma hora (la clave lleva la hora). Con `si_falta`,
-- tampoco si quien la atiende ya tiene un aviso de esa llamada a esa hora, sea de una nueva o de un cambio.
create or replace function public.agenda_correos_encolar(_p jsonb) returns jsonb
language sql volatile security definer set search_path = public as $$
  with nuevos as (
    insert into public.agenda_correos (clave, plantilla, reserva_id, para, enviar_en, datos)
    select case when nullif(f -> 'datos' ->> 'inicio_programado', '') is not null
                then (f ->> 'clave') || '@' || floor(extract(epoch from (f -> 'datos' ->> 'inicio_programado')::timestamptz))::bigint
                else f ->> 'clave' end,
           f ->> 'plantilla', (f ->> 'reserva_id')::uuid, f ->> 'para', (f ->> 'enviar_en')::timestamptz,
           coalesce(f -> 'datos', '{}'::jsonb)
    from jsonb_array_elements(coalesce(_p -> 'filas', '[]'::jsonb)) f
    where not coalesce((f ->> 'si_falta')::boolean, false)
       or not exists (select 1 from public.agenda_correos c
                      where c.reserva_id = (f ->> 'reserva_id')::uuid and c.plantilla in ('aviso_closer', 'cambio_closer') and c.estado <> 'saltado'
                        and c.datos ->> 'closer_programado' = f -> 'datos' ->> 'closer_programado'
                        and (c.datos ->> 'inicio_programado')::timestamptz = (f -> 'datos' ->> 'inicio_programado')::timestamptz)
    on conflict (clave) do nothing
    returning 1)
  select jsonb_build_object('n', count(*)) from nuevos
$$;

-- Toma los correos que ya tocan, lo urgente primero. Con los correos parados no toma ninguno. Lo que lleva 8 intentos y se quedó
-- «enviando» (la función murió cada vez al mandarlo) se cierra con error.
create or replace function public.agenda_correos_tomar(_p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare v jsonb;
begin
  if exists (select 1 from public.agenda_cola q where q.id = 1 and q.correo_hasta > now()) then return '[]'::jsonb; end if;
  update public.agenda_correos c
     set estado = 'error', error = 'Se agotaron los intentos sin que llegara a enviarse'
   where c.estado = 'enviando' and c.tomado_en < now() - interval '5 minutes' and c.intentos >= 8;
  with elegidos as (
    select c.id from public.agenda_correos c
    where (c.estado = 'pendiente' and c.enviar_en <= now() and c.intentos < 8)
       or (c.estado = 'enviando' and c.tomado_en < now() - interval '5 minutes' and c.intentos < 8)
    order by public.agenda_correo_orden(c.plantilla), c.enviar_en
    limit greatest(1, least(200, coalesce((_p ->> 'limite')::int, 50)))
    for update skip locked),
  tomados as (
    update public.agenda_correos c
       set estado = 'enviando', tomado_en = now(), intentos = c.intentos + 1
      from elegidos e where c.id = e.id
    returning c.*)
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', t.id, 'clave', t.clave, 'plantilla', t.plantilla, 'para', t.para, 'datos', t.datos, 'intentos', t.intentos, 'creado_en', t.creado_en,
           'contexto', public.agenda_reserva_contexto(t.reserva_id),
           'otra_futura', exists (
             select 1 from public.agenda_reservas o join public.agenda_reservas r on r.id = t.reserva_id
             where o.evento_id = r.evento_id and lower(o.email) = lower(r.email) and o.id <> r.id
               and o.estado = 'reservada' and o.inicio > now()))
         order by public.agenda_correo_orden(t.plantilla), t.enviar_en), '[]'::jsonb)
    into v
  from tomados t;
  return v;
end $$;

-- Devuelve a la cola correos que se tomaron y no se han intentado: porque el proveedor ha cerrado a mitad o porque su llamada todavía no
-- tiene el enlace. No gastan intento. Con `segundos`, salen a partir de entonces; sin él, en cuanto se pueda.
create or replace function public.agenda_correos_devolver(_p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
begin
  update public.agenda_correos c
     set estado = 'pendiente', intentos = greatest(0, c.intentos - 1), tomado_en = null, error = left(_p ->> 'motivo', 500),
         enviar_en = case when nullif(_p ->> 'segundos', '') is null then c.enviar_en else now() + make_interval(secs => (_p ->> 'segundos')::int) end
   where c.estado = 'enviando' and c.id in (select x::uuid from jsonb_array_elements_text(coalesce(_p -> 'ids', '[]'::jsonb)) x);
  return jsonb_build_object('ok', true);
end $$;

-- La llamada ya tiene su enlace: la confirmación que lo esperaba sale ahora mismo.
create or replace function public.agenda_correos_liberar(_p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
begin
  update public.agenda_correos c set enviar_en = now()
   where c.reserva_id = (_p ->> 'reserva_id')::uuid and c.plantilla in ('confirmacion', 'cambio') and c.estado = 'pendiente' and c.enviar_en > now();
  return jsonb_build_object('ok', found);
end $$;

-- El resultado de un envío. Un fallo pasajero se reintenta hasta 8 veces, cada vez más tarde (1, 4, 9, 16, 25, 36 y 49 minutos: más de
-- dos horas en total, para que una caída larga del proveedor no se lleve ninguna confirmación).
create or replace function public.agenda_correos_resultado(_p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
begin
  update public.agenda_correos c set
    estado = case when _p ->> 'estado' = 'error' and coalesce((_p ->> 'reintentar')::boolean, false) and c.intentos < 8
                  then 'pendiente' else _p ->> 'estado' end,
    enviar_en = case when _p ->> 'estado' = 'error' and coalesce((_p ->> 'reintentar')::boolean, false) and c.intentos < 8
                     then now() + make_interval(mins => c.intentos * c.intentos) else c.enviar_en end,
    error = left(_p ->> 'error', 500),
    enviado_en = case when _p ->> 'estado' = 'enviado' then now() else c.enviado_en end
  where c.id = (_p ->> 'id')::uuid;
  return jsonb_build_object('ok', true);
end $$;

-- ───────────────────────── 3. Lo que se toca en Google Calendar ─────────────────────────

-- Hasta cuándo se han leído los cambios de cada calendario. Si la agenda está parada un rato, al volver lee desde donde lo dejó.
create table if not exists public.agenda_calendarios_leidos (
  calendario text primary key,
  leido_en timestamptz,
  intentado_en timestamptz not null default now(),
  -- Lo que no deja ponerlo al día, con un texto para el panel.
  problema text,
  problema_desde timestamptz
);

-- Un número que sube cada vez que se libera o cambia algo en un calendario. Lo que cada servidor guarda de Google va con él: así una hora
-- que se libera sale en la página enseguida, conteste el servidor que conteste.
create sequence if not exists public.agenda_version;

create or replace function public.agenda_horas_cambian() returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  perform nextval('public.agenda_version');
  if not exists (select 1 from public.agenda_pulso p where p.cuando > now() - interval '2 seconds' and p.tabla <> 'panel') then
    insert into public.agenda_pulso (tabla) values ('agenda_reservas');
  end if;
exception when others then
  null;
end $$;

-- Lo último que se leyó de Google, para todos los servidores. Cada copia de la función vive un par de minutos y empieza sin memoria: con esto,
-- las que arrancan de golpe en un directo enseñan las horas sin preguntar todas, y si Google no contesta se sabe qué estaba ocupado.
create table if not exists public.agenda_google_leido (
  -- «lista» (los calendarios de la cuenta) o el id de un evento (lo ocupado en los días que ofrece).
  que text primary key,
  -- Con qué nombre lo guarda el servidor: lleva la versión de la base, los días y los calendarios.
  clave text not null,
  en timestamptz not null,
  datos jsonb not null
);

create or replace function public.agenda_google_guardar(_p jsonb) returns void
language sql volatile security definer set search_path = public as $$
  insert into public.agenda_google_leido as g (que, clave, en, datos)
  values (left(_p ->> 'que', 200), _p ->> 'clave', least((_p ->> 'en')::timestamptz, now()), _p -> 'datos')
  on conflict (que) do update set clave = excluded.clave, en = excluded.en, datos = excluded.datos where g.en <= excluded.en;
$$;

-- Los eventos de los que no se sabe lo ocupado desde hace diez minutos: la cola lo lee en su vuelta, haya o no visitas.
create or replace function public.agenda_google_por_leer(_p jsonb) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(e.slug order by e.slug), '[]'::jsonb) from public.agenda_eventos e
   where e.activo and not exists (select 1 from public.agenda_ajustes a where a.huecos_por = 'calendario')
     and exists (select 1 from public.agenda_evento_closers ec join public.agenda_closers c on c.id = ec.closer_id
                  where ec.evento_id = e.id and ec.activo and c.activo and c.calendario is not null)
     and not exists (select 1 from public.agenda_google_leido g where g.que = e.id::text and g.en > now() - interval '10 minutes');
$$;

-- El evento de una llamada cancelada o movida ya no está en el calendario: su hora vuelve a estar libre.
create or replace function public.agenda_evento_soltado() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform public.agenda_horas_cambian();
  return null;
end $$;
drop trigger if exists agenda_evento_soltado on public.agenda_reservas;
create trigger agenda_evento_soltado after update on public.agenda_reservas
  for each row when (old.google_evento_id is not null and new.google_evento_id is distinct from old.google_evento_id)
  execute function public.agenda_evento_soltado();

create or replace function public.agenda_evento_sobrante_borrado(_p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
begin
  delete from public.agenda_eventos_por_borrar b
   where b.calendario = _p ->> 'calendario' and b.evento_google = _p ->> 'evento_google';
  if found then perform public.agenda_horas_cambian(); end if;
  return jsonb_build_object('ok', true);
end $$;

-- Cada cuánto se lee un calendario: cada dos minutos si su dueña tiene llamadas por venir (también las que esperan su evento) o si Google acaba
-- de fallar, para saber pronto que ha vuelto. Si no, cada media hora.
create or replace function public.agenda_cada_cuanto(_calendario text) returns interval
language sql stable security definer set search_path = public as $$
  select case when exists (select 1 from public.agenda_cola q where q.id = 1 and q.google_desde is not null)
                or exists (select 1 from public.agenda_reservas r left join public.agenda_closers k on k.id = r.closer_id
                           where r.estado = 'reservada' and r.inicio > now()
                             and ((r.google_calendario = _calendario and r.google_evento_id is not null) or (k.calendario = _calendario and r.asignacion <> 'asignada')))
              then interval '2 minutes' else interval '30 minutes' end
$$;

-- Los calendarios que toca leer, con sus llamadas por venir: cada 2 minutos si tiene alguna y, si no, cada 30, para saber que el permiso
-- de Google sigue en pie antes de que alguien reserve.
create or replace function public.agenda_calendarios_por_leer(_p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare v jsonb;
begin
  with suyas as (
    select r.google_calendario as calendario, min(r.creada_en) as primera,
           jsonb_agg(jsonb_build_object('id', r.id, 'google_evento_id', r.google_evento_id, 'inicio', r.inicio, 'fin', r.fin, 'email', lower(r.email), 'respuesta_google', r.respuesta_google)) as reservas
    from public.agenda_reservas r
    where r.estado = 'reservada' and r.inicio > now() and r.asignacion = 'asignada' and r.google_evento_id is not null and r.google_calendario is not null
    group by r.google_calendario),
  todos as (
    select k.calendario from public.agenda_closers k where k.calendario is not null and k.activo
    union select s.calendario from suyas s),
  tocan as (
    insert into public.agenda_calendarios_leidos as l (calendario, intentado_en)
    select t.calendario, now() from todos t
    on conflict (calendario) do update set intentado_en = excluded.intentado_en
      where l.intentado_en <= now() - public.agenda_cada_cuanto(l.calendario)
    returning l.calendario, l.leido_en)
  select coalesce(jsonb_agg(jsonb_build_object('calendario', t.calendario, 'reservas', coalesce(s.reservas, '[]'::jsonb),
           -- Dos minutos de más hacia atrás, por si el reloj de Google va por detrás. Google no guarda los cambios de más de unas semanas.
           'desde', greatest(now() - interval '20 days', least(coalesce(t.leido_en, s.primera, now()), now()) - interval '2 minutes'))), '[]'::jsonb)
    into v from tocan t left join suyas s on s.calendario = t.calendario;
  return v;
end $$;

-- Cómo ha ido la lectura de un calendario. `hasta`: leído entero hasta ese momento. `pronto`: ha quedado algo por mirar y se vuelve dentro
-- de un minuto. `cambios`: hay eventos tocados, así que las páginas abiertas vuelven a pedir las horas. `problema`: por qué no se ha podido.
create or replace function public.agenda_calendario_leido(_p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare v_problema text := left(nullif(_p ->> 'problema', ''), 500);
begin
  update public.agenda_calendarios_leidos l set
    leido_en = case when nullif(_p ->> 'hasta', '') is null then l.leido_en else greatest(l.leido_en, (_p ->> 'hasta')::timestamptz) end,
    intentado_en = case when coalesce((_p ->> 'pronto')::boolean, false) then now() - interval '1 minute' else l.intentado_en end,
    problema = v_problema,
    problema_desde = case when v_problema is null then null else coalesce(l.problema_desde, now()) end
  where l.calendario = _p ->> 'calendario';
  if coalesce((_p ->> 'cambios')::boolean, false) then perform public.agenda_horas_cambian(); end if;
  return jsonb_build_object('ok', true);
end $$;

-- Si su dueña arrastra una llamada en su calendario encima de otra, manda su calendario: la base lo guarda tal cual (`forzar`).
create or replace function public.agenda_sin_solape() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_tope integer; v_zona text;
begin
  if new.closer_id is null or new.estado <> 'reservada' then return new; end if;
  if coalesce(current_setting('agenda.forzar', true), '') = '1' then return new; end if;
  if tg_op = 'UPDATE' and old.estado = 'reservada' and old.closer_id is not distinct from new.closer_id
     and old.inicio = new.inicio and old.fin = new.fin and old.margen_antes = new.margen_antes
     and old.margen_despues = new.margen_despues then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtext('agenda_closer'), hashtext(new.closer_id::text));
  if exists (
    select 1 from public.agenda_reservas o
    where o.closer_id = new.closer_id and o.estado = 'reservada' and o.id <> new.id
      and (
        (new.inicio < o.fin + make_interval(mins => o.margen_despues) and o.inicio - make_interval(mins => o.margen_antes) < new.fin)
        or (new.inicio - make_interval(mins => new.margen_antes) < o.fin and o.inicio < new.fin + make_interval(mins => new.margen_despues))
      )) then
    raise exception 'Esa persona ya tiene una llamada que se pisa con esta' using errcode = 'unique_violation';
  end if;
  -- El máximo al día se cuenta con el candado puesto: así no entran de más las que reservan a la vez.
  if tg_op = 'INSERT' then
    select k.tope_dia, k.zona into v_tope, v_zona from public.agenda_closers k where k.id = new.closer_id;
    if v_tope > 0 and (select count(*) from public.agenda_reservas o where o.closer_id = new.closer_id and o.estado = 'reservada'
         and (o.inicio at time zone v_zona)::date = (new.inicio at time zone v_zona)::date) >= v_tope then
      raise exception 'Esa persona ha llegado a su máximo de llamadas de ese día' using errcode = 'unique_violation';
    end if;
    select e.tope_dia, e.zona into v_tope, v_zona from public.agenda_eventos e where e.id = new.evento_id;
    if v_tope > 0 then
      perform pg_advisory_xact_lock(hashtext('agenda_evento'), hashtext(new.evento_id::text));
      if (select count(*) from public.agenda_reservas o where o.evento_id = new.evento_id and o.estado = 'reservada'
           and (o.inicio at time zone v_zona)::date = (new.inicio at time zone v_zona)::date) >= v_tope then
        raise exception 'El evento ha llegado a su máximo de llamadas de ese día' using errcode = 'unique_violation';
      end if;
    end if;
  end if;
  return new;
end $$;

-- Cambia campos de una reserva. Además de `si_estado`: `si_inicio` y `si_evento` (solo si sigue a esa hora y con ese evento de Google, para
-- que dos cambios a la vez no se deshagan el uno al otro), `forzar` (aunque se pise con otra llamada) y `correos` (los que causa el cambio:
-- se guardan en la misma operación, así que quien reservó se entera aunque el servidor se corte justo después).
create or replace function public.agenda_reserva_actualizar(_p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  c jsonb := coalesce(_p -> 'campos', '{}'::jsonb);
  v public.agenda_reservas;
begin
  begin
    if coalesce((_p ->> 'forzar')::boolean, false) then perform set_config('agenda.forzar', '1', true); end if;
    update public.agenda_reservas r set
      closer_id = case when c ? 'closer_id' then nullif(c ->> 'closer_id', '')::uuid else r.closer_id end,
      meet_url = case when c ? 'meet_url' then c ->> 'meet_url' else r.meet_url end,
      google_evento_id = case when c ? 'google_evento_id' then c ->> 'google_evento_id' else r.google_evento_id end,
      google_calendario = case when c ? 'google_calendario' then c ->> 'google_calendario' else r.google_calendario end,
      asignacion = case when c ? 'asignacion' then nullif(c ->> 'asignacion', '') else r.asignacion end,
      asignacion_error = case when c ? 'asignacion_error' then left(c ->> 'asignacion_error', 500) else r.asignacion_error end,
      estado = case when c ? 'estado' then c ->> 'estado' else r.estado end,
      resultado = case when c ? 'resultado' then nullif(c ->> 'resultado', '') else r.resultado end,
      respuesta_google = case when c ? 'respuesta_google' then nullif(c ->> 'respuesta_google', '') else r.respuesta_google end,
      forzada = case when coalesce((_p ->> 'forzar')::boolean, false) then true when c ? 'inicio' or c ? 'closer_id' then false else r.forzada end,
      inicio = case when c ? 'inicio' then (c ->> 'inicio')::timestamptz else r.inicio end,
      fin = case when c ? 'fin' then (c ->> 'fin')::timestamptz else r.fin end,
      cancelada_en = case when c ->> 'estado' = 'cancelada' and r.estado <> 'cancelada' then now()
                          when c ->> 'estado' = 'reservada' then null else r.cancelada_en end,
      cancelada_por = case when c ? 'cancelada_por' then c ->> 'cancelada_por' else r.cancelada_por end,
      motivo_cancelacion = case when c ? 'motivo_cancelacion' then left(nullif(btrim(c ->> 'motivo_cancelacion'), ''), 500) else r.motivo_cancelacion end,
      -- Un cambio que deja su parte de Google por hacer empieza a contar los intentos de nuevo.
      google_intentos = case when c ->> 'asignacion' in ('asignando', 'asignada') and (c ? 'inicio' or c ? 'closer_id' or c ? 'google_evento_id') then 0 else r.google_intentos end,
      google_proximo = case when c ->> 'asignacion' in ('asignando', 'asignada') and (c ? 'inicio' or c ? 'closer_id' or c ? 'google_evento_id') then null else r.google_proximo end
    where r.id = (_p ->> 'id')::uuid
      and (nullif(_p ->> 'si_estado', '') is null or r.estado = _p ->> 'si_estado')
      and (nullif(_p ->> 'si_inicio', '') is null or r.inicio = (_p ->> 'si_inicio')::timestamptz)
      and (nullif(_p ->> 'si_evento', '') is null or r.google_evento_id = _p ->> 'si_evento')
    returning r.* into v;
    perform set_config('agenda.forzar', '', true);
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'repetida', true);
  end;
  if v.id is null then return jsonb_build_object('ok', false, 'repetida', false); end if;
  if jsonb_typeof(_p -> 'correos') = 'array' then
    begin
      perform public.agenda_correos_encolar(jsonb_build_object('filas', _p -> 'correos'));
    exception when others then
      -- Un correo que no vale no impide el cambio.
      raise warning 'agenda: no se han podido programar los correos de un cambio: %', sqlerrm;
    end;
  end if;
  return jsonb_build_object('ok', true, 'reserva', to_jsonb(v));
end $$;

-- ───────────────────────── 4. Si se llenan los días que se ofrecen ─────────────────────────

-- Hasta cuántos días se puede llegar cuando los de `dias_vista` se quedan casi sin horas. null: nunca se pasa de `dias_vista`.
alter table public.agenda_eventos add column if not exists dias_vista_max integer;
alter table public.agenda_eventos drop constraint if exists agenda_eventos_dias_vista_max_valido;
alter table public.agenda_eventos add constraint agenda_eventos_dias_vista_max_valido check (dias_vista_max is null or dias_vista_max between 1 and 365);

create or replace function public.agenda_datos(_p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  e public.agenda_eventos;
  v_desde timestamptz;
  v_hasta timestamptz;
begin
  select * into e from public.agenda_eventos where slug = _p ->> 'slug';
  if not found then return null; end if;
  v_desde := coalesce((_p ->> 'desde')::timestamptz, now() - interval '1 day');
  v_hasta := coalesce((_p ->> 'hasta')::timestamptz, now() + make_interval(days => greatest(e.dias_vista, coalesce(e.dias_vista_max, 0)) + 2));
  return jsonb_build_object(
    'evento', public.agenda_evento_json(e),
    'equipo', coalesce((
      select jsonb_agg(public.agenda_closer_json(c) || public.agenda_horario_json(c.id) order by c.nombre)
      from public.agenda_closers c
      join public.agenda_evento_closers ec on ec.closer_id = c.id
      where ec.evento_id = e.id and ec.activo and c.activo), '[]'::jsonb),
    'calendarios_equipo', coalesce((
      select jsonb_agg(distinct c.calendario) from public.agenda_closers c where c.calendario is not null), '[]'::jsonb),
    'reservas', coalesce((
      select jsonb_agg(jsonb_build_object('id', r.id, 'inicio', r.inicio, 'fin', r.fin, 'closer_id', r.closer_id,
                                          'evento_id', r.evento_id, 'margen_antes', r.margen_antes, 'margen_despues', r.margen_despues))
      from public.agenda_reservas r
      where r.estado = 'reservada' and r.fin > v_desde and r.inicio < v_hasta
        and (r.closer_id in (select ec.closer_id from public.agenda_evento_closers ec where ec.evento_id = e.id)
             or (r.closer_id is null and r.evento_id = e.id))), '[]'::jsonb),
    'ajustes', public.agenda_ajustes_json(),
    'version', (select case when v.is_called then v.last_value else 0 end from public.agenda_version v),
    'leido', coalesce((
      select jsonb_agg(jsonb_build_object('clave', g.clave, 'en', g.en, 'datos', g.datos))
      from public.agenda_google_leido g where g.que in ('lista', e.id::text) and g.en > now() - interval '1 day'), '[]'::jsonb));
end $$;

-- El campo nuevo se guarda con los demás del evento, sin volver a escribir agenda_evento_guardar entera. Con `como`, el de otro evento (al
-- duplicarlo).
create or replace function public.agenda_evento_dias(_p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare v_max integer;
begin
  begin
    v_max := case when nullif(_p ->> 'como', '') is null then nullif(_p ->> 'dias_vista_max', '')::int
                  else (select o.dias_vista_max from public.agenda_eventos o where o.id = (_p ->> 'como')::uuid) end;
    update public.agenda_eventos e set dias_vista_max = case when v_max > e.dias_vista then v_max end where e.id = (_p ->> 'id')::uuid;
  exception when check_violation or invalid_text_representation or numeric_value_out_of_range then
    return jsonb_build_object('ok', false, 'error', 'Los días de más van de 1 a 365.');
  end;
  return jsonb_build_object('ok', true, 'evento', (select public.agenda_evento_json(e) from public.agenda_eventos e where e.id = (_p ->> 'id')::uuid));
end $$;

-- ───────────────────────── 5. Qué le falla a la agenda ─────────────────────────

-- ¿Hay algo que hacer? pg_cron lo pregunta cada pocos segundos y llama a la función solo si sí (supabase/cron.sql).
create or replace function public.agenda_hay_trabajo() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select q.turno_hasta is null or q.turno_hasta < now() from public.agenda_cola q where q.id = 1), true) and (
    (exists (select 1 from public.agenda_correos c
             where (c.estado = 'pendiente' and c.enviar_en <= now()) or (c.estado = 'enviando' and c.tomado_en < now() - interval '5 minutes'))
      and not exists (select 1 from public.agenda_cola q where q.id = 1 and q.correo_hasta > now()))
    or exists (select 1 from public.agenda_faltas() f where f.desde <= now())
    or exists (select 1 from public.agenda_eventos_por_borrar b where b.proximo <= now() and b.inicio > now())
    or exists (select 1 from public.agenda_reservas_con_evento_suelto())
    or exists (select 1 from public.agenda_closers k left join public.agenda_calendarios_leidos l on l.calendario = k.calendario
               where k.calendario is not null and k.activo
                 and (l.calendario is null or l.intentado_en <= now() - public.agenda_cada_cuanto(k.calendario))))
$$;

-- La clave de la cola, para que la propia agenda la ponga en marcha: después de cada reserva (`ya`) y, si el reloj de la base se para, con
-- cada visita. Sin trabajo pendiente, null.
create or replace function public.agenda_cola_llave(_p jsonb) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('clave', (
    select c.valor from public.agenda_claves c
    where c.nombre = 'cola' and public.agenda_hay_trabajo()
      and (coalesce((_p ->> 'ya')::boolean, false)
           or not exists (select 1 from public.agenda_cola q where q.id = 1 and q.vuelta_en > now() - interval '3 minutes'))))
$$;

-- Lo que hay que saber, cada fallo con su texto para el panel y desde cuándo. Sin datos de nadie. `que`: cola, correo_permiso,
-- correo_tope, correos_error, google_permiso, google, calendario, sin_evento.
create or replace function public.agenda_salud(_p jsonb default '{}'::jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  q public.agenda_cola;
  z text := coalesce((select e.zona from public.agenda_eventos e where e.activo order by e.orden, e.creado_en limit 1), 'Europe/Madrid');
  esperan integer;
  atraso timestamptz;
  sin_evento integer;
  errores integer;
  p jsonb := '[]'::jsonb;
begin
  select * into q from public.agenda_cola where id = 1;
  select count(*), min(c.enviar_en) into esperan, atraso from public.agenda_correos c where c.estado in ('pendiente', 'enviando') and c.enviar_en <= now();
  if atraso < now() - interval '10 minutes' and coalesce(q.vuelta_en, '-infinity') < now() - interval '10 minutes' then
    p := p || jsonb_build_object('que', 'cola', 'desde', atraso, 'texto', format('Los correos y los recordatorios están parados desde el %s: la tarea que los envía no se está ejecutando.', to_char(atraso at time zone z, 'DD/MM "a las" HH24:MI')));
  end if;
  if q.correo_tipo = 'permiso' then
    p := p || jsonb_build_object('que', 'correo_permiso', 'desde', q.correo_desde, 'texto', format('No sale ningún correo desde el %s: la cuenta ha perdido el permiso para enviarlos. Hay que volver a conectarla.', to_char(q.correo_desde at time zone z, 'DD/MM "a las" HH24:MI')));
  elsif q.correo_tipo = 'tope' and q.correo_hasta > now() + interval '5 minutes' then
    p := p || jsonb_build_object('que', 'correo_tope', 'desde', q.correo_desde, 'texto', format('La cuenta de correo ha llegado a su tope de envíos del día. %s y %s solos a partir del %s.',
      case when esperan = 1 then 'Espera 1 correo' else format('Esperan %s correos', esperan) end, case when esperan = 1 then 'sale' else 'salen' end, to_char(q.correo_hasta at time zone z, 'DD/MM "a las" HH24:MI')));
  end if;
  if q.google_tipo = 'permiso' then
    p := p || jsonb_build_object('que', 'google_permiso', 'desde', q.google_desde, 'texto', format('La agenda no puede entrar en Google Calendar desde el %s. Las llamadas se guardan, pero sin su evento y sin su enlace. Hay que volver a conectar la cuenta de Google.', to_char(q.google_desde at time zone z, 'DD/MM "a las" HH24:MI')));
  elsif q.google_desde < now() - interval '15 minutes' then
    p := p || jsonb_build_object('que', 'google', 'desde', q.google_desde, 'texto', format('Google Calendar falla desde el %s. La agenda lo sigue intentando.', to_char(q.google_desde at time zone z, 'DD/MM "a las" HH24:MI')));
  end if;
  select p || coalesce(jsonb_agg(jsonb_build_object('que', 'calendario', 'desde', l.problema_desde, 'texto', l.problema) order by l.problema_desde), '[]'::jsonb)
    into p from public.agenda_calendarios_leidos l where l.problema is not null and q.google_tipo is distinct from 'permiso';
  select count(*) into sin_evento from public.agenda_faltas() f join public.agenda_reservas r on r.id = f.id
   where f.falta in ('evento', 'enlace') and r.creada_en < now() - interval '15 minutes' and r.inicio > now() and not r.es_prueba;
  if sin_evento > 0 then
    p := p || jsonb_build_object('que', 'sin_evento', 'desde', null, 'texto', case when sin_evento = 1 then '1 llamada por venir no tiene su enlace.' else format('%s llamadas por venir no tienen su enlace.', sin_evento) end);
  end if;
  select count(*) into errores from public.agenda_correos c join public.agenda_reservas r on r.id = c.reserva_id
   where c.estado = 'error' and c.para = 'persona' and c.creado_en > now() - interval '7 days' and r.estado = 'reservada' and r.inicio > now() and not r.es_prueba;
  if errores > 0 then
    p := p || jsonb_build_object('que', 'correos_error', 'desde', null, 'texto', case when errores = 1 then '1 correo no ha llegado a su destino: puede que la dirección esté mal escrita.' else format('%s correos no han llegado a su destino: puede que las direcciones estén mal escritas.', errores) end);
  end if;
  -- Los avisos de tu CRM: si existe public.agenda_salud_propia(), que devuelve una lista como esta, salen con los demás.
  if to_regprocedure('public.agenda_salud_propia()') is not null then
    begin
      execute 'select $1 || coalesce(public.agenda_salud_propia(), ''[]''::jsonb)' into p using p;
    exception when others then
      p := p || jsonb_build_object('que', 'propia', 'desde', null, 'texto', 'Los avisos del CRM no se pueden leer: ' || left(sqlerrm, 200));
    end;
  end if;
  return jsonb_build_object('ok', jsonb_array_length(p) = 0, 'problemas', p);
end $$;

-- ───────────────────────── 6. El aviso en directo, solo cuando cambian las horas ─────────────────────────

-- Cada aviso llega a todas las páginas abiertas, y Supabase reparte 100 mensajes por segundo en el plan gratis: con cien páginas, un aviso
-- por segundo. Por eso:
--   · Que una llamada pase de «asignando» a «asignada» no cambia ninguna hora libre: ese aviso va marcado «panel» y las páginas de reservar
--     no lo escuchan.
--   · En una ráfaga sale un aviso cada dos segundos. Cada página vuelve a pedir las horas al recibirlo y otra vez unos segundos después
--     (src/agenda/pulso.ts), así que también ve lo que cambió entre medias.
create or replace function public.agenda_pulso_latir() returns trigger
language plpgsql security definer set search_path = public as $$
declare v text := coalesce(tg_argv[0], tg_table_name);
begin
  begin
    if not exists (select 1 from public.agenda_pulso p where p.cuando > now() - interval '2 seconds' and (p.tabla <> 'panel' or v = 'panel')) then
      insert into public.agenda_pulso (tabla) values (v);
    end if;
    if random() < 0.02 then
      delete from public.agenda_pulso p
      where p.id in (select x.id from public.agenda_pulso x where x.cuando < now() - interval '1 hour'
                     order by x.id limit 500 for update skip locked);
    end if;
  exception when others then
    null;
  end;
  return null;
end $$;

drop trigger if exists agenda_pulso_reserva_cambio on public.agenda_reservas;
create trigger agenda_pulso_reserva_cambio after update on public.agenda_reservas
  for each row
  when (old.estado is distinct from new.estado or old.inicio is distinct from new.inicio or old.fin is distinct from new.fin
        or old.closer_id is distinct from new.closer_id)
  execute function public.agenda_pulso_latir();
drop trigger if exists agenda_pulso_reserva_panel on public.agenda_reservas;
create trigger agenda_pulso_reserva_panel after update on public.agenda_reservas
  for each row
  when (old.estado is not distinct from new.estado and old.inicio is not distinct from new.inicio and old.fin is not distinct from new.fin
        and old.closer_id is not distinct from new.closer_id
        and (old.asignacion is distinct from new.asignacion or old.resultado is distinct from new.resultado or old.respuesta_google is distinct from new.respuesta_google))
  execute function public.agenda_pulso_latir('panel');

-- ───────────────────────── 7. Dos reservas de la misma persona en el mismo instante ─────────────────────────

-- Desde el móvil y desde el ordenador, por ejemplo. Las de una misma persona entran de una en una y cada una queda fechada después de la
-- anterior: la última ve siempre a las demás y agenda_liberar_otras las quita, así que se queda una sola.
create or replace function public.agenda_reserva_insertar(_p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  v_id uuid;
  v_envio uuid;
  v_n integer;
  v_antes timestamptz;
begin
  perform pg_advisory_xact_lock(hashtext('agenda_persona'), hashtext((_p ->> 'evento_id') || ' ' || lower(btrim(_p ->> 'email'))));
  select max(r.creada_en) into v_antes from public.agenda_reservas r
   where lower(r.email) = lower(btrim(_p ->> 'email')) and r.evento_id = (_p ->> 'evento_id')::uuid;
  begin
    if nullif(_p ->> 'liberar', '') is not null then
      update public.agenda_reservas
         set estado = 'cancelada', cancelada_en = now(), cancelada_por = 'cambio_de_hora'
       where id = (_p ->> 'liberar')::uuid and estado = 'reservada';
      get diagnostics v_n = row_count;
      if v_n = 0 then
        raise exception 'La reserva que se cambia de hora ya no está viva' using errcode = 'unique_violation';
      end if;
    end if;
    insert into public.agenda_reservas (
      evento_id, closer_id, inicio, fin, margen_antes, margen_despues, nombre, email, telefono, zona, respuestas,
      gestion_token, clave_envio, es_prueba, origen, asignacion, reagendada_de, creada_en)
    values (
      (_p ->> 'evento_id')::uuid, nullif(_p ->> 'closer_id', '')::uuid, (_p ->> 'inicio')::timestamptz, (_p ->> 'fin')::timestamptz,
      coalesce((_p ->> 'margen_antes')::int, 0), coalesce((_p ->> 'margen_despues')::int, 0),
      btrim(_p ->> 'nombre'), lower(btrim(_p ->> 'email')), nullif(btrim(coalesce(_p ->> 'telefono', '')), ''), nullif(_p ->> 'zona', ''),
      coalesce(_p -> 'respuestas', '{}'::jsonb), _p ->> 'gestion_token', nullif(_p ->> 'clave_envio', ''),
      coalesce((_p ->> 'es_prueba')::boolean, false)
        or exists (select 1 from public.agenda_closers c where c.email = lower(btrim(_p ->> 'email')))
        or exists (select 1 from public.agenda_equipo q where q.email = lower(btrim(_p ->> 'email'))),
      coalesce(_p -> 'origen', '{}'::jsonb), nullif(_p ->> 'asignacion', ''),
      nullif(_p ->> 'reagendada_de', '')::uuid, greatest(now(), v_antes + interval '1 microsecond'))
    returning id into v_id;
  exception when unique_violation then
    select r.id into v_envio from public.agenda_reservas r where r.clave_envio = nullif(_p ->> 'clave_envio', '') limit 1;
    return jsonb_build_object('ok', false, 'repetida', v_envio is null, 'envio', v_envio);
  end;
  return jsonb_build_object('ok', true, 'id', v_id);
end $$;

-- Quién es la misma persona: mismo correo y, además, el mismo teléfono o el mismo nombre de pila. Quien reserva para una amiga con su propio
-- correo, o escribe el de otra persona, no le quita la llamada que ya tenía.
create or replace function public.agenda_de_pila(_nombre text) returns text
language sql immutable set search_path = public as $$
  select translate(lower(split_part(btrim(coalesce(_nombre, '')), ' ', 1)), 'áàäâãéèëêíìïîóòöôõúùüûñç', 'aaaaaeeeeiiiiooooouuuunc')
$$;
create or replace function public.agenda_liberar_otras(_p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  n public.agenda_reservas;
  v jsonb;
begin
  select * into n from public.agenda_reservas where id = (_p ->> 'nueva')::uuid;
  if not found then return '[]'::jsonb; end if;
  with fuera as (
    update public.agenda_reservas r
       set estado = 'cancelada', cancelada_en = now(), cancelada_por = 'nueva_reserva'
     where r.evento_id = (_p ->> 'evento_id')::uuid and lower(r.email) = lower(btrim(_p ->> 'email'))
       and r.estado = 'reservada' and r.id <> n.id and r.inicio > now()
       and (r.creada_en, r.id) < (n.creada_en, n.id)
       and (r.telefono is null or n.telefono is null or r.telefono = n.telefono or public.agenda_de_pila(r.nombre) = public.agenda_de_pila(n.nombre))
    returning r.id, r.google_calendario, r.google_evento_id, r.closer_id, r.inicio)
  select coalesce(jsonb_agg(to_jsonb(fuera)), '[]'::jsonb) into v from fuera;
  return v;
end $$;

-- ───────────────────────── Permisos: solo el servidor ─────────────────────────

alter table public.agenda_cola enable row level security;
alter table public.agenda_calendarios_leidos enable row level security;
alter table public.agenda_google_leido enable row level security;

do $$
declare
  f record;
  t text;
  con_roles boolean := (select count(*) = 3 from pg_roles where rolname in ('anon', 'authenticated', 'service_role'));
begin
  for f in select p.oid::regprocedure as firma from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname = any (array[
             'agenda_faltas', 'agenda_reservas_a_medias', 'agenda_evento_a_medias', 'agenda_reservas_con_evento_suelto', 'agenda_eventos_sobrantes_tomar', 'agenda_cola_turno', 'agenda_cola_soltar', 'agenda_cola_apuntar', 'agenda_correo_orden',
             'agenda_correos_encolar', 'agenda_correos_tomar', 'agenda_correos_devolver', 'agenda_correos_liberar', 'agenda_correos_resultado', 'agenda_calendarios_por_leer',
             'agenda_calendario_leido', 'agenda_sin_solape', 'agenda_reserva_actualizar', 'agenda_datos', 'agenda_evento_dias', 'agenda_hay_trabajo',
             'agenda_salud', 'agenda_pulso_latir', 'agenda_horas_cambian', 'agenda_evento_soltado', 'agenda_evento_sobrante_borrado',
             'agenda_cola_llave', 'agenda_cada_cuanto', 'agenda_reserva_insertar', 'agenda_google_guardar', 'agenda_google_por_leer',
             'agenda_de_pila', 'agenda_liberar_otras']) loop
    execute format('revoke all on function %s from public', f.firma);
    if con_roles then
      execute format('revoke all on function %s from anon, authenticated', f.firma);
      execute format('grant execute on function %s to service_role', f.firma);
    end if;
  end loop;
  foreach t in array array['agenda_cola', 'agenda_calendarios_leidos', 'agenda_google_leido'] loop
    execute format('revoke all on public.%I from public', t);
    if con_roles then
      execute format('revoke all on public.%I from anon, authenticated', t);
      execute format('grant all on public.%I to service_role', t);
    end if;
  end loop;
  revoke all on sequence public.agenda_version from public;
  if con_roles then
    revoke all on sequence public.agenda_version from anon, authenticated;
    grant all on sequence public.agenda_version to service_role;
  end if;
end $$;
