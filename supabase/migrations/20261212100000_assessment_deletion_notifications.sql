-- Acciones de docente para cerrar el ciclo de evaluaciones: borrado posterior al cierre y aviso privado al alumno.
-- Ejecutar después de 20261211090000_course_assessments.sql y 20261206180000_course_forum_notifications.sql.

alter table public.course_notifications alter column forum_id drop not null;
alter table public.course_notifications
  add column if not exists assessment_id uuid references public.course_assessments(id) on delete cascade;

alter table public.course_notifications drop constraint if exists course_notifications_event_type_check;
alter table public.course_notifications
  add constraint course_notifications_event_type_check
  check (event_type in ('question','reply','assessment_graded'));

alter table public.course_notifications drop constraint if exists course_notifications_target_check;
alter table public.course_notifications
  add constraint course_notifications_target_check
  check (
    (event_type in ('question','reply') and forum_id is not null and assessment_id is null)
    or (event_type='assessment_graded' and forum_id is null and assessment_id is not null)
  );

alter table public.course_assessment_attempts
  drop constraint if exists course_assessment_attempts_assessment_id_fkey;
alter table public.course_assessment_attempts
  add constraint course_assessment_attempts_assessment_id_fkey
  foreign key (assessment_id) references public.course_assessments(id) on delete cascade;

alter table public.course_assessment_responses
  drop constraint if exists course_assessment_responses_question_id_fkey;
alter table public.course_assessment_responses
  add constraint course_assessment_responses_question_id_fkey
  foreign key (question_id) references public.course_assessment_questions(id) on delete cascade;

drop policy if exists course_assessments_read on public.course_assessments;
create policy course_assessments_read on public.course_assessments for select to authenticated
using (
  public.is_course_staff()
  or (
    public.has_active_course_access()
    and (
      status='published'
      or exists (
        select 1 from public.course_assessment_attempts a
        where a.assessment_id=course_assessments.id
          and a.user_id=auth.uid()
          and a.status in ('submitted','graded')
      )
    )
  )
);

drop policy if exists course_assessments_staff_delete on public.course_assessments;
create policy course_assessments_staff_delete on public.course_assessments for delete to authenticated
using (public.is_course_staff() and status='closed');

create or replace function public.delete_closed_course_assessment(p_assessment_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not public.is_course_staff() then
    raise exception 'Solo el equipo docente puede eliminar evaluaciones.';
  end if;
  delete from public.course_assessments
  where id=p_assessment_id and status='closed';
  if not found then
    raise exception 'Solo se pueden eliminar evaluaciones cerradas.';
  end if;
end;
$$;

revoke all on function public.delete_closed_course_assessment(uuid) from public, anon;
grant execute on function public.delete_closed_course_assessment(uuid) to authenticated;

create or replace function public.notify_course_assessment_graded()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_title text;
begin
  if new.status='graded' and old.status is distinct from new.status then
    select title into v_title
    from public.course_assessments
    where id=new.assessment_id;

    insert into public.course_notifications
      (recipient_email,event_type,actor_name,forum_title,forum_id,assessment_id)
    values
      (lower(new.student_email),'assessment_graded','Equipo docente',coalesce(v_title,'Evaluación corregida'),null,new.assessment_id);
  end if;
  return new;
end;
$$;

revoke all on function public.notify_course_assessment_graded() from public, anon, authenticated;
drop trigger if exists course_assessment_notify_student_graded on public.course_assessment_attempts;
create trigger course_assessment_notify_student_graded
after update of status on public.course_assessment_attempts
for each row
when (old.status is distinct from new.status and new.status='graded')
execute function public.notify_course_assessment_graded();

notify pgrst, 'reload schema';
