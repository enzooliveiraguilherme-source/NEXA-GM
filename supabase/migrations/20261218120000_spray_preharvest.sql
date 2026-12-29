-- Extend the existing independent stages without changing other date validations.
do $migration$
declare
  c record;
  definition text;
begin
  for c in select conname, pg_get_constraintdef(oid) as def from pg_constraint
    where conrelid='public.spray_applications'::regclass and contype='c'
      and pg_get_constraintdef(oid) like '%desiccation%'
  loop
    execute format('alter table public.spray_applications drop constraint %I, add constraint %I %s',
      c.conname,c.conname,replace(c.def,'''desiccation''::text','''desiccation''::text, ''preharvest''::text'));
  end loop;
  definition := pg_get_functiondef('public.save_spray_application_batch(jsonb)'::regprocedure);
  if position('''desiccation''' in definition)=0 then raise exception 'Unexpected spray batch function'; end if;
  execute replace(definition,'''desiccation''','''desiccation'',''preharvest''');
end $migration$;
drop index public.spray_applications_independent_stage_idx;
create unique index spray_applications_independent_stage_idx
 on public.spray_applications(fazenda,campo,ano,cultura,stage_id)
 where stage_id in ('pre','boro','desiccation','preharvest');
