-- Arreglos de la revisión del servidor. Va después de 20261204000000_agenda.sql y se puede ejecutar las veces que haga falta
-- (en una instalación nueva, en una ya hecha y dos veces seguidas): todo es `create or replace` o `if not exists`.
--
--   1. Los correos de una hora nueva: la clave lleva la hora (un cambio de hora ya programa sus recordatorios).
--   2. La cola: un correo que falla más de 5 veces se cierra con error en vez de quedarse «enviando».
--   3. Una persona, una llamada: gana la reserva más reciente; si dos llegan a la vez, no se cancelan entre sí.
--   4. Un cambio de hora solo se guarda si la reserva de antes se cancela en esa misma operación.
--   5. Las cuentas del panel van atadas a su usuario de Supabase Auth (no basta con el correo).
--   6. La zona horaria de «Mis horas» se valida al guardar.
--   7. Una cuenta «closer» sin ficha no ve ninguna reserva.

-- ───────────────────────── 1. Los correos, con la hora en la clave ─────────────────────────

-- La misma reserva y la misma plantilla no salen dos veces PARA LA MISMA HORA. Si la reserva cambia de hora, el recordatorio de
-- la hora nueva es otro correo. La hora la dice `datos.inicio_programado`; sin ella, la clave se queda como viene.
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
    on conflict (clave) do nothing
    returning 1)
  select jsonb_build_object('n', count(*)) from nuevos
$$;

-- ───────────────────────── 2. La cola, con tope de intentos ─────────────────────────

-- Igual que antes, pero lo que lleva 5 intentos y se quedó «enviando» (porque la función murió cada vez al mandarlo) se cierra
-- con error: ya no ocupa el lote ni se reintenta para siempre.
create or replace function public.agenda_correos_tomar(_p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare v jsonb;
begin
  update public.agenda_correos c
     set estado = 'error', error = 'Se agotaron los intentos sin que llegara a enviarse'
   where c.estado = 'enviando' and c.tomado_en < now() - interval '10 minutes' and c.intentos >= 5;
  with elegidos as (
    select c.id from public.agenda_correos c
    where (c.estado = 'pendiente' and c.enviar_en <= now() and c.intentos < 5)
       or (c.estado = 'enviando' and c.tomado_en < now() - interval '10 minutes' and c.intentos < 5)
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

-- ───────────────────────── 3. Una persona, una llamada: gana la más reciente ─────────────────────────

-- Cancela las otras reservas por venir de esa persona en ese evento que son MÁS ANTIGUAS que la nueva (por su hora de
-- creación, y por su id si empatan). Dos reservas casi a la vez ya no se cancelan la una a la otra: sobrevive la más reciente.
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
    returning r.id, r.google_calendario, r.google_evento_id, r.closer_id, r.inicio)
  select coalesce(jsonb_agg(to_jsonb(fuera)), '[]'::jsonb) into v from fuera;
  return v;
end $$;

-- ───────────────────────── 4. Un cambio de hora, una sola vez ─────────────────────────

-- Con `liberar`, la reserva de antes TIENE que cancelarse en esta operación. Si ya no está viva (otro cambio de hora o una
-- cancelación llegó antes), no se guarda la nueva y se devuelve { ok: false, repetida: true }: así dos cambios a la vez
-- no dejan dos reservas vivas.
create or replace function public.agenda_reserva_insertar(_p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  v_id uuid;
  v_envio uuid;
  v_n integer;
begin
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
      gestion_token, clave_envio, es_prueba, origen, asignacion, reagendada_de)
    values (
      (_p ->> 'evento_id')::uuid, nullif(_p ->> 'closer_id', '')::uuid, (_p ->> 'inicio')::timestamptz, (_p ->> 'fin')::timestamptz,
      coalesce((_p ->> 'margen_antes')::int, 0), coalesce((_p ->> 'margen_despues')::int, 0),
      btrim(_p ->> 'nombre'), lower(btrim(_p ->> 'email')), nullif(btrim(coalesce(_p ->> 'telefono', '')), ''), nullif(_p ->> 'zona', ''),
      coalesce(_p -> 'respuestas', '{}'::jsonb), _p ->> 'gestion_token', nullif(_p ->> 'clave_envio', ''),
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

-- ───────────────────────── 5. Las cuentas del panel, atadas a su usuario ─────────────────────────

-- Cada cuenta del panel se ata al id de su usuario de Supabase Auth, no solo a su correo: con la confirmación de correos
-- apagada, cualquiera puede crear un usuario con el correo de una persona del equipo, pero no con su id.
alter table public.agenda_equipo add column if not exists usuario_id uuid;
create index if not exists agenda_equipo_usuario on public.agenda_equipo (usuario_id);

-- Las cuentas que ya existían se atan al usuario que ya tenían (mismo correo, ya confirmado) una sola vez, ahora. Sin esto,
-- nadie del equipo podría entrar tras actualizar.
do $$
begin
  if to_regclass('auth.users') is not null then
    execute $q$
      update public.agenda_equipo q set usuario_id = u.id
        from auth.users u
       where q.usuario_id is null and lower(u.email) = q.email and u.email_confirmed_at is not null
    $q$;
  end if;
end $$;

-- El papel de una cuenta: «admin», «closer» (con su persona del equipo) o nada. Con `usuario_id` (lo manda siempre la función
-- del panel), la cuenta solo entra si es la misma a la que se ató ese correo; sin él, solo cuenta el correo (lo usan las
-- pruebas y quien llama con la clave de servicio). Un correo del equipo que aún no tiene usuario atado (el primer admin,
-- dado de alta por SQL antes de tener cuenta) se ata a la primera sesión confirmada que entra con él, y desde ahí solo
-- entra esa cuenta.
create or replace function public.agenda_rol(_p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  v_email text := lower(btrim(_p ->> 'email'));
  v_usuario uuid := nullif(_p ->> 'usuario_id', '')::uuid;
  v_fila public.agenda_equipo;
begin
  select * into v_fila from public.agenda_equipo where email = v_email;
  if not found then return null; end if;
  if v_usuario is not null then
    if v_fila.usuario_id is null then
      update public.agenda_equipo set usuario_id = v_usuario where email = v_email and usuario_id is null;
      if not found then
        -- Otra petición la ató a la vez: vale solo si fue a esta misma cuenta.
        select * into v_fila from public.agenda_equipo where email = v_email;
        if v_fila.usuario_id is distinct from v_usuario then return null; end if;
      end if;
    elsif v_fila.usuario_id <> v_usuario then
      return null;
    end if;
  end if;
  return jsonb_build_object('rol', v_fila.rol, 'closer_id', (select c.id from public.agenda_closers c where c.email = v_email));
end $$;

-- Quién entra al panel. No se puede quitar al último admin. `usuario_id` (opcional) ata la cuenta a su usuario; si no se da y
-- el proyecto tiene Supabase Auth, se busca el usuario de ese correo. Si aún no hay ninguno, se ata la primera vez que esa
-- persona entra en el panel (agenda_rol, arriba).
create or replace function public.agenda_equipo_guardar(_p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  v_email text := lower(btrim(_p ->> 'email'));
  v_usuario uuid := nullif(_p ->> 'usuario_id', '')::uuid;
begin
  if coalesce((_p ->> 'quitar')::boolean, false) then
    if (select rol from public.agenda_equipo where email = v_email) = 'admin'
       and (select count(*) from public.agenda_equipo where rol = 'admin') <= 1 then
      return jsonb_build_object('ok', false, 'error', 'Es la única cuenta admin. Añade otra antes de quitarla.');
    end if;
    delete from public.agenda_equipo where email = v_email;
    return jsonb_build_object('ok', true);
  end if;
  if v_usuario is null and to_regclass('auth.users') is not null then
    execute 'select id from auth.users where lower(email) = $1 order by created_at limit 1' into v_usuario using v_email;
  end if;
  begin
    insert into public.agenda_equipo (email, rol, usuario_id) values (v_email, coalesce(_p ->> 'rol', 'admin'), v_usuario)
    on conflict (email) do update set rol = excluded.rol, usuario_id = coalesce(excluded.usuario_id, public.agenda_equipo.usuario_id);
  exception when check_violation then
    return jsonb_build_object('ok', false, 'error', 'Ese correo no es válido.');
  end;
  if (select count(*) from public.agenda_equipo where rol = 'admin') = 0 then
    update public.agenda_equipo set rol = 'admin' where email = v_email;
    return jsonb_build_object('ok', false, 'error', 'Tiene que quedar al menos una cuenta admin.');
  end if;
  return jsonb_build_object('ok', true, 'usuario_atado', (select e.usuario_id is not null from public.agenda_equipo e where e.email = v_email));
end $$;

-- ───────────────────────── 6. «Mis horas»: la zona se valida al guardar ─────────────────────────

create or replace function public.agenda_mis_horas_guardar(_p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare v_id uuid := (_p ->> 'closer_id')::uuid;
begin
  if nullif(_p ->> 'zona', '') is not null
     and not exists (select 1 from pg_timezone_names z where z.name = _p ->> 'zona') then
    return jsonb_build_object('ok', false, 'error', 'Esa zona horaria no existe. Usa una como Europe/Madrid o America/Bogota.');
  end if;
  begin
    if nullif(_p ->> 'zona', '') is not null then update public.agenda_closers set zona = _p ->> 'zona' where id = v_id; end if;
    perform public.agenda_horario_guardar(v_id, coalesce(_p -> 'horario', '{}'::jsonb));
  exception when check_violation or invalid_text_representation or invalid_datetime_format or datetime_field_overflow then
    return jsonb_build_object('ok', false, 'error', 'Hay una hora mal escrita, o una franja que acaba antes de empezar.');
  end;
  return jsonb_build_object('ok', true, 'horario', public.agenda_horario_json(v_id));
end $$;

-- ───────────────────────── 7. Una cuenta «closer» sin ficha no ve nada ─────────────────────────

-- Con `solo_mias` (lo pone la función del panel para el papel «closer»), solo salen las reservas de `closer_id`; si no hay
-- `closer_id` (su correo no coincide con ninguna ficha), no sale ninguna. Antes, un `closer_id` vacío quitaba el filtro.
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
      and (not coalesce((_p ->> 'solo_mias')::boolean, false) or r.closer_id = nullif(_p ->> 'closer_id', '')::uuid)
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
    order by extract(epoch from r.inicio) * case when coalesce(_p ->> 'filtro', 'proximas') in ('proximas', 'sin_closer') then 1 else -1 end
    limit greatest(1, least(1000, coalesce((_p ->> 'limite')::int, 300)))
  ) x
$$;

-- ───────────────────────── 8. Permisos ─────────────────────────

-- Solo las funciones de ESTA migración, nombradas una a una (las demás `agenda_*` del proyecto, si las hubiera, no se tocan).
do $$
declare
  f record;
  hay_supabase boolean := exists (select 1 from pg_roles where rolname = 'anon')
                          and exists (select 1 from pg_roles where rolname = 'authenticated')
                          and exists (select 1 from pg_roles where rolname = 'service_role');
begin
  for f in select p.oid::regprocedure as firma from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname = any (array[
             'agenda_correos_encolar', 'agenda_correos_tomar', 'agenda_liberar_otras', 'agenda_reserva_insertar', 'agenda_rol',
             'agenda_equipo_guardar', 'agenda_mis_horas_guardar', 'agenda_panel_reservas']) loop
    execute format('revoke all on function %s from public', f.firma);
    if hay_supabase then
      execute format('revoke all on function %s from anon, authenticated', f.firma);
      execute format('grant execute on function %s to service_role', f.firma);
    end if;
  end loop;
end $$;
