alter table public.spray_extra_columns add column archived_at timestamptz;

drop index public.spray_extra_columns_name_idx;
create unique index spray_extra_columns_name_idx on public.spray_extra_columns(ano,cultura,lower(name)) where archived_at is null;

alter policy spray_extra_columns_read on public.spray_extra_columns
 using (archived_at is null and (select public.can_edit_operations()));
alter policy spray_extra_columns_insert on public.spray_extra_columns
 with check (archived_at is null and (select public.can_edit_operations()));
alter policy spray_extra_entries_read on public.spray_extra_entries
 using ((select public.can_edit_operations()) and public.can_access_farm(fazenda)
  and exists(select 1 from public.spray_extra_columns c where c.id=application_id and c.archived_at is null));

create function public.archive_spray_extra_column(p_application uuid)
returns void language plpgsql security definer set search_path='' as $$
begin
 if not coalesce(public.can_edit_operations(),false) then
  raise exception 'Seu perfil não permite remover aplicações.' using errcode='42501';
 end if;
 perform 1 from public.spray_extra_columns where id=p_application and archived_at is null for update;
 if not found then
  raise exception 'A aplicação mudou ou já foi removida. Recarregue os dados.' using errcode='40001';
 end if;
 if exists(select 1 from public.spray_extra_entries e where e.application_id=p_application and not public.can_access_farm(e.fazenda)) then
  raise exception 'Esta aplicação tem talhões de fazendas fora do seu acesso. Peça a remoção a um administrador.' using errcode='23514';
 end if;
 update public.spray_extra_columns set archived_at=statement_timestamp() where id=p_application;
end;
$$;
revoke execute on function public.archive_spray_extra_column(uuid) from public,anon,authenticated;
grant execute on function public.archive_spray_extra_column(uuid) to authenticated;

create function public.require_active_spray_extra_column()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 perform 1 from public.spray_extra_columns where id=new.application_id and archived_at is null for share;
 if not found then
  raise exception 'Esta aplicação foi removida. Recarregue os dados.' using errcode='40001';
 end if;
 return new;
end;
$$;
revoke execute on function public.require_active_spray_extra_column() from public,anon,authenticated;
create trigger spray_extra_require_active_column before insert or update on public.spray_extra_entries
 for each row execute function public.require_active_spray_extra_column();
