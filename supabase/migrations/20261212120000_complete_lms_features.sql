-- Funciones completas del aula: módulos, accesos, seguimiento, evaluaciones configurables, avisos de materiales y certificado.
-- Ejecutar después de las migraciones anteriores del aula.

create table if not exists public.course_modules (
  module_key text primary key check (module_key ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  module_title text not null,
  module_description text not null default '',
  module_order integer not null default 0 check (module_order >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
insert into public.course_modules(module_key,module_title,module_description,module_order)
select distinct on (m.module_key) m.module_key,m.module_title,coalesce(m.module_description,''),m.module_order
from public.course_materials m
where coalesce(m.module_key,'')<>''
order by m.module_key,m.module_order,m.module_title
on conflict(module_key) do nothing;
alter table public.course_modules enable row level security;
revoke all on public.course_modules from anon, authenticated;
grant select,insert,update,delete on public.course_modules to authenticated;
drop policy if exists course_modules_read on public.course_modules;
create policy course_modules_read on public.course_modules for select to authenticated
using (public.is_course_staff() or public.has_active_course_access());
drop policy if exists course_modules_staff_insert on public.course_modules;
create policy course_modules_staff_insert on public.course_modules for insert to authenticated
with check (public.is_course_staff());
drop policy if exists course_modules_staff_update on public.course_modules;
create policy course_modules_staff_update on public.course_modules for update to authenticated
using (public.is_course_staff()) with check (public.is_course_staff());
drop policy if exists course_modules_staff_delete on public.course_modules;
create policy course_modules_staff_delete on public.course_modules for delete to authenticated
using (public.is_course_staff());

alter table public.course_assessments
  add column if not exists deadline_at timestamptz,
  add column if not exists passing_percentage numeric(5,2) not null default 70
    check (passing_percentage between 0 and 100);

drop policy if exists course_assessments_read on public.course_assessments;
create policy course_assessments_read on public.course_assessments for select to authenticated
using (public.is_course_staff() or (public.has_active_course_access() and status in ('published','closed')));

alter table public.course_notifications add column if not exists material_id uuid
  references public.course_materials(id) on delete cascade;
alter table public.course_notifications drop constraint if exists course_notifications_event_type_check;
alter table public.course_notifications add constraint course_notifications_event_type_check
  check (event_type in ('question','reply','assessment_graded','new_material'));
alter table public.course_notifications drop constraint if exists course_notifications_target_check;
alter table public.course_notifications add constraint course_notifications_target_check check (
  (event_type in ('question','reply') and forum_id is not null and assessment_id is null and material_id is null)
  or (event_type='assessment_graded' and forum_id is null and assessment_id is not null and material_id is null)
  or (event_type='new_material' and forum_id is null and assessment_id is null and material_id is not null)
);

create or replace function public.rename_course_module(p_old_key text,p_new_key text,p_title text,p_description text,p_order integer)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or not public.is_course_staff() then raise exception 'Solo el equipo docente puede gestionar módulos.'; end if;
  if coalesce(p_new_key,'') !~ '^[a-z0-9]+(-[a-z0-9]+)*$' or coalesce(btrim(p_title),'')='' or p_order<0 then
    raise exception 'Revisa el nombre y el orden del módulo.';
  end if;
  if p_old_key<>p_new_key and exists(select 1 from public.course_modules where module_key=p_new_key) then
    raise exception 'Ya existe un módulo con ese nombre.';
  end if;
  update public.course_modules set module_key=p_new_key,module_title=left(btrim(p_title),160),
    module_description=left(coalesce(p_description,''),500),module_order=p_order,updated_at=now()
  where module_key=p_old_key;
  if not found then raise exception 'No se encontró el módulo.'; end if;
  update public.course_materials set module_key=p_new_key,module_title=left(btrim(p_title),160),
    module_description=left(coalesce(p_description,''),500),module_order=p_order
  where module_key=p_old_key;
end; $$;

create or replace function public.delete_empty_course_module(p_module_key text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or not public.is_course_staff() then raise exception 'Solo el equipo docente puede gestionar módulos.'; end if;
  if exists(select 1 from public.course_materials where module_key=p_module_key) then
    raise exception 'Mueve o elimina primero los materiales de este módulo.';
  end if;
  delete from public.course_modules where module_key=p_module_key;
  if not found then raise exception 'No se encontró el módulo.'; end if;
end; $$;
revoke all on function public.rename_course_module(text,text,text,text,integer) from public,anon;
revoke all on function public.delete_empty_course_module(text) from public,anon;
grant execute on function public.rename_course_module(text,text,text,text,integer) to authenticated;
grant execute on function public.delete_empty_course_module(text) to authenticated;

create or replace function public.manage_course_access(p_email text,p_active boolean,p_access_until timestamptz)
returns void language plpgsql security definer set search_path = '' as $$
declare v_email text:=lower(btrim(coalesce(p_email,'')));
begin
  if auth.uid() is null or not public.is_course_staff() then raise exception 'Solo el equipo docente puede gestionar accesos.'; end if;
  if v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then raise exception 'Escribe un correo válido.'; end if;
  if exists(select 1 from public.course_staff where lower(email)=v_email) then
    raise exception 'No se puede modificar el acceso del equipo docente desde esta lista.';
  end if;
  insert into public.course_access(email,active,access_until) values(v_email,p_active,p_access_until)
  on conflict(email) do update set active=excluded.active,access_until=excluded.access_until;
end; $$;
revoke all on function public.manage_course_access(text,boolean,timestamptz) from public,anon;
grant execute on function public.manage_course_access(text,boolean,timestamptz) to authenticated;

create or replace function public.list_course_student_overview()
returns table(email text,active boolean,access_until timestamptz,created_at timestamptz,
  completed_materials bigint,total_materials bigint,completion_percent integer,pending_assessments bigint)
language sql stable security definer set search_path = '' as $$
  select ca.email::text,ca.active,ca.access_until,ca.created_at,
    coalesce(p.completed,0)::bigint,tot.total,
    case when tot.total=0 then 0 else floor(100.0*coalesce(p.completed,0)/tot.total)::integer end,
    coalesce(a.pending,0)::bigint
  from public.course_access ca
  left join auth.users u on lower(u.email)=lower(ca.email)
  cross join (select count(*)::bigint as total from public.course_materials where active=true) tot
  left join lateral (
    select count(distinct cp.material_id)::bigint as completed
    from public.course_progress cp join public.course_materials cm on cm.id=cp.material_id and cm.active=true
    where cp.user_id=u.id
  ) p on true
  left join lateral (
    select count(*)::bigint as pending from public.course_assessment_attempts aa
    where aa.user_id=u.id and aa.status='submitted'
  ) a on true
  where public.is_course_staff()
    and not exists(select 1 from public.course_staff cs where lower(cs.email)=lower(ca.email) and cs.active)
  order by lower(ca.email);
$$;
revoke all on function public.list_course_student_overview() from public,anon;
grant execute on function public.list_course_student_overview() to authenticated;

create or replace function public.start_course_assessment(p_assessment_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_assessment public.course_assessments%rowtype;
  v_attempt_id uuid;
  v_count integer;
  v_email text;
  v_name text;
begin
  if auth.uid() is null or not public.has_active_course_access() then raise exception 'No tienes acceso activo al curso.'; end if;
  select * into v_assessment from public.course_assessments where id=p_assessment_id and status='published';
  if not found then raise exception 'La evaluación no está disponible.'; end if;
  select id into v_attempt_id from public.course_assessment_attempts
  where assessment_id=p_assessment_id and user_id=auth.uid() and status='in_progress'
  order by attempt_number desc limit 1;
  if v_attempt_id is not null then return v_attempt_id; end if;
  if v_assessment.deadline_at is not null and v_assessment.deadline_at<=now() then raise exception 'El plazo para esta evaluación finalizó.'; end if;
  select count(*) into v_count from public.course_assessment_attempts
  where assessment_id=p_assessment_id and user_id=auth.uid();
  if v_count>=v_assessment.max_attempts then raise exception 'Ya alcanzaste el máximo de intentos para esta evaluación.'; end if;
  if not exists(select 1 from public.course_assessment_questions q where q.assessment_id=p_assessment_id) then
    raise exception 'El docente todavía no cargó las preguntas.';
  end if;
  v_email:=lower(coalesce(auth.jwt()->>'email',''));
  v_name:=coalesce(nullif(auth.jwt()->'user_metadata'->>'full_name',''),nullif(auth.jwt()->'user_metadata'->>'name',''),split_part(v_email,'@',1));
  insert into public.course_assessment_attempts(assessment_id,user_id,student_email,student_name,attempt_number)
  values(p_assessment_id,auth.uid(),v_email,v_name,v_count+1) returning id into v_attempt_id;
  return v_attempt_id;
end; $$;

create or replace function public.submit_course_assessment(p_attempt_id uuid,p_responses jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_attempt public.course_assessment_attempts%rowtype;
  v_assessment public.course_assessments%rowtype;
  v_question public.course_assessment_questions%rowtype;
  v_payload jsonb;
  v_selected integer;
  v_correct integer;
  v_answer text;
  v_expired boolean:=false;
  v_total numeric(8,2):=0;
  v_max numeric(8,2):=0;
  v_count integer;
begin
  if auth.uid() is null or not public.has_active_course_access() then raise exception 'No tienes acceso activo al curso.'; end if;
  select * into v_attempt from public.course_assessment_attempts where id=p_attempt_id and user_id=auth.uid() for update;
  if not found or v_attempt.status<>'in_progress' then raise exception 'Este intento ya fue enviado o no te pertenece.'; end if;
  select * into v_assessment from public.course_assessments where id=v_attempt.assessment_id;
  v_expired:=(v_assessment.deadline_at is not null and v_assessment.deadline_at<=now())
    or (v_assessment.time_limit_minutes>0 and v_attempt.started_at+make_interval(mins=>v_assessment.time_limit_minutes)<=now());
  if jsonb_typeof(p_responses)<>'array' then raise exception 'Respuestas inválidas.'; end if;
  select count(*) into v_count from public.course_assessment_questions where assessment_id=v_attempt.assessment_id;
  if jsonb_array_length(p_responses)<>v_count then raise exception 'Envía una respuesta para cada pregunta.'; end if;
  for v_question in select * from public.course_assessment_questions where assessment_id=v_attempt.assessment_id order by position loop
    v_payload:=null;v_correct:=null;
    select e.value into v_payload from jsonb_array_elements(p_responses) e(value)
    where e.value->>'question_id'=v_question.id::text;
    if v_payload is null then raise exception 'Falta una respuesta.'; end if;
    v_selected:=null;v_answer:=null;
    if v_question.question_type='choice' then
      if coalesce(v_payload->>'selected_option','') ~ '^[0-9]+$' then v_selected:=(v_payload->>'selected_option')::integer; end if;
      if v_selected is null and not v_expired then raise exception 'Selecciona una opción en cada pregunta.'; end if;
      if v_selected is not null and (v_selected<0 or v_selected>=jsonb_array_length(v_question.options)) then raise exception 'Una opción seleccionada no es válida.'; end if;
      select correct_option into v_correct from public.course_assessment_answer_keys where question_id=v_question.id;
      if v_correct is null then raise exception 'El docente todavía no configuró una respuesta correcta.'; end if;
    else
      v_answer:=nullif(btrim(v_payload->>'answer_text'),'');
      if v_answer is null and not v_expired then raise exception 'Completa todas las respuestas escritas.'; end if;
    end if;
    v_max:=v_max+v_question.points;
    insert into public.course_assessment_responses(attempt_id,question_id,answer_text,selected_option,awarded_points)
    values(p_attempt_id,v_question.id,v_answer,v_selected,
      case when v_question.question_type='choice' and v_selected is not null and v_selected=v_correct then v_question.points else 0 end)
    on conflict(attempt_id,question_id) do update set answer_text=excluded.answer_text,selected_option=excluded.selected_option,awarded_points=excluded.awarded_points;
  end loop;
  update public.course_assessment_attempts set status='submitted',submitted_at=now() where id=p_attempt_id;
end; $$;

create or replace function public.notify_course_material_published()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.active is true and (tg_op='INSERT' or (tg_op='UPDATE' and old.active is distinct from new.active)) then
    insert into public.course_notifications(recipient_email,event_type,actor_name,forum_title,forum_id,assessment_id,material_id)
    select lower(ca.email),'new_material','Equipo docente',new.title,null,null,new.id
    from public.course_access ca
    where ca.active=true and (ca.access_until is null or ca.access_until>now())
      and not exists(select 1 from public.course_staff cs where lower(cs.email)=lower(ca.email) and cs.active);
  end if;
  return new;
end; $$;
revoke all on function public.notify_course_material_published() from public,anon,authenticated;
drop trigger if exists course_material_notify_students on public.course_materials;
create trigger course_material_notify_students after insert or update of active on public.course_materials
for each row execute function public.notify_course_material_published();

notify pgrst, 'reload schema';
