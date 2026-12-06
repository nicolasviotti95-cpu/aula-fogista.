-- Notificaciones internas del aula para preguntas y respuestas del foro.
-- Ejecutar después de que exista public.course_forum y public.course_access.

create table if not exists public.course_notifications (
  id uuid primary key default gen_random_uuid(),
  recipient_email text not null,
  event_type text not null check (event_type in ('question','reply')),
  actor_name text not null default 'Participante',
  forum_title text not null,
  forum_id uuid not null references public.course_forum(id) on delete cascade,
  created_at timestamptz not null default now(),
  read_at timestamptz
);

alter table public.course_notifications enable row level security;
revoke all on public.course_notifications from anon, authenticated;
grant select on public.course_notifications to authenticated;
grant update (read_at) on public.course_notifications to authenticated;

drop policy if exists course_notifications_read_own_active on public.course_notifications;
create policy course_notifications_read_own_active
on public.course_notifications for select to authenticated
using (
  lower(recipient_email) = lower((select auth.jwt()->>'email'))
  and exists (
    select 1 from public.course_access ca
    where lower(ca.email) = lower((select auth.jwt()->>'email'))
      and ca.active = true
      and (ca.access_until is null or ca.access_until > now())
  )
);

drop policy if exists course_notifications_update_own_active on public.course_notifications;
create policy course_notifications_update_own_active
on public.course_notifications for update to authenticated
using (
  lower(recipient_email) = lower((select auth.jwt()->>'email'))
  and exists (
    select 1 from public.course_access ca
    where lower(ca.email) = lower((select auth.jwt()->>'email'))
      and ca.active = true
      and (ca.access_until is null or ca.access_until > now())
  )
)
with check (
  lower(recipient_email) = lower((select auth.jwt()->>'email'))
  and exists (
    select 1 from public.course_access ca
    where lower(ca.email) = lower((select auth.jwt()->>'email'))
      and ca.active = true
      and (ca.access_until is null or ca.access_until > now())
  )
);

create or replace function public.notify_course_forum_activity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_author_email text;
  v_forum_title text;
  v_event_type text;
  v_forum_id uuid;
begin
  select lower(u.email) into v_author_email
  from auth.users u
  where u.id = new.author_id;

  if new.parent_id is null then
    v_event_type := 'question';
    v_forum_id := new.id;
    v_forum_title := coalesce(nullif(new.title, ''), 'Pregunta del foro');
  else
    v_event_type := 'reply';
    v_forum_id := new.parent_id;
    select coalesce(nullif(parent.title, ''), 'Pregunta del foro')
      into v_forum_title
    from public.course_forum parent
    where parent.id = new.parent_id;
    v_forum_title := coalesce(v_forum_title, 'Pregunta del foro');
  end if;

  insert into public.course_notifications
    (recipient_email, event_type, actor_name, forum_title, forum_id)
  select lower(ca.email), v_event_type,
    coalesce(nullif(new.author_name, ''), 'Participante'),
    v_forum_title, v_forum_id
  from public.course_access ca
  where ca.active = true
    and (ca.access_until is null or ca.access_until > now())
    and lower(ca.email) <> coalesce(v_author_email, '');

  return new;
end;
$$;

revoke all on function public.notify_course_forum_activity() from public, anon, authenticated;

drop trigger if exists course_forum_notify_members on public.course_forum;
create trigger course_forum_notify_members
after insert on public.course_forum
for each row execute function public.notify_course_forum_activity();

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'course_notifications'
  ) then
    alter publication supabase_realtime add table public.course_notifications;
  end if;
end $$;
