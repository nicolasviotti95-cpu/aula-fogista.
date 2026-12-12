-- Evaluaciones privadas por alumno para Aula Foguista.
-- Ejecutar una vez en Supabase SQL Editor antes de usar evaluaciones reales.

create table if not exists public.course_staff (
  email text primary key,
  role text not null check (role in ('owner','teacher')),
  active boolean not null default true,
  created_at timestamptz not null default now()
);
alter table public.course_staff enable row level security;
revoke all on public.course_staff from anon, authenticated;

insert into public.course_staff (email, role, active) values
  ('nicolasviotti95@gmail.com','owner',true),
  ('villarroyagonzalo@gmail.com','teacher',true)
on conflict (email) do update set role=excluded.role, active=true;

create or replace function public.has_active_course_access()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.course_access ca
    where lower(ca.email) = lower(coalesce(auth.jwt()->>'email',''))
      and ca.active = true
      and (ca.access_until is null or ca.access_until > now())
  );
$$;

create or replace function public.is_course_staff()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.course_staff s
    where lower(s.email) = lower(coalesce(auth.jwt()->>'email',''))
      and s.active = true
  );
$$;
revoke all on function public.has_active_course_access() from public, anon;
revoke all on function public.is_course_staff() from public, anon;
grant execute on function public.has_active_course_access() to authenticated;
grant execute on function public.is_course_staff() to authenticated;

create table if not exists public.course_assessments (
  id uuid primary key default gen_random_uuid(),
  module_title text not null,
  title text not null,
  instructions text not null default '',
  time_limit_minutes integer not null default 0 check (time_limit_minutes between 0 and 600),
  max_attempts integer not null default 1 check (max_attempts between 1 and 20),
  status text not null default 'draft' check (status in ('draft','published','closed')),
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.course_assessment_questions (
  id uuid primary key default gen_random_uuid(),
  assessment_id uuid not null references public.course_assessments(id) on delete cascade,
  position integer not null check (position >= 0),
  prompt text not null,
  question_type text not null check (question_type in ('choice','written')),
  options jsonb not null default '[]'::jsonb,
  points numeric(7,2) not null default 1 check (points > 0 and points <= 1000),
  created_at timestamptz not null default now(),
  unique (assessment_id, position),
  check (
    (question_type='choice' and jsonb_typeof(options)='array' and jsonb_array_length(options) >= 2)
    or (question_type='written' and options='[]'::jsonb)
  )
);

-- Las claves correctas van en una tabla separada que los alumnos nunca pueden consultar.
create table if not exists public.course_assessment_answer_keys (
  question_id uuid primary key references public.course_assessment_questions(id) on delete cascade,
  correct_option integer not null check (correct_option >= 0),
  created_at timestamptz not null default now()
);

create table if not exists public.course_assessment_attempts (
  id uuid primary key default gen_random_uuid(),
  assessment_id uuid not null references public.course_assessments(id) on delete restrict,
  user_id uuid not null references auth.users(id) on delete restrict,
  student_email text not null,
  student_name text not null,
  attempt_number integer not null check (attempt_number >= 1),
  status text not null default 'in_progress' check (status in ('in_progress','submitted','graded')),
  started_at timestamptz not null default now(),
  submitted_at timestamptz,
  unique (assessment_id,user_id,attempt_number)
);

create table if not exists public.course_assessment_responses (
  id uuid primary key default gen_random_uuid(),
  attempt_id uuid not null references public.course_assessment_attempts(id) on delete cascade,
  question_id uuid not null references public.course_assessment_questions(id) on delete restrict,
  answer_text text,
  selected_option integer,
  awarded_points numeric(7,2) not null default 0 check (awarded_points >= 0),
  teacher_feedback text not null default '',
  created_at timestamptz not null default now(),
  unique (attempt_id,question_id)
);

-- La nota y la devolución global se guardan aparte y solo se muestran tras corregir.
create table if not exists public.course_assessment_reviews (
  attempt_id uuid primary key references public.course_assessment_attempts(id) on delete cascade,
  total_score numeric(8,2) not null default 0 check (total_score >= 0),
  max_score numeric(8,2) not null default 0 check (max_score >= 0),
  teacher_feedback text not null default '',
  graded_by uuid not null references auth.users(id) on delete restrict,
  graded_at timestamptz not null default now()
);

create index if not exists course_assessments_status_idx on public.course_assessments(status,created_at desc);
create index if not exists course_assessment_questions_assessment_idx on public.course_assessment_questions(assessment_id,position);
create index if not exists course_assessment_attempts_student_idx on public.course_assessment_attempts(user_id,assessment_id,started_at desc);
create index if not exists course_assessment_attempts_queue_idx on public.course_assessment_attempts(status,submitted_at);
create index if not exists course_assessment_responses_attempt_idx on public.course_assessment_responses(attempt_id);

alter table public.course_assessments enable row level security;
alter table public.course_assessment_questions enable row level security;
alter table public.course_assessment_answer_keys enable row level security;
alter table public.course_assessment_attempts enable row level security;
alter table public.course_assessment_responses enable row level security;
alter table public.course_assessment_reviews enable row level security;

revoke all on public.course_assessments, public.course_assessment_questions,
  public.course_assessment_answer_keys, public.course_assessment_attempts,
  public.course_assessment_responses, public.course_assessment_reviews
from anon, authenticated;
grant select, insert, update, delete on public.course_assessments,
  public.course_assessment_questions, public.course_assessment_answer_keys
to authenticated;
grant select on public.course_assessment_attempts,
  public.course_assessment_responses, public.course_assessment_reviews
to authenticated;

drop policy if exists course_assessments_read on public.course_assessments;
create policy course_assessments_read on public.course_assessments for select to authenticated
using (public.is_course_staff() or (status='published' and public.has_active_course_access()));
drop policy if exists course_assessments_staff_insert on public.course_assessments;
create policy course_assessments_staff_insert on public.course_assessments for insert to authenticated
with check (public.is_course_staff() and created_by=auth.uid());
drop policy if exists course_assessments_staff_update on public.course_assessments;
create policy course_assessments_staff_update on public.course_assessments for update to authenticated
using (public.is_course_staff()) with check (public.is_course_staff());
drop policy if exists course_assessments_staff_delete on public.course_assessments;
create policy course_assessments_staff_delete on public.course_assessments for delete to authenticated
using (public.is_course_staff());

drop policy if exists course_assessment_questions_read on public.course_assessment_questions;
create policy course_assessment_questions_read on public.course_assessment_questions for select to authenticated
using (
  public.is_course_staff()
  or (
    public.has_active_course_access()
    and exists (
      select 1 from public.course_assessment_attempts a
      where a.assessment_id=course_assessment_questions.assessment_id
        and a.user_id=auth.uid() and a.status in ('in_progress','graded')
    )
  )
);
drop policy if exists course_assessment_questions_staff_insert on public.course_assessment_questions;
create policy course_assessment_questions_staff_insert on public.course_assessment_questions for insert to authenticated
with check (public.is_course_staff());
drop policy if exists course_assessment_questions_staff_update on public.course_assessment_questions;
create policy course_assessment_questions_staff_update on public.course_assessment_questions for update to authenticated
using (public.is_course_staff()) with check (public.is_course_staff());
drop policy if exists course_assessment_questions_staff_delete on public.course_assessment_questions;
create policy course_assessment_questions_staff_delete on public.course_assessment_questions for delete to authenticated
using (public.is_course_staff());

drop policy if exists course_assessment_keys_staff_only on public.course_assessment_answer_keys;
create policy course_assessment_keys_staff_only on public.course_assessment_answer_keys for all to authenticated
using (public.is_course_staff()) with check (public.is_course_staff());

drop policy if exists course_assessment_attempts_read_own_or_staff on public.course_assessment_attempts;
create policy course_assessment_attempts_read_own_or_staff on public.course_assessment_attempts for select to authenticated
using (public.is_course_staff() or (user_id=auth.uid() and public.has_active_course_access()));

drop policy if exists course_assessment_responses_read_private on public.course_assessment_responses;
create policy course_assessment_responses_read_private on public.course_assessment_responses for select to authenticated
using (
  public.is_course_staff()
  or exists (
    select 1 from public.course_assessment_attempts a
    where a.id=course_assessment_responses.attempt_id
      and a.user_id=auth.uid() and a.status in ('in_progress','graded')
      and public.has_active_course_access()
  )
);

drop policy if exists course_assessment_reviews_read_private on public.course_assessment_reviews;
create policy course_assessment_reviews_read_private on public.course_assessment_reviews for select to authenticated
using (
  public.is_course_staff()
  or exists (
    select 1 from public.course_assessment_attempts a
    where a.id=course_assessment_reviews.attempt_id
      and a.user_id=auth.uid() and a.status='graded'
      and public.has_active_course_access()
  )
);

create or replace function public.start_course_assessment(p_assessment_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_assessment public.course_assessments%rowtype;
  v_attempt_id uuid;
  v_count integer;
  v_email text;
  v_name text;
begin
  if auth.uid() is null or not public.has_active_course_access() then
    raise exception 'No tienes acceso activo al curso.';
  end if;
  select * into v_assessment from public.course_assessments
  where id=p_assessment_id and status='published';
  if not found then raise exception 'La evaluación no está disponible.'; end if;

  select id into v_attempt_id from public.course_assessment_attempts
  where assessment_id=p_assessment_id and user_id=auth.uid() and status='in_progress'
  order by attempt_number desc limit 1;
  if v_attempt_id is not null then return v_attempt_id; end if;

  select count(*) into v_count from public.course_assessment_attempts
  where assessment_id=p_assessment_id and user_id=auth.uid();
  if v_count >= v_assessment.max_attempts then
    raise exception 'Ya alcanzaste el máximo de intentos para esta evaluación.';
  end if;
  if not exists(select 1 from public.course_assessment_questions q where q.assessment_id=p_assessment_id) then
    raise exception 'El docente todavía no cargó las preguntas.';
  end if;

  v_email:=lower(coalesce(auth.jwt()->>'email',''));
  v_name:=coalesce(
    nullif(auth.jwt()->'user_metadata'->>'full_name',''),
    nullif(auth.jwt()->'user_metadata'->>'name',''),
    split_part(v_email,'@',1)
  );
  insert into public.course_assessment_attempts
    (assessment_id,user_id,student_email,student_name,attempt_number)
  values (p_assessment_id,auth.uid(),v_email,v_name,v_count+1)
  returning id into v_attempt_id;
  return v_attempt_id;
end;
$$;

create or replace function public.save_course_assessment_progress(p_attempt_id uuid,p_responses jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $
declare
  v_attempt public.course_assessment_attempts%rowtype;
  v_item jsonb;
  v_question public.course_assessment_questions%rowtype;
  v_selected integer;
  v_answer text;
begin
  if auth.uid() is null or not public.has_active_course_access() then
    raise exception 'No tienes acceso activo al curso.';
  end if;
  select * into v_attempt from public.course_assessment_attempts
  where id=p_attempt_id and user_id=auth.uid() for update;
  if not found or v_attempt.status<>'in_progress' then
    raise exception 'Este intento ya fue enviado o no te pertenece.';
  end if;
  if jsonb_typeof(p_responses)<>'array' then raise exception 'Respuestas inválidas.'; end if;

  for v_item in select value from jsonb_array_elements(p_responses)
  loop
    select * into v_question
    from public.course_assessment_questions q
    where q.id=(v_item->>'question_id')::uuid
      and q.assessment_id=v_attempt.assessment_id;
    if not found then raise exception 'La pregunta no pertenece a este intento.'; end if;

    v_selected:=null;
    v_answer:=null;
    if v_question.question_type='choice' then
      if coalesce(v_item->>'selected_option','') ~ '^[0-9]+
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_attempt public.course_assessment_attempts%rowtype;
  v_question public.course_assessment_questions%rowtype;
  v_payload jsonb;
  v_selected integer;
  v_correct integer;
  v_answer text;
  v_total numeric(8,2):=0;
  v_max numeric(8,2):=0;
  v_count integer;
begin
  if auth.uid() is null or not public.has_active_course_access() then
    raise exception 'No tienes acceso activo al curso.';
  end if;
  select * into v_attempt from public.course_assessment_attempts
  where id=p_attempt_id and user_id=auth.uid() for update;
  if not found or v_attempt.status<>'in_progress' then
    raise exception 'Este intento ya fue enviado o no te pertenece.';
  end if;
  if jsonb_typeof(p_responses)<>'array' then raise exception 'Respuestas inválidas.'; end if;
  select count(*) into v_count from public.course_assessment_questions
  where assessment_id=v_attempt.assessment_id;
  if jsonb_array_length(p_responses)<>v_count then raise exception 'Completa todas las preguntas antes de enviar.'; end if;

  for v_question in
    select * from public.course_assessment_questions
    where assessment_id=v_attempt.assessment_id order by position
  loop
    v_payload:=null;
    v_correct:=null;
    select e.value into v_payload
    from jsonb_array_elements(p_responses) e(value)
    where e.value->>'question_id'=v_question.id::text;
    if v_payload is null then raise exception 'Falta una respuesta.'; end if;

    v_selected:=null;v_answer:=null;
    if v_question.question_type='choice' then
      if coalesce(v_payload->>'selected_option','') !~ '^[0-9]+$' then
        raise exception 'Selecciona una opción en cada pregunta.';
      end if;
      v_selected:=(v_payload->>'selected_option')::integer;
      if v_selected<0 or v_selected>=jsonb_array_length(v_question.options) then
        raise exception 'Una opción seleccionada no es válida.';
      end if;
      select correct_option into v_correct from public.course_assessment_answer_keys
      where question_id=v_question.id;
      if v_correct is null then raise exception 'El docente todavía no configuró una respuesta correcta.'; end if;
      if v_selected=v_correct then v_total:=v_total+v_question.points; end if;
    else
      v_answer:=nullif(btrim(v_payload->>'answer_text'),'');
      if v_answer is null then raise exception 'Completa todas las respuestas escritas.'; end if;
    end if;
    v_max:=v_max+v_question.points;
    insert into public.course_assessment_responses
      (attempt_id,question_id,answer_text,selected_option,awarded_points)
    values(p_attempt_id,v_question.id,v_answer,v_selected,
      case when v_question.question_type='choice' and v_selected=v_correct then v_question.points else 0 end)
    on conflict(attempt_id,question_id) do update set
      answer_text=excluded.answer_text,
      selected_option=excluded.selected_option,
      awarded_points=excluded.awarded_points;
  end loop;
  update public.course_assessment_attempts
  set status='submitted',submitted_at=now()
  where id=p_attempt_id;
  -- La nota y la devolución se crearán cuando el docente corrija este intento.
end;
$$;

create or replace function public.grade_course_assessment(p_attempt_id uuid,p_grades jsonb,p_overall_feedback text default '')
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_attempt public.course_assessment_attempts%rowtype;
  v_response public.course_assessment_responses%rowtype;
  v_payload jsonb;
  v_points numeric(7,2);
  v_feedback text;
  v_total numeric(8,2):=0;
  v_max numeric(8,2):=0;
  v_count integer;
begin
  if auth.uid() is null or not public.is_course_staff() then
    raise exception 'Solo el equipo docente puede corregir evaluaciones.';
  end if;
  select * into v_attempt from public.course_assessment_attempts
  where id=p_attempt_id for update;
  if not found or v_attempt.status<>'submitted' then
    raise exception 'La entrega no está pendiente de corrección.';
  end if;
  if jsonb_typeof(p_grades)<>'array' then raise exception 'Correcciones inválidas.'; end if;
  select count(*) into v_count from public.course_assessment_responses where attempt_id=p_attempt_id;
  if jsonb_array_length(p_grades)<>v_count then raise exception 'Revisa todas las respuestas antes de guardar.'; end if;

  for v_response in
    select r.* from public.course_assessment_responses r
    where r.attempt_id=p_attempt_id
  loop
    v_payload:=null;
    select e.value into v_payload from jsonb_array_elements(p_grades) e(value)
    where e.value->>'question_id'=v_response.question_id::text;
    if v_payload is null or coalesce(v_payload->>'points','') !~ '^[0-9]+(\.[0-9]{1,2})?$' then
      raise exception 'Cada respuesta necesita un puntaje válido.';
    end if;
    v_points:=(v_payload->>'points')::numeric;
    select q.points into v_max from public.course_assessment_questions q where q.id=v_response.question_id;
    if v_points<0 or v_points>v_max then raise exception 'Un puntaje supera el máximo de su pregunta.'; end if;
    v_feedback:=left(coalesce(v_payload->>'feedback',''),2000);
    update public.course_assessment_responses
    set awarded_points=v_points,teacher_feedback=v_feedback
    where id=v_response.id;
    v_total:=v_total+v_points;
  end loop;

  select coalesce(sum(q.points),0) into v_max
  from public.course_assessment_questions q
  where q.assessment_id=v_attempt.assessment_id;
  insert into public.course_assessment_reviews
    (attempt_id,total_score,max_score,teacher_feedback,graded_by,graded_at)
  values
    (p_attempt_id,v_total,v_max,left(coalesce(p_overall_feedback,''),4000),auth.uid(),now())
  on conflict(attempt_id) do update set
    total_score=excluded.total_score,
    max_score=excluded.max_score,
    teacher_feedback=excluded.teacher_feedback,
    graded_by=excluded.graded_by,
    graded_at=excluded.graded_at;
  update public.course_assessment_attempts set status='graded' where id=p_attempt_id;
end;
$$;

revoke all on function public.start_course_assessment(uuid) from public, anon;
revoke all on function public.save_course_assessment_progress(uuid,jsonb) from public, anon;
revoke all on function public.submit_course_assessment(uuid,jsonb) from public, anon;
revoke all on function public.grade_course_assessment(uuid,jsonb,text) from public, anon;
grant execute on function public.start_course_assessment(uuid) to authenticated;
grant execute on function public.save_course_assessment_progress(uuid,jsonb) to authenticated;
grant execute on function public.submit_course_assessment(uuid,jsonb) to authenticated;
grant execute on function public.grade_course_assessment(uuid,jsonb,text) to authenticated;
 then
        v_selected:=(v_item->>'selected_option')::integer;
        if v_selected<0 or v_selected>=jsonb_array_length(v_question.options) then
          raise exception 'Una opción seleccionada no es válida.';
        end if;
      end if;
    else
      v_answer:=nullif(left(coalesce(v_item->>'answer_text',''),10000),'');
    end if;

    insert into public.course_assessment_responses
      (attempt_id,question_id,answer_text,selected_option,awarded_points,teacher_feedback)
    values(p_attempt_id,v_question.id,v_answer,v_selected,0,'')
    on conflict(attempt_id,question_id) do update set
      answer_text=excluded.answer_text,
      selected_option=excluded.selected_option;
  end loop;
end;
$;

create or replace function public.submit_course_assessment(p_attempt_id uuid,p_responses jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_attempt public.course_assessment_attempts%rowtype;
  v_question public.course_assessment_questions%rowtype;
  v_payload jsonb;
  v_selected integer;
  v_correct integer;
  v_answer text;
  v_total numeric(8,2):=0;
  v_max numeric(8,2):=0;
  v_count integer;
begin
  if auth.uid() is null or not public.has_active_course_access() then
    raise exception 'No tienes acceso activo al curso.';
  end if;
  select * into v_attempt from public.course_assessment_attempts
  where id=p_attempt_id and user_id=auth.uid() for update;
  if not found or v_attempt.status<>'in_progress' then
    raise exception 'Este intento ya fue enviado o no te pertenece.';
  end if;
  if jsonb_typeof(p_responses)<>'array' then raise exception 'Respuestas inválidas.'; end if;
  select count(*) into v_count from public.course_assessment_questions
  where assessment_id=v_attempt.assessment_id;
  if jsonb_array_length(p_responses)<>v_count then raise exception 'Completa todas las preguntas antes de enviar.'; end if;

  for v_question in
    select * from public.course_assessment_questions
    where assessment_id=v_attempt.assessment_id order by position
  loop
    v_payload:=null;
    v_correct:=null;
    select e.value into v_payload
    from jsonb_array_elements(p_responses) e(value)
    where e.value->>'question_id'=v_question.id::text;
    if v_payload is null then raise exception 'Falta una respuesta.'; end if;

    v_selected:=null;v_answer:=null;
    if v_question.question_type='choice' then
      if coalesce(v_payload->>'selected_option','') !~ '^[0-9]+$' then
        raise exception 'Selecciona una opción en cada pregunta.';
      end if;
      v_selected:=(v_payload->>'selected_option')::integer;
      if v_selected<0 or v_selected>=jsonb_array_length(v_question.options) then
        raise exception 'Una opción seleccionada no es válida.';
      end if;
      select correct_option into v_correct from public.course_assessment_answer_keys
      where question_id=v_question.id;
      if v_correct is null then raise exception 'El docente todavía no configuró una respuesta correcta.'; end if;
      if v_selected=v_correct then v_total:=v_total+v_question.points; end if;
    else
      v_answer:=nullif(btrim(v_payload->>'answer_text'),'');
      if v_answer is null then raise exception 'Completa todas las respuestas escritas.'; end if;
    end if;
    v_max:=v_max+v_question.points;
    insert into public.course_assessment_responses
      (attempt_id,question_id,answer_text,selected_option,awarded_points)
    values(p_attempt_id,v_question.id,v_answer,v_selected,
      case when v_question.question_type='choice' and v_selected=v_correct then v_question.points else 0 end)
    on conflict(attempt_id,question_id) do update set
      answer_text=excluded.answer_text,
      selected_option=excluded.selected_option,
      awarded_points=excluded.awarded_points;
  end loop;
  update public.course_assessment_attempts
  set status='submitted',submitted_at=now()
  where id=p_attempt_id;
  -- La nota y la devolución se crearán cuando el docente corrija este intento.
end;
$$;

create or replace function public.grade_course_assessment(p_attempt_id uuid,p_grades jsonb,p_overall_feedback text default '')
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_attempt public.course_assessment_attempts%rowtype;
  v_response public.course_assessment_responses%rowtype;
  v_payload jsonb;
  v_points numeric(7,2);
  v_feedback text;
  v_total numeric(8,2):=0;
  v_max numeric(8,2):=0;
  v_count integer;
begin
  if auth.uid() is null or not public.is_course_staff() then
    raise exception 'Solo el equipo docente puede corregir evaluaciones.';
  end if;
  select * into v_attempt from public.course_assessment_attempts
  where id=p_attempt_id for update;
  if not found or v_attempt.status<>'submitted' then
    raise exception 'La entrega no está pendiente de corrección.';
  end if;
  if jsonb_typeof(p_grades)<>'array' then raise exception 'Correcciones inválidas.'; end if;
  select count(*) into v_count from public.course_assessment_responses where attempt_id=p_attempt_id;
  if jsonb_array_length(p_grades)<>v_count then raise exception 'Revisa todas las respuestas antes de guardar.'; end if;

  for v_response in
    select r.* from public.course_assessment_responses r
    where r.attempt_id=p_attempt_id
  loop
    v_payload:=null;
    select e.value into v_payload from jsonb_array_elements(p_grades) e(value)
    where e.value->>'question_id'=v_response.question_id::text;
    if v_payload is null or coalesce(v_payload->>'points','') !~ '^[0-9]+(\.[0-9]{1,2})?$' then
      raise exception 'Cada respuesta necesita un puntaje válido.';
    end if;
    v_points:=(v_payload->>'points')::numeric;
    select q.points into v_max from public.course_assessment_questions q where q.id=v_response.question_id;
    if v_points<0 or v_points>v_max then raise exception 'Un puntaje supera el máximo de su pregunta.'; end if;
    v_feedback:=left(coalesce(v_payload->>'feedback',''),2000);
    update public.course_assessment_responses
    set awarded_points=v_points,teacher_feedback=v_feedback
    where id=v_response.id;
    v_total:=v_total+v_points;
  end loop;

  select coalesce(sum(q.points),0) into v_max
  from public.course_assessment_questions q
  where q.assessment_id=v_attempt.assessment_id;
  insert into public.course_assessment_reviews
    (attempt_id,total_score,max_score,teacher_feedback,graded_by,graded_at)
  values
    (p_attempt_id,v_total,v_max,left(coalesce(p_overall_feedback,''),4000),auth.uid(),now())
  on conflict(attempt_id) do update set
    total_score=excluded.total_score,
    max_score=excluded.max_score,
    teacher_feedback=excluded.teacher_feedback,
    graded_by=excluded.graded_by,
    graded_at=excluded.graded_at;
  update public.course_assessment_attempts set status='graded' where id=p_attempt_id;
end;
$$;

revoke all on function public.start_course_assessment(uuid) from public, anon;
revoke all on function public.submit_course_assessment(uuid,jsonb) from public, anon;
revoke all on function public.grade_course_assessment(uuid,jsonb,text) from public, anon;
grant execute on function public.start_course_assessment(uuid) to authenticated;
grant execute on function public.submit_course_assessment(uuid,jsonb) to authenticated;
grant execute on function public.grade_course_assessment(uuid,jsonb,text) to authenticated;
