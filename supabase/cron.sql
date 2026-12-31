-- El reloj de la agenda. Cada 20 segundos mira si hay algo que hacer (un correo que ya toca, una llamada que se quedó sin su enlace, un
-- calendario que leer) y, solo si lo hay, llama a la función agenda-correos. Ejecútalo en el editor de SQL de Supabase (o pídeselo a
-- Lovable) después de aplicar las migraciones y desplegar las funciones, con TU-PROYECTO cambiado por el identificador de tu proyecto (lo
-- que va antes de .supabase.co). Se puede ejecutar otra vez: cambia el que hubiera. La clave no se copia: la creó la base y se lee de ahí.
-- Necesita las extensiones pg_cron (1.5 o más nueva, por los segundos) y pg_net. Detalle en docs/05-correos.md.

create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.unschedule(jobid) from cron.job where jobname in ('agenda-correos', 'agenda-limpieza');

-- pg_net deja de esperar a los 8 segundos y la función sigue sola hasta terminar.
select cron.schedule(
  'agenda-correos',
  '20 seconds',
  $$
  select net.http_post(
    url := 'https://TU-PROYECTO.supabase.co/functions/v1/agenda-correos',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-agenda-clave', c.valor),
    body := '{}'::jsonb,
    timeout_milliseconds := 8000
  )
  from public.agenda_claves c
  where c.nombre = 'cola' and public.agenda_hay_trabajo();
  $$
);

-- pg_cron apunta cada vez que se ejecuta: a los dos días esas filas ya no sirven.
select cron.schedule(
  'agenda-limpieza',
  '17 4 * * *',
  $$ delete from cron.job_run_details where end_time < now() - interval '2 days'; $$
);
