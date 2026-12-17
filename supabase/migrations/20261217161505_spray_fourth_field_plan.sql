-- Inclusion in the fourth fungicide plan is stored separately from its execution schedule.
create table public.spray_fourth_field_plan (
 planting_record_id uuid primary key references public.operation_records(id) on delete cascade,
 included boolean not null,
 version integer not null default 1
);
alter table public.spray_fourth_field_plan enable row level security;
revoke all on public.spray_fourth_field_plan from public,anon,authenticated;
grant select on public.spray_fourth_field_plan to authenticated;
create policy spray_fourth_field_plan_read on public.spray_fourth_field_plan for select to authenticated
 using (exists(select 1 from public.operation_records r where r.id=planting_record_id and public.can_access_farm(r.fazenda)));

create function public.save_spray_fourth_field_plan(p_changes jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare
 change jsonb;
 source public.operation_records;
 existing public.spray_fourth_field_plan;
 desired boolean;
begin
 if not coalesce(public.can_edit_operations(),false) then
  raise exception 'Seu perfil não permite planejar aplicações.' using errcode='42501';
 end if;
 if jsonb_typeof(p_changes) is distinct from 'array' then
  raise exception 'Informe um planejamento válido.' using errcode='23514';
 end if;
 if jsonb_array_length(p_changes) not between 1 and 1000 then
  raise exception 'Altere entre 1 e 1000 talhões por vez.' using errcode='23514';
 end if;
 for change in select value from jsonb_array_elements(p_changes) order by value->>'plantingId'
 loop
  select * into source from public.operation_records r where r.id=(change->>'plantingId')::uuid for update;
  if source.id is null or not coalesce(public.can_access_farm(source.fazenda),false) then
   raise exception 'Sem acesso ao talhão.' using errcode='42501';
  end if;
  desired:=(change->>'selected')::boolean;
  if desired is null or source.operation_type<>'plantio' or source.data_plantio is null or source.area_realizada<=0
      or source.status not in ('em_andamento','concluido') or not exists(
       select 1 from public.farm_fields f where (f.farm_code,f.campo)=(source.fazenda,source.campo)
        and not coalesce((f.feature->'properties'->>'OperationalArchived')::boolean,false)) then
   raise exception 'O talhão % / % precisa ter plantio registrado e estar ativo.',source.fazenda,source.campo using errcode='23514';
  end if;
  select * into existing from public.spray_fourth_field_plan p where p.planting_record_id=source.id;
  if existing.version is distinct from (change->>'version')::integer then
   raise exception 'O planejamento mudou. Recarregue as aplicações.' using errcode='40001';
  end if;
  if exists(select 1 from public.spray_applications a where a.planting_record_id=source.id and a.stage_id='fung4'
   and (a.deleted or (not desired and (a.started_date is not null or a.actual_date is not null or a.completed_without_date))))
   or (not desired and exists(select 1 from public.spray_schedules s where s.planting_record_id=source.id and s.fung4_date is not null)) then
   raise exception 'O 4º fungicida do talhão % / % já tem execução registrada ou está excluído.',source.fazenda,source.campo using errcode='23514';
  end if;
  if existing.planting_record_id is null then
   insert into public.spray_fourth_field_plan(planting_record_id,included) values(source.id,desired);
  elsif existing.included is distinct from desired then
   update public.spray_fourth_field_plan set included=desired,version=version+1 where planting_record_id=source.id;
  end if;
 end loop;
end;
$$;
revoke execute on function public.save_spray_fourth_field_plan(jsonb) from public,anon,authenticated;
grant execute on function public.save_spray_fourth_field_plan(jsonb) to authenticated;
