-- La cola de correos, cada minuto. Ejecútalo UNA vez en el editor de SQL de Supabase (o pídeselo a Lovable) después de
-- desplegar las funciones, con tus dos valores en lugar de los de ejemplo:
--   TU-PROYECTO   el identificador de tu proyecto de Supabase (lo que va antes de .supabase.co)
--   TU-CLAVE      el mismo texto largo que pusiste en el secreto AGENDA_CRON_CLAVE
-- Necesita las extensiones pg_cron y pg_net (Database › Extensions). Detalle en docs/05-correos.md.

create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.unschedule('agenda-correos') where exists (select 1 from cron.job where jobname = 'agenda-correos');

select cron.schedule(
  'agenda-correos',
  '* * * * *',
  $$
  select net.http_post(
    url := 'https://TU-PROYECTO.supabase.co/functions/v1/agenda-correos',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-agenda-clave', 'TU-CLAVE'),
    body := '{}'::jsonb,
    timeout_milliseconds := 25000
  );
  $$
);
