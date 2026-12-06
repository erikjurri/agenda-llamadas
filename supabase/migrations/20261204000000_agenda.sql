-- Agenda de llamadas: todo lo que necesita en la base de datos (Postgres 15 o más, Supabase o Lovable Cloud).
-- Se puede ejecutar más de una vez: solo crea lo que falta y reemplaza las funciones. Detalle en docs/ y AGENTS.md.
--
-- Tablas
--   agenda_ajustes          una fila: el negocio, la web, la firma de los correos
--   agenda_eventos          cada tipo de llamada (duración, reglas, preguntas, correos)
--   agenda_closers          las personas que atienden (su Google Calendar, su zona, su máximo al día)
--   agenda_horas            el horario de la semana de cada persona, varias franjas por día
--   agenda_fechas           las fechas con otras horas (o «ese día no»)
--   agenda_evento_closers   quién atiende cada evento
--   agenda_reservas         las reservas
--   agenda_correos          la cola de correos
--   agenda_equipo           quién entra al panel y con qué papel (admin o closer)
--   agenda_contadores       los topes por conexión y por correo
--   agenda_pulso            el aviso en directo de que algo cambió (sin datos personales)
--
-- Nadie de fuera lee ni escribe estas tablas: las funciones de borde usan la clave de servicio y llaman a las funciones
-- agenda_*, que reciben y devuelven JSON. Solo agenda_pulso se puede leer desde el navegador.

-- ───────────────────────── 1. Tablas ─────────────────────────

create table if not exists public.agenda_ajustes (
  id smallint primary key default 1 check (id = 1),
  negocio text not null default '',
  web text not null default '' check (web = '' or web ~ '^https?://[^\s/]+(/[^\s]*)?$'),
  ruta_reservar text not null default '/reservar' check (ruta_reservar ~ '^/[A-Za-z0-9/_-]*$'),
  remitente_nombre text not null default '',
  responder_a text check (responder_a is null or responder_a ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  firma text not null default '',
  actualizado_en timestamptz not null default now()
);
insert into public.agenda_ajustes (id) values (1) on conflict (id) do nothing;

create table if not exists public.agenda_eventos (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9]([a-z0-9-]{0,58}[a-z0-9])?$'),
  nombre text not null check (length(btrim(nombre)) between 1 and 120),
  descripcion text not null default '' check (length(descripcion) <= 3000),
  anfitrion text not null default '' check (length(anfitrion) <= 120),
  foto_url text check (foto_url is null or foto_url ~ '^(https?://|/)'),
  minutos integer not null default 30 check (minutos between 5 and 480),
  intervalo integer check (intervalo is null or intervalo between 5 and 240),
  antelacion_minutos integer not null default 60 check (antelacion_minutos between 0 and 43200),
  dias_vista integer not null default 14 check (dias_vista between 1 and 365),
  desde timestamptz,
  hasta timestamptz,
  margen_antes integer not null default 0 check (margen_antes between 0 and 240),
  margen_despues integer not null default 0 check (margen_despues between 0 and 240),
  tope_dia integer check (tope_dia is null or tope_dia between 1 and 500),
  reparto text not null default 'azar' check (reparto in ('azar', 'equilibrado')),
  zona text not null default 'Europe/Madrid',
  ubicacion text not null default 'meet' check (ubicacion in ('meet', 'enlace', 'telefono', 'presencial')),
  ubicacion_detalle text not null default '' check (length(ubicacion_detalle) <= 500),
  telefono text not null default 'obligatorio' check (telefono in ('obligatorio', 'opcional', 'no')),
  preguntas jsonb not null default '[]'::jsonb check (jsonb_typeof(preguntas) = 'array'),
  confirmacion text not null default '' check (length(confirmacion) <= 2000),
  redirigir_url text check (redirigir_url is null or redirigir_url ~ '^https?://'),
  una_por_persona boolean not null default true,
  invitar_google boolean not null default true,
  titulo_google text not null default '{{evento}} · {{nombre}}' check (length(titulo_google) between 1 and 200),
  color text check (color is null or color ~ '^#[0-9a-fA-F]{6}$'),
  activo boolean not null default true,
  correos jsonb not null default '{}'::jsonb check (jsonb_typeof(correos) = 'object'),
  orden integer not null default 0,
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now(),
  constraint agenda_eventos_fechas check (hasta is null or desde is null or hasta > desde)
);

create table if not exists public.agenda_closers (
  id uuid primary key default gen_random_uuid(),
  nombre text not null check (length(btrim(nombre)) between 1 and 120),
  email text unique check (email is null or (email = lower(btrim(email)) and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$')),
  foto_url text check (foto_url is null or foto_url ~ '^(https?://|/)'),
  calendario text check (calendario is null or (calendario = btrim(calendario) and length(calendario) between 3 and 254)),
  calendarios_extra text[] not null default '{}',
  mirar_todos boolean not null default false,
  zona text not null default 'Europe/Madrid',
  activo boolean not null default true,
  tope_dia integer check (tope_dia is null or tope_dia between 1 and 100),
  enlace_propio text check (enlace_propio is null or enlace_propio ~ '^https?://'),
  avisar boolean not null default true,
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now()
);

create table if not exists public.agenda_horas (
  id uuid primary key default gen_random_uuid(),
  closer_id uuid not null references public.agenda_closers(id) on delete cascade,
  dia smallint not null check (dia between 1 and 7),
  desde time not null,
  hasta time not null,
  constraint agenda_horas_orden check (hasta > desde)
);
create index if not exists agenda_horas_closer on public.agenda_horas (closer_id, dia, desde);

create table if not exists public.agenda_fechas (
  id uuid primary key default gen_random_uuid(),
  closer_id uuid not null references public.agenda_closers(id) on delete cascade,
  fecha date not null,
  desde time,
  hasta time,
  constraint agenda_fechas_orden check ((desde is null and hasta is null) or (desde is not null and hasta > desde))
);
create index if not exists agenda_fechas_closer on public.agenda_fechas (closer_id, fecha, desde);

create table if not exists public.agenda_evento_closers (
  evento_id uuid not null references public.agenda_eventos(id) on delete cascade,
  closer_id uuid not null references public.agenda_closers(id) on delete cascade,
  activo boolean not null default true,
  primary key (evento_id, closer_id)
);
create index if not exists agenda_evento_closers_closer on public.agenda_evento_closers (closer_id);

create table if not exists public.agenda_reservas (
  id uuid primary key default gen_random_uuid(),
  evento_id uuid not null references public.agenda_eventos(id) on delete restrict,
  closer_id uuid references public.agenda_closers(id) on delete set null,
  inicio timestamptz not null,
  fin timestamptz not null,
  margen_antes integer not null default 0,
  margen_despues integer not null default 0,
  estado text not null default 'reservada' check (estado in ('reservada', 'cancelada')),
  resultado text check (resultado in ('asistio', 'no_vino')),
  nombre text not null check (length(nombre) between 1 and 120),
  email text not null check (length(email) between 3 and 254),
  telefono text check (telefono is null or length(telefono) <= 24),
  zona text,
  respuestas jsonb not null default '{}'::jsonb check (jsonb_typeof(respuestas) = 'object'),
  meet_url text,
  google_evento_id text,
  google_calendario text,
  -- «asignando» mientras se crea el evento en Google; «asignada» cuando ya está (o no hay Google); «sin_closer» si
  -- Google falló: la reserva se queda y alguien la asigna desde el panel (asignacion_error dice por qué).
  asignacion text check (asignacion in ('asignando', 'asignada', 'sin_closer')),
  asignacion_error text,
  gestion_token text not null unique,
  clave_envio text,
  es_prueba boolean not null default false,
  origen jsonb not null default '{}'::jsonb,
  reagendada_de uuid references public.agenda_reservas(id) on delete set null,
  creada_en timestamptz not null default now(),
  actualizada_en timestamptz not null default now(),
  cancelada_en timestamptz,
  cancelada_por text,
  motivo_cancelacion text check (motivo_cancelacion is null or length(motivo_cancelacion) <= 500),
  constraint agenda_reservas_orden check (fin > inicio)
);
-- Una persona del equipo no puede tener dos reservas vivas a la misma hora (y el disparador de abajo impide las que se
-- pisan). Un mismo envío del formulario (doble clic, reintento de la red) cuenta una sola vez.
create unique index if not exists agenda_reservas_closer_hora on public.agenda_reservas (closer_id, inicio)
  where closer_id is not null and estado = 'reservada';
create unique index if not exists agenda_reservas_envio on public.agenda_reservas (clave_envio) where clave_envio is not null;
create index if not exists agenda_reservas_vivas on public.agenda_reservas (inicio) where estado = 'reservada';
create index if not exists agenda_reservas_evento on public.agenda_reservas (evento_id, inicio);
create index if not exists agenda_reservas_email on public.agenda_reservas (lower(email), evento_id);
create index if not exists agenda_reservas_sin_closer on public.agenda_reservas (inicio) where asignacion = 'sin_closer' and estado = 'reservada';

create table if not exists public.agenda_correos (
  id uuid primary key default gen_random_uuid(),
  clave text not null unique,
  plantilla text not null,
  reserva_id uuid not null references public.agenda_reservas(id) on delete cascade,
  para text not null check (para in ('persona', 'closer')),
  enviar_en timestamptz not null,
  datos jsonb not null default '{}'::jsonb,
  estado text not null default 'pendiente' check (estado in ('pendiente', 'enviando', 'enviado', 'saltado', 'error')),
  intentos integer not null default 0,
  error text,
  tomado_en timestamptz,
  enviado_en timestamptz,
  creado_en timestamptz not null default now()
);
create index if not exists agenda_correos_pendientes on public.agenda_correos (enviar_en) where estado in ('pendiente', 'enviando');
create index if not exists agenda_correos_reserva on public.agenda_correos (reserva_id);

create table if not exists public.agenda_equipo (
  email text primary key check (email = lower(btrim(email)) and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  rol text not null default 'admin' check (rol in ('admin', 'closer')),
  creado_en timestamptz not null default now()
);

create table if not exists public.agenda_contadores (
  clave text primary key,
  desde timestamptz not null default now(),
  n integer not null default 0
);

create table if not exists public.agenda_pulso (
  id bigint generated by default as identity primary key,
  cuando timestamptz not null default now(),
  tabla text not null,
  tx bigint not null default txid_current()
);
create index if not exists agenda_pulso_cuando on public.agenda_pulso (cuando);
create index if not exists agenda_pulso_tx on public.agenda_pulso (tx);

-- ───────────────────────── 2. Disparadores ─────────────────────────

create or replace function public.agenda_tocar() returns trigger language plpgsql as $$
begin
  if tg_table_name = 'agenda_reservas' then new.actualizada_en := now(); else new.actualizado_en := now(); end if;
  return new;
end $$;

drop trigger if exists agenda_tocar on public.agenda_eventos;
create trigger agenda_tocar before update on public.agenda_eventos for each row execute function public.agenda_tocar();
drop trigger if exists agenda_tocar on public.agenda_closers;
create trigger agenda_tocar before update on public.agenda_closers for each row execute function public.agenda_tocar();
drop trigger if exists agenda_tocar on public.agenda_reservas;
create trigger agenda_tocar before update on public.agenda_reservas for each row execute function public.agenda_tocar();
drop trigger if exists agenda_tocar on public.agenda_ajustes;
create trigger agenda_tocar before update on public.agenda_ajustes for each row execute function public.agenda_tocar();

-- Dos personas que reservan a la vez nunca se quedan con la misma persona del equipo en horas que se pisan. El índice
-- único solo impide la MISMA hora; con llamadas de 45 minutos que empiezan cada 30, las 18:00 y las 18:30 se pisan. Antes
-- de guardar, se espera a las demás reservas de esa persona (un cerrojo por persona hasta el final de la transacción) y,
-- si ya tiene una que se pisa (con los márgenes de las dos), la base la rechaza como repetida (23505): el servidor
-- prueba con otra persona libre o da la hora por ocupada. Es la misma regla con la que se ofrecen las horas.
create or replace function public.agenda_sin_solape() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.closer_id is null or new.estado <> 'reservada' then return new; end if;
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
  return new;
end $$;

drop trigger if exists agenda_sin_solape on public.agenda_reservas;
create trigger agenda_sin_solape before insert or update on public.agenda_reservas
  for each row execute function public.agenda_sin_solape();

-- El pulso: cada cambio que importa deja una fila en agenda_pulso (solo la hora y el nombre de la tabla). La tabla está
-- en Supabase Realtime y las páginas abiertas escuchan sus filas nuevas para volver a leer las horas al momento. Una
-- fila por transacción, y las de más de una hora se van borrando solas. Nunca rompe el cambio que lo provoca.
create or replace function public.agenda_pulso_latir() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  begin
    if not exists (select 1 from public.agenda_pulso p where p.tx = txid_current()) then
      insert into public.agenda_pulso (tabla) values (tg_table_name);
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

drop trigger if exists agenda_pulso_reserva on public.agenda_reservas;
create trigger agenda_pulso_reserva after insert or delete on public.agenda_reservas
  for each row execute function public.agenda_pulso_latir();
drop trigger if exists agenda_pulso_reserva_cambio on public.agenda_reservas;
create trigger agenda_pulso_reserva_cambio after update on public.agenda_reservas
  for each row
  when (old.estado is distinct from new.estado or old.inicio is distinct from new.inicio or old.fin is distinct from new.fin
        or old.closer_id is distinct from new.closer_id or old.asignacion is distinct from new.asignacion)
  execute function public.agenda_pulso_latir();
do $$
declare t text;
begin
  foreach t in array array['agenda_eventos', 'agenda_closers', 'agenda_horas', 'agenda_fechas', 'agenda_evento_closers'] loop
    execute format('drop trigger if exists agenda_pulso on public.%I', t);
    execute format('create trigger agenda_pulso after insert or update or delete on public.%I for each statement execute function public.agenda_pulso_latir()', t);
  end loop;
end $$;

-- ───────────────────────── 3. Piezas de JSON ─────────────────────────

create or replace function public.agenda_evento_json(e public.agenda_eventos) returns jsonb
language sql stable set search_path = public as $$
  select to_jsonb(e) - 'creado_en' - 'actualizado_en'
$$;

create or replace function public.agenda_closer_json(c public.agenda_closers) returns jsonb
language sql stable set search_path = public as $$
  select to_jsonb(c) - 'creado_en' - 'actualizado_en'
$$;

create or replace function public.agenda_ajustes_json() returns jsonb
language sql stable set search_path = public as $$
  select coalesce((select to_jsonb(a) - 'id' - 'actualizado_en' from public.agenda_ajustes a where a.id = 1), '{}'::jsonb)
$$;

-- El horario de una persona: { semana: [{ dia, franjas: [{ desde, hasta }] }], fechas: [{ fecha, franjas }] }, con las
-- horas como «09:30» (y «24:00» para el final del día). Solo las fechas desde hace dos días.
create or replace function public.agenda_horario_json(_closer uuid) returns jsonb
language sql stable set search_path = public as $$
  select jsonb_build_object(
    'semana', coalesce((
      select jsonb_agg(jsonb_build_object('dia', d.dia, 'franjas', d.franjas) order by d.dia)
      from (
        select h.dia, jsonb_agg(jsonb_build_object('desde', to_char(h.desde, 'HH24:MI'), 'hasta', to_char(h.hasta, 'HH24:MI')) order by h.desde) as franjas
        from public.agenda_horas h where h.closer_id = _closer group by h.dia
      ) d), '[]'::jsonb),
    'fechas', coalesce((
      select jsonb_agg(jsonb_build_object('fecha', to_char(f.fecha, 'YYYY-MM-DD'), 'franjas', f.franjas) order by f.fecha)
      from (
        select x.fecha,
               coalesce(jsonb_agg(jsonb_build_object('desde', to_char(x.desde, 'HH24:MI'), 'hasta', to_char(x.hasta, 'HH24:MI')) order by x.desde)
                          filter (where x.desde is not null), '[]'::jsonb) as franjas
        from public.agenda_fechas x where x.closer_id = _closer and x.fecha >= current_date - 2 group by x.fecha
      ) f), '[]'::jsonb))
$$;

create or replace function public.agenda_reserva_contexto(_id uuid) returns jsonb
language sql stable set search_path = public as $$
  select jsonb_build_object(
    'reserva', to_jsonb(r),
    'evento', public.agenda_evento_json(e),
    'closer', case when c.id is null then null else public.agenda_closer_json(c) end,
    'ajustes', public.agenda_ajustes_json())
  from public.agenda_reservas r
  join public.agenda_eventos e on e.id = r.evento_id
  left join public.agenda_closers c on c.id = r.closer_id
  where r.id = _id
$$;

create or replace function public.agenda_closer(_p jsonb) returns jsonb
language sql stable security definer set search_path = public as $$
  select public.agenda_closer_json(c) from public.agenda_closers c where c.id = (_p ->> 'id')::uuid
$$;

-- ───────────────────────── 4. Lo que usa la página pública ─────────────────────────

-- El evento, quién lo atiende con su horario y las reservas que ocupan horas: las de esas personas en cualquier evento y las
-- de este evento que se quedaron sin persona. Un solo viaje a la base por visita.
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
  v_hasta := coalesce((_p ->> 'hasta')::timestamptz, now() + make_interval(days => e.dias_vista + 2));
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
    'ajustes', public.agenda_ajustes_json());
end $$;

-- Guarda una reserva. Con `liberar`, cancela antes la reserva que se cambia de hora, en la misma transacción: si la nueva
-- no se puede guardar, la de antes sigue como estaba. Si la base la rechaza (esa persona ya tiene una llamada que se
-- pisa, o el mismo envío llegó dos veces), devuelve { ok: false, repetida } y, si era el mismo envío, su reserva.
create or replace function public.agenda_reserva_insertar(_p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  v_id uuid;
  v_envio uuid;
begin
  begin
    if nullif(_p ->> 'liberar', '') is not null then
      update public.agenda_reservas
         set estado = 'cancelada', cancelada_en = now(), cancelada_por = 'cambio_de_hora'
       where id = (_p ->> 'liberar')::uuid and estado = 'reservada';
    end if;
    insert into public.agenda_reservas (
      evento_id, closer_id, inicio, fin, margen_antes, margen_despues, nombre, email, telefono, zona, respuestas,
      gestion_token, clave_envio, es_prueba, origen, asignacion, reagendada_de)
    values (
      (_p ->> 'evento_id')::uuid, nullif(_p ->> 'closer_id', '')::uuid, (_p ->> 'inicio')::timestamptz, (_p ->> 'fin')::timestamptz,
      coalesce((_p ->> 'margen_antes')::int, 0), coalesce((_p ->> 'margen_despues')::int, 0),
      btrim(_p ->> 'nombre'), lower(btrim(_p ->> 'email')), nullif(btrim(coalesce(_p ->> 'telefono', '')), ''), nullif(_p ->> 'zona', ''),
      coalesce(_p -> 'respuestas', '{}'::jsonb), _p ->> 'gestion_token', nullif(_p ->> 'clave_envio', ''),
      -- De prueba: el correo «+prueba@» o el de alguien del equipo (una persona que atiende o una cuenta del panel). Así
      -- lo que reserva el equipo para probar nunca suma en las cifras, aunque nadie se acuerde de marcarlo.
      coalesce((_p ->> 'es_prueba')::boolean, false)
        or exists (select 1 from public.agenda_closers c where c.email = lower(btrim(_p ->> 'email')))
        or exists (select 1 from public.agenda_equipo q where q.email = lower(btrim(_p ->> 'email'))),
      coalesce(_p -> 'origen', '{}'::jsonb), nullif(_p ->> 'asignacion', ''),
      nullif(_p ->> 'reagendada_de', '')::uuid)
    returning id into v_id;
  exception when unique_violation then
    select r.id into v_envio from public.agenda_reservas r where r.clave_envio = nullif(_p ->> 'clave_envio', '') limit 1;
    return jsonb_build_object('ok', false, 'repetida', v_envio is null, 'envio', v_envio);
  end;
  return jsonb_build_object('ok', true, 'id', v_id);
end $$;

-- Cambia campos de una reserva (solo los de la lista). Con `si_estado`, solo si está en ese estado (así cancelar dos
-- veces no hace nada). Si el cambio choca con otra llamada de esa persona, { ok: false, repetida: true }.
create or replace function public.agenda_reserva_actualizar(_p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  c jsonb := coalesce(_p -> 'campos', '{}'::jsonb);
  v public.agenda_reservas;
begin
  begin
    update public.agenda_reservas r set
      closer_id = case when c ? 'closer_id' then nullif(c ->> 'closer_id', '')::uuid else r.closer_id end,
      meet_url = case when c ? 'meet_url' then c ->> 'meet_url' else r.meet_url end,
      google_evento_id = case when c ? 'google_evento_id' then c ->> 'google_evento_id' else r.google_evento_id end,
      google_calendario = case when c ? 'google_calendario' then c ->> 'google_calendario' else r.google_calendario end,
      asignacion = case when c ? 'asignacion' then nullif(c ->> 'asignacion', '') else r.asignacion end,
      asignacion_error = case when c ? 'asignacion_error' then left(c ->> 'asignacion_error', 500) else r.asignacion_error end,
      estado = case when c ? 'estado' then c ->> 'estado' else r.estado end,
      resultado = case when c ? 'resultado' then nullif(c ->> 'resultado', '') else r.resultado end,
      inicio = case when c ? 'inicio' then (c ->> 'inicio')::timestamptz else r.inicio end,
      fin = case when c ? 'fin' then (c ->> 'fin')::timestamptz else r.fin end,
      cancelada_en = case when c ->> 'estado' = 'cancelada' and r.estado <> 'cancelada' then now()
                          when c ->> 'estado' = 'reservada' then null else r.cancelada_en end,
      cancelada_por = case when c ? 'cancelada_por' then c ->> 'cancelada_por' else r.cancelada_por end,
      motivo_cancelacion = case when c ? 'motivo_cancelacion' then left(nullif(btrim(c ->> 'motivo_cancelacion'), ''), 500) else r.motivo_cancelacion end
    where r.id = (_p ->> 'id')::uuid
      and (nullif(_p ->> 'si_estado', '') is null or r.estado = _p ->> 'si_estado')
    returning r.* into v;
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'repetida', true);
  end;
  if v.id is null then return jsonb_build_object('ok', false, 'repetida', false); end if;
  return jsonb_build_object('ok', true, 'reserva', to_jsonb(v));
end $$;

create or replace function public.agenda_reserva_leer(_p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_id uuid;
begin
  if nullif(_p ->> 'id', '') is not null then
    select r.id into v_id from public.agenda_reservas r where r.id = (_p ->> 'id')::uuid;
  elsif nullif(_p ->> 'token', '') is not null then
    select r.id into v_id from public.agenda_reservas r where r.gestion_token = _p ->> 'token';
  elsif nullif(_p ->> 'clave_envio', '') is not null then
    select r.id into v_id from public.agenda_reservas r where r.clave_envio = _p ->> 'clave_envio';
  end if;
  if v_id is null then return null; end if;
  return public.agenda_reserva_contexto(v_id);
end $$;

-- Una persona, una llamada: cancela sus otras reservas por venir de ese evento y devuelve sus eventos de Google.
create or replace function public.agenda_liberar_otras(_p jsonb) returns jsonb
language sql volatile security definer set search_path = public as $$
  with fuera as (
    update public.agenda_reservas r
       set estado = 'cancelada', cancelada_en = now(), cancelada_por = 'nueva_reserva'
     where r.evento_id = (_p ->> 'evento_id')::uuid and lower(r.email) = lower(btrim(_p ->> 'email'))
       and r.estado = 'reservada' and r.id <> (_p ->> 'nueva')::uuid and r.inicio > now()
    returning r.id, r.google_calendario, r.google_evento_id, r.closer_id, r.inicio)
  select coalesce(jsonb_agg(to_jsonb(fuera)), '[]'::jsonb) from fuera
$$;

-- Un contador con ventana: suma uno (o solo lee) y devuelve cuántos lleva. Para los topes por conexión y por correo.
create or replace function public.agenda_contador(_p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  v_clave text := left(_p ->> 'clave', 200);
  v_ventana interval := make_interval(secs => greatest(1, coalesce((_p ->> 'segundos')::int, 3600)));
  v_n integer;
begin
  if coalesce((_p ->> 'sumar')::boolean, true) then
    insert into public.agenda_contadores as k (clave, desde, n) values (v_clave, now(), 1)
    on conflict (clave) do update
      set n = case when k.desde < now() - v_ventana then 1 else k.n + 1 end,
          desde = case when k.desde < now() - v_ventana then now() else k.desde end
    returning n into v_n;
  else
    select case when k.desde < now() - v_ventana then 0 else k.n end into v_n from public.agenda_contadores k where k.clave = v_clave;
  end if;
  return jsonb_build_object('n', coalesce(v_n, 0));
end $$;

-- ───────────────────────── 5. La cola de correos ─────────────────────────

create or replace function public.agenda_correos_encolar(_p jsonb) returns jsonb
language sql volatile security definer set search_path = public as $$
  with nuevos as (
    insert into public.agenda_correos (clave, plantilla, reserva_id, para, enviar_en, datos)
    select f ->> 'clave', f ->> 'plantilla', (f ->> 'reserva_id')::uuid, f ->> 'para', (f ->> 'enviar_en')::timestamptz,
           coalesce(f -> 'datos', '{}'::jsonb)
    from jsonb_array_elements(coalesce(_p -> 'filas', '[]'::jsonb)) f
    on conflict (clave) do nothing
    returning 1)
  select jsonb_build_object('n', count(*)) from nuevos
$$;

-- Toma los correos que ya tocan (y los que se quedaron «enviando» más de 10 minutos), los marca y los devuelve con su
-- reserva, su evento, su persona y los ajustes. Varias llamadas a la vez no toman el mismo correo (skip locked).
create or replace function public.agenda_correos_tomar(_p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare v jsonb;
begin
  with elegidos as (
    select c.id from public.agenda_correos c
    where (c.estado = 'pendiente' and c.enviar_en <= now())
       or (c.estado = 'enviando' and c.tomado_en < now() - interval '10 minutes')
    order by c.enviar_en
    limit greatest(1, least(200, coalesce((_p ->> 'limite')::int, 50)))
    for update skip locked),
  tomados as (
    update public.agenda_correos c
       set estado = 'enviando', tomado_en = now(), intentos = c.intentos + 1
      from elegidos e where c.id = e.id
    returning c.*)
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', t.id, 'clave', t.clave, 'plantilla', t.plantilla, 'para', t.para, 'datos', t.datos, 'intentos', t.intentos,
           'contexto', public.agenda_reserva_contexto(t.reserva_id),
           'otra_futura', exists (
             select 1 from public.agenda_reservas o join public.agenda_reservas r on r.id = t.reserva_id
             where o.evento_id = r.evento_id and lower(o.email) = lower(r.email) and o.id <> r.id
               and o.estado = 'reservada' and o.inicio > now()))), '[]'::jsonb)
    into v
  from tomados t;
  return v;
end $$;

-- El resultado de un envío. Un error se reintenta (si se pide) hasta 5 veces, cada vez más tarde.
create or replace function public.agenda_correos_resultado(_p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
begin
  update public.agenda_correos c set
    estado = case when _p ->> 'estado' = 'error' and coalesce((_p ->> 'reintentar')::boolean, false) and c.intentos < 5
                  then 'pendiente' else _p ->> 'estado' end,
    enviar_en = case when _p ->> 'estado' = 'error' and coalesce((_p ->> 'reintentar')::boolean, false) and c.intentos < 5
                     then now() + make_interval(mins => c.intentos * c.intentos) else c.enviar_en end,
    error = left(_p ->> 'error', 500),
    enviado_en = case when _p ->> 'estado' = 'enviado' then now() else c.enviado_en end
  where c.id = (_p ->> 'id')::uuid;
  return jsonb_build_object('ok', true);
end $$;

-- Lo viejo fuera: el pulso de más de una hora, los contadores de más de un día y los correos ya resueltos de hace más de
-- 180 días. La llama la función de los correos de vez en cuando.
create or replace function public.agenda_limpiar(_p jsonb default '{}'::jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
begin
  delete from public.agenda_pulso where cuando < now() - interval '1 hour';
  delete from public.agenda_contadores where desde < now() - interval '1 day';
  delete from public.agenda_correos where estado in ('enviado', 'saltado', 'error') and creado_en < now() - interval '180 days';
  return jsonb_build_object('ok', true);
end $$;

-- ───────────────────────── 6. El panel ─────────────────────────

-- El papel de una cuenta: «admin», «closer» (con su persona del equipo) o nada.
create or replace function public.agenda_rol(_p jsonb) returns jsonb
language sql stable security definer set search_path = public as $$
  select case when q.rol is null then null else jsonb_build_object('rol', q.rol, 'closer_id', q.closer_id) end
  from (select (select e.rol from public.agenda_equipo e where e.email = lower(btrim(_p ->> 'email'))) as rol,
               (select c.id from public.agenda_closers c where c.email = lower(btrim(_p ->> 'email'))) as closer_id) q
$$;

-- Todo lo que pinta el panel de una vez: eventos (con quién los atiende), equipo con su horario, cuentas del panel y
-- ajustes, más dos cifras: llamadas por venir y reservas sin persona.
create or replace function public.agenda_panel(_p jsonb default '{}'::jsonb) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'eventos', coalesce((
      select jsonb_agg(public.agenda_evento_json(e) || jsonb_build_object(
               'closers', coalesce((select jsonb_agg(ec.closer_id) from public.agenda_evento_closers ec where ec.evento_id = e.id and ec.activo), '[]'::jsonb),
               'proximas', (select count(*) from public.agenda_reservas r where r.evento_id = e.id and r.estado = 'reservada' and r.inicio > now() and not r.es_prueba))
             order by e.orden, e.creado_en)
      from public.agenda_eventos e), '[]'::jsonb),
    'closers', coalesce((
      select jsonb_agg(public.agenda_closer_json(c) || public.agenda_horario_json(c.id) || jsonb_build_object(
               'eventos', coalesce((select jsonb_agg(ec.evento_id) from public.agenda_evento_closers ec where ec.closer_id = c.id and ec.activo), '[]'::jsonb),
               'proximas', (select count(*) from public.agenda_reservas r where r.closer_id = c.id and r.estado = 'reservada' and r.inicio > now()))
             order by c.nombre)
      from public.agenda_closers c), '[]'::jsonb),
    'equipo', coalesce((select jsonb_agg(to_jsonb(q) order by q.rol, q.email) from public.agenda_equipo q), '[]'::jsonb),
    'ajustes', public.agenda_ajustes_json(),
    'cifras', jsonb_build_object(
      'proximas', (select count(*) from public.agenda_reservas r where r.estado = 'reservada' and r.inicio > now() and not r.es_prueba),
      'sin_closer', (select count(*) from public.agenda_reservas r where r.estado = 'reservada' and r.asignacion = 'sin_closer' and r.inicio > now() - interval '1 day'),
      'correos_error', (select count(*) from public.agenda_correos c where c.estado = 'error' and c.creado_en > now() - interval '7 days')))
$$;

-- Crea o cambia un evento y quién lo atiende. Devuelve { ok, evento } o { ok: false, error } con un texto para el panel.
create or replace function public.agenda_evento_guardar(_p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  d jsonb := coalesce(_p -> 'evento', '{}'::jsonb);
  e public.agenda_eventos;
  v_id uuid := nullif(d ->> 'id', '')::uuid;
begin
  begin
    if v_id is null then
      insert into public.agenda_eventos (slug, nombre) values (d ->> 'slug', d ->> 'nombre') returning id into v_id;
    end if;
    update public.agenda_eventos x set
      slug = coalesce(d ->> 'slug', x.slug),
      nombre = coalesce(btrim(d ->> 'nombre'), x.nombre),
      descripcion = coalesce(d ->> 'descripcion', x.descripcion),
      anfitrion = coalesce(d ->> 'anfitrion', x.anfitrion),
      foto_url = case when d ? 'foto_url' then nullif(btrim(d ->> 'foto_url'), '') else x.foto_url end,
      minutos = coalesce((d ->> 'minutos')::int, x.minutos),
      intervalo = case when d ? 'intervalo' then nullif(d ->> 'intervalo', '')::int else x.intervalo end,
      antelacion_minutos = coalesce((d ->> 'antelacion_minutos')::int, x.antelacion_minutos),
      dias_vista = coalesce((d ->> 'dias_vista')::int, x.dias_vista),
      desde = case when d ? 'desde' then nullif(d ->> 'desde', '')::timestamptz else x.desde end,
      hasta = case when d ? 'hasta' then nullif(d ->> 'hasta', '')::timestamptz else x.hasta end,
      margen_antes = coalesce((d ->> 'margen_antes')::int, x.margen_antes),
      margen_despues = coalesce((d ->> 'margen_despues')::int, x.margen_despues),
      tope_dia = case when d ? 'tope_dia' then nullif(d ->> 'tope_dia', '')::int else x.tope_dia end,
      reparto = coalesce(d ->> 'reparto', x.reparto),
      zona = coalesce(d ->> 'zona', x.zona),
      ubicacion = coalesce(d ->> 'ubicacion', x.ubicacion),
      ubicacion_detalle = coalesce(d ->> 'ubicacion_detalle', x.ubicacion_detalle),
      telefono = coalesce(d ->> 'telefono', x.telefono),
      preguntas = coalesce(d -> 'preguntas', x.preguntas),
      confirmacion = coalesce(d ->> 'confirmacion', x.confirmacion),
      redirigir_url = case when d ? 'redirigir_url' then nullif(btrim(d ->> 'redirigir_url'), '') else x.redirigir_url end,
      una_por_persona = coalesce((d ->> 'una_por_persona')::boolean, x.una_por_persona),
      invitar_google = coalesce((d ->> 'invitar_google')::boolean, x.invitar_google),
      titulo_google = coalesce(nullif(btrim(d ->> 'titulo_google'), ''), x.titulo_google),
      color = case when d ? 'color' then nullif(d ->> 'color', '') else x.color end,
      activo = coalesce((d ->> 'activo')::boolean, x.activo),
      correos = coalesce(d -> 'correos', x.correos),
      orden = coalesce((d ->> 'orden')::int, x.orden)
    where x.id = v_id
    returning x.* into e;
    if e.id is null then return jsonb_build_object('ok', false, 'error', 'Ese evento ya no existe.'); end if;
    if _p ? 'closers' then
      delete from public.agenda_evento_closers ec where ec.evento_id = v_id
        and not exists (select 1 from jsonb_array_elements_text(_p -> 'closers') x where x::uuid = ec.closer_id);
      insert into public.agenda_evento_closers (evento_id, closer_id, activo)
      select v_id, x::uuid, true from jsonb_array_elements_text(_p -> 'closers') x
      on conflict (evento_id, closer_id) do update set activo = true;
    end if;
  exception
    when unique_violation then return jsonb_build_object('ok', false, 'error', 'Ese enlace ya lo usa otro evento. Elige otro.');
    when check_violation then return jsonb_build_object('ok', false, 'error', 'Hay un dato fuera de lo permitido: ' || sqlerrm);
    when invalid_text_representation or datetime_field_overflow or invalid_datetime_format then
      return jsonb_build_object('ok', false, 'error', 'Hay un número o una fecha mal escrita.');
    when foreign_key_violation then return jsonb_build_object('ok', false, 'error', 'Una de las personas elegidas ya no existe.');
  end;
  return jsonb_build_object('ok', true, 'evento', public.agenda_evento_json(e));
end $$;

-- Borra un evento sin reservas. Si tiene reservas, lo apaga (deja de aceptar reservas y se guarda su historial).
create or replace function public.agenda_evento_borrar(_p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare v_id uuid := (_p ->> 'id')::uuid;
begin
  if exists (select 1 from public.agenda_reservas r where r.evento_id = v_id) then
    update public.agenda_eventos set activo = false where id = v_id;
    return jsonb_build_object('ok', true, 'apagado', true);
  end if;
  delete from public.agenda_eventos where id = v_id;
  return jsonb_build_object('ok', true, 'apagado', false);
end $$;

-- Copia un evento (sus reglas, preguntas, correos y quién lo atiende) con otro enlace, apagado.
create or replace function public.agenda_evento_duplicar(_p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  o public.agenda_eventos;
  v_slug text;
  v_id uuid;
  i integer := 2;
begin
  select * into o from public.agenda_eventos where id = (_p ->> 'id')::uuid;
  if not found then return jsonb_build_object('ok', false, 'error', 'Ese evento ya no existe.'); end if;
  v_slug := left(o.slug, 52) || '-copia';
  while exists (select 1 from public.agenda_eventos where slug = v_slug) loop
    v_slug := left(o.slug, 50) || '-copia-' || i;
    i := i + 1;
  end loop;
  insert into public.agenda_eventos (slug, nombre, descripcion, anfitrion, foto_url, minutos, intervalo, antelacion_minutos,
    dias_vista, desde, hasta, margen_antes, margen_despues, tope_dia, reparto, zona, ubicacion, ubicacion_detalle, telefono,
    preguntas, confirmacion, redirigir_url, una_por_persona, invitar_google, titulo_google, color, activo, correos, orden)
  values (v_slug, left(o.nombre || ' (copia)', 120), o.descripcion, o.anfitrion, o.foto_url, o.minutos, o.intervalo,
    o.antelacion_minutos, o.dias_vista, o.desde, o.hasta, o.margen_antes, o.margen_despues, o.tope_dia, o.reparto, o.zona,
    o.ubicacion, o.ubicacion_detalle, o.telefono, o.preguntas, o.confirmacion, o.redirigir_url, o.una_por_persona,
    o.invitar_google, o.titulo_google, o.color, false, o.correos, o.orden + 1)
  returning id into v_id;
  insert into public.agenda_evento_closers (evento_id, closer_id, activo)
  select v_id, ec.closer_id, ec.activo from public.agenda_evento_closers ec where ec.evento_id = o.id;
  return jsonb_build_object('ok', true, 'evento', (select public.agenda_evento_json(e) from public.agenda_eventos e where e.id = v_id));
end $$;

-- Guarda el horario de una persona. Con `semana`, reemplaza su semana. Con `fechas`, reemplaza sus fechas desde hace dos
-- días (las mismas que devuelve agenda_horario_json, así el panel manda siempre la lista entera); las más viejas se
-- quedan como historial. Las horas van en SU zona. Lo usan el panel y «Mis horas».
create or replace function public.agenda_horario_guardar(_closer uuid, _p jsonb) returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  if _p ? 'semana' then
    delete from public.agenda_horas where closer_id = _closer;
    insert into public.agenda_horas (closer_id, dia, desde, hasta)
    select _closer, (d ->> 'dia')::smallint, (f ->> 'desde')::time, (f ->> 'hasta')::time
    from jsonb_array_elements(_p -> 'semana') d
    cross join lateral jsonb_array_elements(coalesce(d -> 'franjas', '[]'::jsonb)) f;
  end if;
  if _p ? 'fechas' then
    delete from public.agenda_fechas x
    where x.closer_id = _closer
      and (x.fecha >= current_date - 2 or x.fecha in (select (d ->> 'fecha')::date from jsonb_array_elements(_p -> 'fechas') d));
    insert into public.agenda_fechas (closer_id, fecha, desde, hasta)
    select _closer, (d ->> 'fecha')::date, (f ->> 'desde')::time, (f ->> 'hasta')::time
    from jsonb_array_elements(_p -> 'fechas') d
    cross join lateral jsonb_array_elements(coalesce(d -> 'franjas', '[]'::jsonb)) f;
    -- Una fecha sin franjas es «ese día no».
    insert into public.agenda_fechas (closer_id, fecha, desde, hasta)
    select _closer, (d ->> 'fecha')::date, null, null
    from jsonb_array_elements(_p -> 'fechas') d
    where jsonb_array_length(coalesce(d -> 'franjas', '[]'::jsonb)) = 0;
  end if;
end $$;

-- Crea o cambia una persona del equipo, su horario y en qué eventos atiende.
create or replace function public.agenda_closer_guardar(_p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  d jsonb := coalesce(_p -> 'closer', '{}'::jsonb);
  c public.agenda_closers;
  v_id uuid := nullif(d ->> 'id', '')::uuid;
begin
  begin
    if v_id is null then
      insert into public.agenda_closers (nombre) values (btrim(d ->> 'nombre')) returning id into v_id;
    end if;
    update public.agenda_closers x set
      nombre = coalesce(btrim(d ->> 'nombre'), x.nombre),
      email = case when d ? 'email' then nullif(lower(btrim(d ->> 'email')), '') else x.email end,
      foto_url = case when d ? 'foto_url' then nullif(btrim(d ->> 'foto_url'), '') else x.foto_url end,
      calendario = case when d ? 'calendario' then nullif(btrim(d ->> 'calendario'), '') else x.calendario end,
      calendarios_extra = case when d ? 'calendarios_extra'
        then coalesce((select array_agg(btrim(v)) from jsonb_array_elements_text(d -> 'calendarios_extra') v where btrim(v) <> ''), '{}')
        else x.calendarios_extra end,
      mirar_todos = coalesce((d ->> 'mirar_todos')::boolean, x.mirar_todos),
      zona = coalesce(d ->> 'zona', x.zona),
      activo = coalesce((d ->> 'activo')::boolean, x.activo),
      tope_dia = case when d ? 'tope_dia' then nullif(d ->> 'tope_dia', '')::int else x.tope_dia end,
      enlace_propio = case when d ? 'enlace_propio' then nullif(btrim(d ->> 'enlace_propio'), '') else x.enlace_propio end,
      avisar = coalesce((d ->> 'avisar')::boolean, x.avisar)
    where x.id = v_id
    returning x.* into c;
    if c.id is null then return jsonb_build_object('ok', false, 'error', 'Esa persona ya no existe.'); end if;
    perform public.agenda_horario_guardar(v_id, coalesce(_p -> 'horario', '{}'::jsonb));
    if _p ? 'eventos' then
      delete from public.agenda_evento_closers ec where ec.closer_id = v_id
        and not exists (select 1 from jsonb_array_elements_text(_p -> 'eventos') x where x::uuid = ec.evento_id);
      insert into public.agenda_evento_closers (evento_id, closer_id, activo)
      select x::uuid, v_id, true from jsonb_array_elements_text(_p -> 'eventos') x
      on conflict (evento_id, closer_id) do update set activo = true;
    end if;
  exception
    when unique_violation then return jsonb_build_object('ok', false, 'error', 'Ese correo ya es de otra persona del equipo.');
    when check_violation then return jsonb_build_object('ok', false, 'error', 'Hay un dato fuera de lo permitido (revisa el correo, las horas y los enlaces): ' || sqlerrm);
    when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then
      return jsonb_build_object('ok', false, 'error', 'Hay una hora o una fecha mal escrita. Usa el formato 09:30.');
  end;
  return jsonb_build_object('ok', true, 'closer', public.agenda_closer_json(c) || public.agenda_horario_json(v_id));
end $$;

-- «Mis horas»: la persona del equipo cambia solo su horario y su zona.
create or replace function public.agenda_mis_horas_guardar(_p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare v_id uuid := (_p ->> 'closer_id')::uuid;
begin
  begin
    if nullif(_p ->> 'zona', '') is not null then update public.agenda_closers set zona = _p ->> 'zona' where id = v_id; end if;
    perform public.agenda_horario_guardar(v_id, coalesce(_p -> 'horario', '{}'::jsonb));
  exception when check_violation or invalid_text_representation or invalid_datetime_format or datetime_field_overflow then
    return jsonb_build_object('ok', false, 'error', 'Hay una hora mal escrita, o una franja que acaba antes de empezar.');
  end;
  return jsonb_build_object('ok', true, 'horario', public.agenda_horario_json(v_id));
end $$;

-- Quita a una persona del equipo. Si tiene llamadas por venir, no: primero hay que pasarlas a otra persona o apagarla.
create or replace function public.agenda_closer_borrar(_p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare v_id uuid := (_p ->> 'id')::uuid; v_n integer;
begin
  select count(*) into v_n from public.agenda_reservas r where r.closer_id = v_id and r.estado = 'reservada' and r.inicio > now();
  if v_n > 0 then
    return jsonb_build_object('ok', false, 'error', format('Tiene %s llamadas por venir. Pásalas a otra persona o apágala (deja de recibir reservas y conserva las suyas).', v_n));
  end if;
  delete from public.agenda_closers where id = v_id;
  return jsonb_build_object('ok', true);
end $$;

-- Quién entra al panel. No se puede quitar al último admin.
create or replace function public.agenda_equipo_guardar(_p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare v_email text := lower(btrim(_p ->> 'email'));
begin
  if coalesce((_p ->> 'quitar')::boolean, false) then
    if (select rol from public.agenda_equipo where email = v_email) = 'admin'
       and (select count(*) from public.agenda_equipo where rol = 'admin') <= 1 then
      return jsonb_build_object('ok', false, 'error', 'Es la única cuenta admin. Añade otra antes de quitarla.');
    end if;
    delete from public.agenda_equipo where email = v_email;
    return jsonb_build_object('ok', true);
  end if;
  begin
    insert into public.agenda_equipo (email, rol) values (v_email, coalesce(_p ->> 'rol', 'admin'))
    on conflict (email) do update set rol = excluded.rol;
  exception when check_violation then
    return jsonb_build_object('ok', false, 'error', 'Ese correo no es válido.');
  end;
  if (select count(*) from public.agenda_equipo where rol = 'admin') = 0 then
    update public.agenda_equipo set rol = 'admin' where email = v_email;
    return jsonb_build_object('ok', false, 'error', 'Tiene que quedar al menos una cuenta admin.');
  end if;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.agenda_ajustes_guardar(_p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
begin
  begin
    update public.agenda_ajustes a set
      negocio = coalesce(_p ->> 'negocio', a.negocio),
      web = coalesce(rtrim(btrim(_p ->> 'web'), '/'), a.web),
      ruta_reservar = coalesce(nullif(rtrim(btrim(_p ->> 'ruta_reservar'), '/'), ''), a.ruta_reservar),
      remitente_nombre = coalesce(_p ->> 'remitente_nombre', a.remitente_nombre),
      responder_a = case when _p ? 'responder_a' then nullif(lower(btrim(_p ->> 'responder_a')), '') else a.responder_a end,
      firma = coalesce(_p ->> 'firma', a.firma)
    where a.id = 1;
  exception when check_violation then
    return jsonb_build_object('ok', false, 'error', 'Revisa la web (empieza por https://), la ruta (empieza por /) y el correo de respuesta.');
  end;
  return jsonb_build_object('ok', true, 'ajustes', public.agenda_ajustes_json());
end $$;

-- La lista de reservas del panel, con filtros. Una persona del equipo con papel «closer» solo ve las suyas (lo pone la
-- función de borde en `closer_id`).
create or replace function public.agenda_panel_reservas(_p jsonb) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(x.fila order by x.orden_inicio * x.sentido), '[]'::jsonb)
  from (
    select (to_jsonb(r) - 'gestion_token' - 'clave_envio') || jsonb_build_object(
             'evento_nombre', e.nombre, 'evento_slug', e.slug, 'closer_nombre', c.nombre,
             'enlace_gestion_token', r.gestion_token) as fila,
           extract(epoch from r.inicio) as orden_inicio,
           case when coalesce(_p ->> 'filtro', 'proximas') in ('proximas', 'sin_closer') then 1 else -1 end as sentido
    from public.agenda_reservas r
    join public.agenda_eventos e on e.id = r.evento_id
    left join public.agenda_closers c on c.id = r.closer_id
    where (coalesce((_p ->> 'pruebas')::boolean, false) or not r.es_prueba)
      and (nullif(_p ->> 'evento_id', '') is null or r.evento_id = (_p ->> 'evento_id')::uuid)
      and (nullif(_p ->> 'closer_id', '') is null or r.closer_id = (_p ->> 'closer_id')::uuid)
      and (nullif(_p ->> 'busca', '') is null or r.nombre ilike '%' || (_p ->> 'busca') || '%' or r.email ilike '%' || (_p ->> 'busca') || '%'
           or coalesce(r.telefono, '') ilike '%' || (_p ->> 'busca') || '%')
      and case coalesce(_p ->> 'filtro', 'proximas')
            when 'proximas' then r.estado = 'reservada' and r.fin > now()
            when 'pasadas' then r.estado = 'reservada' and r.fin <= now()
            when 'canceladas' then r.estado = 'cancelada'
            when 'sin_closer' then r.estado = 'reservada' and r.asignacion = 'sin_closer' and r.fin > now() - interval '1 day'
            else true end
    -- Las próximas, de la más cercana a la más lejana; las pasadas y las canceladas, de la más reciente hacia atrás.
    order by extract(epoch from r.inicio) * case when coalesce(_p ->> 'filtro', 'proximas') in ('proximas', 'sin_closer') then 1 else -1 end
    limit greatest(1, least(1000, coalesce((_p ->> 'limite')::int, 300)))
  ) x
$$;

-- Borra los datos de una persona (derecho de supresión): sus reservas se quedan sin nombre, correo, teléfono ni
-- respuestas, y sus correos pendientes se quitan. Las llamadas siguen sumando en las cifras.
create or replace function public.agenda_olvidar(_p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare v_n integer;
begin
  delete from public.agenda_correos c using public.agenda_reservas r
   where c.reserva_id = r.id and lower(r.email) = lower(btrim(_p ->> 'email')) and c.estado in ('pendiente', 'error');
  update public.agenda_reservas r set
    nombre = 'Datos borrados', email = 'borrado+' || left(r.id::text, 8) || '@invalid', telefono = null,
    respuestas = '{}'::jsonb, origen = '{}'::jsonb, zona = null, motivo_cancelacion = null
  where lower(r.email) = lower(btrim(_p ->> 'email'));
  get diagnostics v_n = row_count;
  return jsonb_build_object('ok', true, 'reservas', v_n);
end $$;

-- ───────────────────────── 7. Permisos ─────────────────────────

alter table public.agenda_ajustes enable row level security;
alter table public.agenda_eventos enable row level security;
alter table public.agenda_closers enable row level security;
alter table public.agenda_horas enable row level security;
alter table public.agenda_fechas enable row level security;
alter table public.agenda_evento_closers enable row level security;
alter table public.agenda_reservas enable row level security;
alter table public.agenda_correos enable row level security;
alter table public.agenda_equipo enable row level security;
alter table public.agenda_contadores enable row level security;
alter table public.agenda_pulso enable row level security;

do $$
declare
  t text;
  f record;
  hay_supabase boolean := exists (select 1 from pg_roles where rolname = 'anon')
                          and exists (select 1 from pg_roles where rolname = 'authenticated')
                          and exists (select 1 from pg_roles where rolname = 'service_role');
begin
  -- Las funciones de esta migración no las puede llamar nadie desde fuera; solo la clave de servicio. Se nombran una a una:
  -- una función `agenda_*` que ya tuviera el proyecto, de otra cosa, no se toca.
  for f in select p.oid::regprocedure as firma from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname = any (array[
             'agenda_tocar', 'agenda_sin_solape', 'agenda_pulso_latir', 'agenda_evento_json', 'agenda_closer_json',
             'agenda_ajustes_json', 'agenda_horario_json', 'agenda_reserva_contexto', 'agenda_closer', 'agenda_datos',
             'agenda_reserva_insertar', 'agenda_reserva_actualizar', 'agenda_reserva_leer', 'agenda_liberar_otras',
             'agenda_contador', 'agenda_correos_encolar', 'agenda_correos_tomar', 'agenda_correos_resultado', 'agenda_limpiar',
             'agenda_rol', 'agenda_panel', 'agenda_evento_guardar', 'agenda_evento_borrar', 'agenda_evento_duplicar',
             'agenda_horario_guardar', 'agenda_closer_guardar', 'agenda_mis_horas_guardar', 'agenda_closer_borrar',
             'agenda_equipo_guardar', 'agenda_ajustes_guardar', 'agenda_panel_reservas', 'agenda_olvidar']) loop
    execute format('revoke all on function %s from public', f.firma);
    if hay_supabase then
      execute format('revoke all on function %s from anon, authenticated', f.firma);
      execute format('grant execute on function %s to service_role', f.firma);
    end if;
  end loop;
  if hay_supabase then
    foreach t in array array['agenda_ajustes', 'agenda_eventos', 'agenda_closers', 'agenda_horas', 'agenda_fechas',
                             'agenda_evento_closers', 'agenda_reservas', 'agenda_correos', 'agenda_equipo', 'agenda_contadores', 'agenda_pulso'] loop
      execute format('revoke all on public.%I from anon, authenticated', t);
      execute format('grant all on public.%I to service_role', t);
    end loop;
    -- El pulso no lleva nada personal: lo leen todos, para enterarse al momento de que algo cambió.
    grant select on public.agenda_pulso to anon, authenticated;
  end if;
  execute 'drop policy if exists "Todos leen el pulso" on public.agenda_pulso';
  execute 'create policy "Todos leen el pulso" on public.agenda_pulso for select using (true)';
  -- En la publicación de Supabase Realtime.
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'agenda_pulso') then
    execute 'alter publication supabase_realtime add table public.agenda_pulso';
  end if;
end $$;
