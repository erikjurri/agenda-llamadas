-- La cola de correos, cada minuto. Ejecútalo UNA vez en el editor de SQL de Supabase (o pídeselo a Lovable) después de
-- aplicar las migraciones y desplegar las funciones, con TU-PROYECTO cambiado por el identificador de tu proyecto (lo que
-- va antes de .supabase.co). La clave no se copia: la creó la base y pg_cron la lee de ahí en cada vuelta.
-- Necesita las extensiones pg_cron y pg_net (Database › Extensions). Detalle en docs/05-correos.md.

create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.unschedule(jobid) from cron.job where jobname = 'agenda-correos';

select cron.schedule(
  'agenda-correos',
  '* * * * *',
  $$
  select net.http_post(
    url := 'https://TU-PROYECTO.supabase.co/functions/v1/agenda-correos',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-agenda-clave', c.valor),
    body := '{}'::jsonb,
    timeout_milliseconds := 25000
  )
  from public.agenda_claves c
  where c.nombre = 'cola';
  $$
);
