-- New columns and their field plans live separately from existing applications and schedules.
create table public.spray_extra_columns (
 id uuid primary key default gen_random_uuid(),
 ano text not null check (length(btrim(ano)) between 1 and 30),
 cultura text not null check (length(btrim(cultura)) between 1 and 80),
 name text not null check (name=btrim(name) and length(name) between 1 and 150),
 created_at timestamptz not null default now()
);
create unique index spray_extra_columns_name_idx on public.spray_extra_columns(ano,cultura,lower(name));

create table public.spray_extra_entries (
 id uuid primary key default gen_random_uuid(),
 application_id uuid not null references public.spray_extra_columns(id),
 fazenda text not null, campo text not null,
 area numeric not null check (area>0 and area<=100000000),
 planned_date date, started_date date, actual_date date,
 completed_without_date boolean not null default false,
 product text not null default '' check (length(product)<=150),
 dose numeric check (dose between 0 and 1000000),
 dose_unit text not null default 'L/ha' check (length(btrim(dose_unit)) between 1 and 30),
 responsible text not null default '' check (length(responsible)<=150),
 notes text not null default '' check (length(notes)<=2000),
 deleted boolean not null default false,
 version integer not null default 1,
 unique (application_id,fazenda,campo),
 foreign key (fazenda,campo) references public.farm_fields(farm_code,campo),
 check (not completed_without_date or actual_date is null),
 check (started_date is null or actual_date is null or actual_date>=started_date)
);

alter table public.spray_extra_columns enable row level security;
alter table public.spray_extra_entries enable row level security;
revoke all on public.spray_extra_columns,public.spray_extra_entries from public,anon,authenticated;
grant select,insert on public.spray_extra_columns to authenticated;
grant select on public.spray_extra_entries to authenticated;
create policy spray_extra_columns_read on public.spray_extra_columns for select to authenticated using ((select public.can_edit_operations()));
create policy spray_extra_columns_insert on public.spray_extra_columns for insert to authenticated with check ((select public.can_edit_operations()));
create policy spray_extra_entries_read on public.spray_extra_entries for select to authenticated
 using ((select public.can_edit_operations()) and public.can_access_farm(fazenda));

create function public.save_spray_extra_plan(p_application uuid,p_changes jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare
 change jsonb;
 farm text;
 field_name text;
 field_area numeric;
 entry public.spray_extra_entries;
 desired boolean;
 expected integer;
begin
 if not coalesce(public.can_edit_operations(),false) then
  raise exception 'Seu perfil não permite planejar aplicações.' using errcode='42501';
 end if;
 if jsonb_typeof(p_changes) is distinct from 'array' or not exists(select 1 from public.spray_extra_columns where id=p_application) then
  raise exception 'Escolha uma aplicação válida.' using errcode='23514';
 end if;
 if jsonb_array_length(p_changes) not between 1 and 1000 then
  raise exception 'Altere entre 1 e 1000 talhões por vez.' using errcode='23514';
 end if;
 for change in select value from jsonb_array_elements(p_changes) order by value->>'farm',value->>'field'
 loop
  farm:=change->>'farm';field_name:=change->>'field';
  desired:=(change->>'selected')::boolean;expected:=(change->>'version')::integer;
  if not coalesce(public.can_access_farm(farm),false) then
   raise exception 'Sem acesso ao talhão.' using errcode='42501';
  end if;
  select (f.feature->'properties'->>'Area')::numeric into field_area from public.farm_fields f
   where f.farm_code=farm and f.campo=field_name and not coalesce((f.feature->'properties'->>'OperationalArchived')::boolean,false)
   for update;
  if field_area is null or field_area<=0 or desired is null then
   raise exception 'Confira o talhão % / % e sua área cadastrada.',farm,field_name using errcode='23514';
  end if;
  select * into entry from public.spray_extra_entries e where e.application_id=p_application and e.fazenda=farm and e.campo=field_name;
  if entry.version is distinct from expected then
   raise exception 'O planejamento mudou. Recarregue os dados.' using errcode='40001';
  end if;
  if entry.id is null then
   if desired then
    insert into public.spray_extra_entries(application_id,fazenda,campo,area) values(p_application,farm,field_name,field_area);
   end if;
  elsif entry.deleted=desired then
   if not desired and (entry.started_date is not null or entry.actual_date is not null or entry.completed_without_date) then
    raise exception 'O talhão % / % já tem execução registrada.',farm,field_name using errcode='23514';
   end if;
   update public.spray_extra_entries set deleted=not desired,version=version+1 where id=entry.id;
  end if;
 end loop;
end;
$$;

-- Only new entries use this validation. The existing schedule and its write paths are preserved.
create function public.save_spray_extra_entry(p_payload jsonb,p_expected_version integer)
returns public.spray_extra_entries language plpgsql security definer set search_path='' as $$
declare
 input public.spray_extra_entries;
 stored public.spray_extra_entries;
 field_area numeric;
 current_day date := (now() at time zone 'America/Sao_Paulo')::date;
 input_start date;
 input_end date;
 application_name text;
begin
 if not coalesce(public.can_edit_operations(),false) then raise exception 'Seu perfil não permite editar aplicações.' using errcode='42501'; end if;
 input:=jsonb_populate_record(null::public.spray_extra_entries,p_payload);
 select * into stored from public.spray_extra_entries where id=input.id;
 if stored.id is null or not coalesce(public.can_access_farm(stored.fazenda),false) then raise exception 'Sem acesso à aplicação.' using errcode='42501'; end if;
 select (f.feature->'properties'->>'Area')::numeric into field_area from public.farm_fields f
  where f.farm_code=stored.fazenda and f.campo=stored.campo for update;
 select * into stored from public.spray_extra_entries where id=input.id;
 if stored.version is distinct from p_expected_version or stored.deleted then
  raise exception 'O registro mudou. Recarregue os dados.' using errcode='40001';
 end if;
 if input.area is null or field_area is null or input.area<=0 or input.area>field_area then
  raise exception 'A área da aplicação não pode ultrapassar a área do talhão.' using errcode='23514';
 end if;
 input_start:=coalesce(input.started_date,input.actual_date);input_end:=coalesce(input.actual_date,input.started_date);
 if input_start>current_day or input_end>current_day or input_end<input_start then
  select c.name into application_name from public.spray_extra_columns c where c.id=stored.application_id;
  raise exception 'Talhão % / % · %: início (%) e conclusão (%) devem estar em ordem e até hoje (%).',stored.fazenda,stored.campo,application_name,
   coalesce(to_char(input_start,'DD/MM/YYYY'),'—'),coalesce(to_char(input_end,'DD/MM/YYYY'),'—'),to_char(current_day,'DD/MM/YYYY') using errcode='23514';
 end if;
 update public.spray_extra_entries set area=input.area,planned_date=input.planned_date,started_date=input.started_date,
  actual_date=input.actual_date,completed_without_date=coalesce(input.completed_without_date,false),
  product=coalesce(input.product,''),dose=input.dose,dose_unit=coalesce(input.dose_unit,'L/ha'),
  responsible=coalesce(input.responsible,''),notes=coalesce(input.notes,''),version=version+1
 where id=stored.id returning * into stored;
 return stored;
end;
$$;

create function public.validate_spray_extra_sequence()
returns trigger language plpgsql security definer set search_path='' as $$
declare
 stored public.spray_extra_entries;
 application public.spray_extra_columns;
 stage_number integer;
 input_start date;
 input_end date;
 conflict record;
begin
 select * into stored from public.spray_extra_entries where id=new.id;
 input_start:=coalesce(stored.started_date,stored.actual_date);
 input_end:=coalesce(stored.actual_date,stored.started_date);
 if stored.deleted or input_start is null then return null; end if;
 select * into application from public.spray_extra_columns where id=stored.application_id;
 if application.name ~ '^[1-9][0-9]{0,5}º Fungicida$' then
  stage_number:=split_part(application.name,'º',1)::integer;
 end if;
 if stage_number is not null then
  with dates as (
   select baseline.number,baseline.name,coalesce(baseline.day,a.started_date) as begins,coalesce(baseline.day,a.started_date) as ends
   from public.operation_records r left join public.spray_schedules s on s.planting_record_id=r.id
   cross join lateral (values (0,'Plantio',null,r.data_plantio),(1,'1º Fungicida','fung1',s.fung1_date),(2,'2º Fungicida','fung2',s.fung2_date),
    (3,'3º Fungicida','fung3',s.fung3_date),(4,'4º Fungicida','fung4',s.fung4_date)) baseline(number,name,stage,day)
   left join public.spray_applications a on a.planting_record_id=r.id and a.stage_id=baseline.stage and not a.deleted
   where (r.fazenda,r.campo,r.ano,r.cultura,r.operation_type)=(stored.fazenda,stored.campo,application.ano,application.cultura,'plantio')
    and r.area_realizada>0
   union all
   select case when c.name ~ '^[1-9][0-9]{0,5}º Fungicida$' then split_part(c.name,'º',1)::integer end,
    c.name,coalesce(e.started_date,e.actual_date),coalesce(e.actual_date,e.started_date)
   from public.spray_extra_entries e join public.spray_extra_columns c on c.id=e.application_id
   where (e.fazenda,e.campo,c.ano,c.cultura)=(stored.fazenda,stored.campo,application.ano,application.cultura)
    and e.id<>stored.id and not e.deleted and c.name ~ '^[1-9][0-9]{0,5}º Fungicida$'
  )
  select d.name,case when d.number<stage_number then d.ends else d.begins end as day,
   case when d.number<stage_number then input_start else input_end end as input_day
  into conflict from dates d
  where (d.number<stage_number and d.ends>input_start) or (d.number>stage_number and d.begins<input_end)
  order by abs(d.number-stage_number) limit 1;
  if found then
   raise exception 'Talhão % / % · % em % conflita com % em %.',stored.fazenda,stored.campo,application.name,
    to_char(conflict.input_day,'DD/MM/YYYY'),conflict.name,to_char(conflict.day,'DD/MM/YYYY') using errcode='23514';
  end if;
 end if;
 return null;
end;
$$;
revoke execute on function public.validate_spray_extra_sequence() from public,anon,authenticated;
create constraint trigger spray_extra_sequence after insert or update on public.spray_extra_entries
 deferrable initially deferred for each row when (not new.deleted and (new.started_date is not null or new.actual_date is not null))
 execute function public.validate_spray_extra_sequence();

-- Keep bulk edits atomic when a selection contains both original and additional applications.
create function public.save_spray_with_extra_entries(p_records jsonb)
returns setof uuid language plpgsql security invoker set search_path='' as $$
declare
 originals jsonb;
 entry jsonb;
begin
 if jsonb_typeof(p_records) is distinct from 'array' then raise exception 'Informe um lote válido.' using errcode='23514'; end if;
 if jsonb_array_length(p_records) not between 1 and 1000 then raise exception 'Altere entre 1 e 1000 aplicações.' using errcode='23514'; end if;
 select jsonb_agg(value) into originals from jsonb_array_elements(p_records) where not (value->'payload' ? 'application_id');
 if originals is not null then return query select r.id from public.save_spray_application_batch(originals) r; end if;
 for entry in select value from jsonb_array_elements(p_records) where value->'payload' ? 'application_id'
  order by value->'payload'->>'fazenda',value->'payload'->>'campo',value->'payload'->>'id'
 loop
  return next (public.save_spray_extra_entry(entry->'payload',(entry->>'expected_version')::integer)).id;
 end loop;
end;
$$;

revoke execute on function public.save_spray_extra_plan(uuid,jsonb),public.save_spray_extra_entry(jsonb,integer),
 public.save_spray_with_extra_entries(jsonb) from public,anon;
grant execute on function public.save_spray_extra_plan(uuid,jsonb),public.save_spray_extra_entry(jsonb,integer),
 public.save_spray_with_extra_entries(jsonb) to authenticated;
