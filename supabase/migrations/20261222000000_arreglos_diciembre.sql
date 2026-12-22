-- Arreglos de diciembre. Va después de 20261206000000_arreglos_revision.sql. Se puede ejecutar las veces que haga falta
-- (todo es `create or replace`, `if not exists` o `on conflict do nothing`) y no borra ningún dato.
--
--   1. El enlace de los correos lleva a la llamada que vale y las cifras del panel son las de quien mira.
--   2. La clave de la cola de correos, creada por la propia base.
--   3. Los eventos de Google que sobran y las reservas que quedaron a medias.
--   4. Las horas desde el calendario de cada persona (apagado de serie).

-- ───────────────────────── 1. La llamada que vale y las cifras ─────────────────────────

create index if not exists agenda_reservas_reagendada on public.agenda_reservas (reagendada_de) where reagendada_de is not null;

-- Por su clave de gestión (el enlace de los correos) se llega siempre a la llamada que vale: cada cambio de hora guarda una
-- reserva nueva con otra clave, y el enlace del primer correo tiene que llevar a la hora de ahora, no a la de antes.
create or replace function public.agenda_reserva_leer(_p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_id uuid;
  v_siguiente uuid;
begin
  if nullif(_p ->> 'id', '') is not null then
    select r.id into v_id from public.agenda_reservas r where r.id = (_p ->> 'id')::uuid;
  elsif nullif(_p ->> 'token', '') is not null then
    select r.id into v_id from public.agenda_reservas r where r.gestion_token = _p ->> 'token';
    -- El tope es solo un seguro: nadie cambia de hora cien veces la misma llamada.
    for _paso in 1..100 loop
      select n.id into v_siguiente
      from public.agenda_reservas r
      join public.agenda_reservas n on n.reagendada_de = r.id
      where r.id = v_id and r.estado = 'cancelada' and r.cancelada_por = 'cambio_de_hora'
      order by n.creada_en desc
      limit 1;
      exit when v_siguiente is null;
      v_id := v_siguiente;
    end loop;
  elsif nullif(_p ->> 'clave_envio', '') is not null then
    select r.id into v_id from public.agenda_reservas r where r.clave_envio = _p ->> 'clave_envio';
  end if;
  if v_id is null then return null; end if;
  return public.agenda_reserva_contexto(v_id);
end $$;

-- Todo lo que pinta el panel de una vez: eventos (con quién los atiende), equipo con su horario, cuentas del panel y
-- ajustes, más las cifras de arriba. Con `solo_mias`, las cifras son las de esa persona (`closer_id`), para que la de
-- «por venir» diga lo mismo que su lista.
create or replace function public.agenda_panel(_p jsonb default '{}'::jsonb) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'eventos', coalesce((
      select jsonb_agg(public.agenda_evento_json(e) || jsonb_build_object(
               'closers', coalesce((select jsonb_agg(ec.closer_id) from public.agenda_evento_closers ec where ec.evento_id = e.id and ec.activo), '[]'::jsonb),
               'proximas', (select count(*) from public.agenda_reservas r where r.evento_id = e.id and r.estado = 'reservada' and r.fin > now() and not r.es_prueba))
             order by e.orden, e.creado_en)
      from public.agenda_eventos e), '[]'::jsonb),
    'closers', coalesce((
      select jsonb_agg(public.agenda_closer_json(c) || public.agenda_horario_json(c.id) || jsonb_build_object(
               'eventos', coalesce((select jsonb_agg(ec.evento_id) from public.agenda_evento_closers ec where ec.closer_id = c.id and ec.activo), '[]'::jsonb),
               'proximas', (select count(*) from public.agenda_reservas r where r.closer_id = c.id and r.estado = 'reservada' and r.fin > now() and not r.es_prueba))
             order by c.nombre)
      from public.agenda_closers c), '[]'::jsonb),
    'equipo', coalesce((select jsonb_agg(to_jsonb(q) order by q.rol, q.email) from public.agenda_equipo q), '[]'::jsonb),
    'ajustes', public.agenda_ajustes_json(),
    'cifras', jsonb_build_object(
      'proximas', (select count(*) from public.agenda_reservas r where r.estado = 'reservada' and r.fin > now() and not r.es_prueba
                     and (not coalesce((_p ->> 'solo_mias')::boolean, false) or r.closer_id = nullif(_p ->> 'closer_id', '')::uuid)),
      'sin_closer', case when coalesce((_p ->> 'solo_mias')::boolean, false) then 0 else
                     (select count(*) from public.agenda_reservas r where r.estado = 'reservada' and r.asignacion = 'sin_closer' and r.fin > now() - interval '1 day') end,
      'correos_error', case when coalesce((_p ->> 'solo_mias')::boolean, false) then 0 else
                     (select count(*) from public.agenda_correos c where c.estado = 'error' and c.creado_en > now() - interval '7 days') end))
$$;

-- ───────────────────────── 2. La clave ─────────────────────────

-- La crea la propia base al azar y no sale de ella: pg_cron la manda en la cabecera x-agenda-clave y el servidor pregunta
-- aquí si es la buena. Así no hay que copiar ninguna clave a mano en los secretos de las funciones.

create table if not exists public.agenda_claves (
  nombre text primary key,
  valor text not null check (length(valor) >= 32),
  creada_en timestamptz not null default now()
);

insert into public.agenda_claves (nombre, valor)
values ('cola', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
on conflict (nombre) do nothing;

create or replace function public.agenda_cola_clave(_p jsonb) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('ok', exists (
    select 1 from public.agenda_claves c
    where c.nombre = 'cola' and sha256(convert_to(c.valor, 'UTF8')) = sha256(convert_to(coalesce(_p ->> 'clave', ''), 'UTF8'))
  ))
$$;

-- ───────────────────────── 3. Los eventos de Google por borrar ─────────────────────────

-- Cuando una llamada se cancela, cambia de hora o pasa a otra persona, su evento de antes se borra del calendario. Si Google
-- falla justo entonces, el evento se apunta aquí y la cola lo vuelve a intentar hasta que se borra o la llamada pasa. Sin esto
-- se quedaría en el calendario como «Ocupado», quitando un hueco libre.
create table if not exists public.agenda_eventos_por_borrar (
  calendario text not null,
  evento_google text not null,
  avisar boolean not null default true,
  reserva_id uuid,
  inicio timestamptz not null,
  intentos integer not null default 0,
  proximo timestamptz not null default now(),
  creado_en timestamptz not null default now(),
  primary key (calendario, evento_google)
);

create or replace function public.agenda_evento_sobrante_apuntar(_p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
begin
  insert into public.agenda_eventos_por_borrar (calendario, evento_google, avisar, reserva_id, inicio)
  values (_p ->> 'calendario', _p ->> 'evento_google', coalesce((_p ->> 'avisar')::boolean, true),
          nullif(_p ->> 'reserva_id', '')::uuid, (_p ->> 'inicio')::timestamptz)
  on conflict (calendario, evento_google) do nothing;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.agenda_evento_sobrante_borrado(_p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
begin
  delete from public.agenda_eventos_por_borrar b
   where b.calendario = _p ->> 'calendario' and b.evento_google = _p ->> 'evento_google';
  return jsonb_build_object('ok', true);
end $$;

-- Toma los eventos que toca borrar ahora. Antes recoge los de las reservas canceladas que todavía conservan el suyo dos
-- minutos después (el servidor se cortó antes de borrarlo). El evento que ya usa otra reserva viva no se toca: es el de un
-- cambio de hora que se movió de sitio. Cada intento deja el siguiente para dentro de diez minutos.
create or replace function public.agenda_eventos_sobrantes_tomar(_p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare v jsonb;
begin
  with sueltas as (
    select r.id, r.google_calendario, r.google_evento_id, r.inicio, e.invitar_google
    from public.agenda_reservas r
    join public.agenda_eventos e on e.id = r.evento_id
    where r.estado = 'cancelada' and r.google_evento_id is not null and r.google_calendario is not null
      and r.cancelada_en < now() - interval '2 minutes' and r.inicio > now()
    for update of r skip locked),
  apuntadas as (
    insert into public.agenda_eventos_por_borrar (calendario, evento_google, avisar, reserva_id, inicio)
    select s.google_calendario, s.google_evento_id, s.invitar_google, s.id, s.inicio from sueltas s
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

-- ───────────────────────── 3 bis. Las reservas a medias ─────────────────────────

-- Las reservas que el servidor guardó y no llegó a terminar (se cortó antes de crear su evento o de programar sus correos):
-- las que llevan cinco minutos «asignando» y las del último día a las que no se les ha programado la confirmación. Cada una se
-- toma como mucho una vez cada cinco minutos, porque al tocarla se pone al día su `actualizada_en`.
create or replace function public.agenda_reservas_a_medias(_p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare v jsonb;
begin
  with posibles as (
    select r.id, r.asignacion, r.creada_en, r.inicio, r.actualizada_en,
           not exists (select 1 from public.agenda_correos c
                       where c.reserva_id = r.id and c.plantilla in ('confirmacion', 'cambio')) as sin_correos
    from public.agenda_reservas r
    where r.estado = 'reservada' and r.actualizada_en < now() - interval '5 minutes'),
  elegidas as (
    select r.id, p.sin_correos
    from public.agenda_reservas r join posibles p on p.id = r.id
    where r.estado = 'reservada' and r.actualizada_en < now() - interval '5 minutes'
      and (p.asignacion = 'asignando' or (p.sin_correos and p.creada_en > now() - interval '1 day' and p.inicio > now()))
    order by r.actualizada_en
    limit greatest(1, least(50, coalesce((_p ->> 'limite')::int, 10)))
    for update of r skip locked),
  tomadas as (
    update public.agenda_reservas r set asignacion = r.asignacion from elegidas e where r.id = e.id
    returning r.id, e.sin_correos)
  select coalesce(jsonb_agg(public.agenda_reserva_contexto(t.id) || jsonb_build_object('sin_correos', t.sin_correos)), '[]'::jsonb)
    into v from tomadas t;
  return v;
end $$;

-- ───────────────────────── 4. Las horas desde el calendario ─────────────────────────

-- huecos_por: «horario» (las horas de la semana que se escriben en el panel, lo de siempre) o «calendario» (solo se reserva
-- dentro de los eventos marcados como «Libre» que se llamen como `nombre_hueco` en el Google Calendar de cada persona).
alter table public.agenda_ajustes add column if not exists huecos_por text not null default 'horario';
-- Al comparar no cuentan las mayúsculas, las tildes, los espacios ni los signos: hace falta al menos una letra o un número.
alter table public.agenda_ajustes add column if not exists nombre_hueco text not null default 'Hueco libre';

alter table public.agenda_ajustes drop constraint if exists agenda_ajustes_huecos_por_valido;
alter table public.agenda_ajustes add constraint agenda_ajustes_huecos_por_valido check (huecos_por in ('calendario', 'horario'));
alter table public.agenda_ajustes drop constraint if exists agenda_ajustes_nombre_hueco_valido;
alter table public.agenda_ajustes add constraint agenda_ajustes_nombre_hueco_valido
  check (length(nombre_hueco) between 3 and 60 and nombre_hueco ~ '[A-Za-z0-9]');

create or replace function public.agenda_ajustes_guardar(_p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare v_regla text;
begin
  begin
    update public.agenda_ajustes a set
      negocio = coalesce(_p ->> 'negocio', a.negocio),
      web = coalesce(rtrim(btrim(_p ->> 'web'), '/'), a.web),
      ruta_reservar = coalesce(nullif(rtrim(btrim(_p ->> 'ruta_reservar'), '/'), ''), a.ruta_reservar),
      remitente_nombre = coalesce(_p ->> 'remitente_nombre', a.remitente_nombre),
      responder_a = case when _p ? 'responder_a' then nullif(lower(btrim(_p ->> 'responder_a')), '') else a.responder_a end,
      firma = coalesce(_p ->> 'firma', a.firma),
      huecos_por = coalesce(_p ->> 'huecos_por', a.huecos_por),
      nombre_hueco = coalesce(btrim(_p ->> 'nombre_hueco'), a.nombre_hueco)
    where a.id = 1;
  exception when check_violation then
    get stacked diagnostics v_regla = constraint_name;
    if v_regla like 'agenda_ajustes_nombre_hueco%' then
      return jsonb_build_object('ok', false, 'error', 'El nombre del evento que abre hueco lleva entre 3 y 60 caracteres, con alguna letra.');
    end if;
    return jsonb_build_object('ok', false, 'error', 'Revisa la web (empieza por https://), la ruta (empieza por /) y el correo de respuesta.');
  end;
  return jsonb_build_object('ok', true, 'ajustes', public.agenda_ajustes_json());
end $$;

-- ───────────────────────── Permisos: solo el servidor ─────────────────────────

alter table public.agenda_claves enable row level security;
alter table public.agenda_eventos_por_borrar enable row level security;

do $$
declare
  f text;
  t text;
  con_roles boolean := (select count(*) = 3 from pg_roles where rolname in ('anon', 'authenticated', 'service_role'));
begin
  foreach f in array array['agenda_cola_clave', 'agenda_evento_sobrante_apuntar', 'agenda_evento_sobrante_borrado',
                           'agenda_eventos_sobrantes_tomar', 'agenda_reservas_a_medias'] loop
    execute format('revoke all on function public.%I(jsonb) from public', f);
    if con_roles then
      execute format('revoke all on function public.%I(jsonb) from anon, authenticated', f);
      execute format('grant execute on function public.%I(jsonb) to service_role', f);
    end if;
  end loop;
  foreach t in array array['agenda_claves', 'agenda_eventos_por_borrar'] loop
    execute format('revoke all on public.%I from public', t);
    if con_roles then
      execute format('revoke all on public.%I from anon, authenticated', t);
      execute format('grant all on public.%I to service_role', t);
    end if;
  end loop;
end $$;
