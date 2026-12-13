begin;

do $$
declare
  existing_job record;
begin
  for existing_job in
    select jobid
    from cron.job
    where jobname in ('generate-blog-ten-times-daily', 'generate-blog-fifteen-times-daily')
  loop
    perform cron.unschedule(existing_job.jobid);
  end loop;

  perform cron.schedule(
    'generate-blog-fifteen-times-daily',
    '17 0,1,3,4,6,8,9,11,13,14,16,18,19,21,23 * * *',
    $job$
      select net.http_post(
        url := (
          select decrypted_secret
          from vault.decrypted_secrets
          where name = 'supabase_url'
        ) || '/functions/v1/generate-blog',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'Authorization', 'Bearer ' || (
            select decrypted_secret
            from vault.decrypted_secrets
            where name = 'service_role_key'
          )
        ),
        body := jsonb_build_object('source', 'pg_cron')
      );
    $job$
  );
end;
$$;

commit;
