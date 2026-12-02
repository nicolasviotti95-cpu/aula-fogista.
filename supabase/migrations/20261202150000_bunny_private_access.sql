-- Conecta la membresía del curso con el catálogo y el almacenamiento privado.
-- Ejecutar una sola vez, después de biblioteca-privada.sql.

alter table public.course_materials
  add column if not exists bunny_video_id text;

alter table public.course_materials
  alter column storage_path drop not null;

create table if not exists public.course_access (
  email text primary key,
  active boolean not null default true,
  access_until timestamptz,
  created_at timestamptz not null default now()
);

alter table public.course_access enable row level security;
revoke all on public.course_access from anon, authenticated;
grant select on public.course_access to authenticated;

create policy "Aula Foguista members read their active access"
on public.course_access
for select
to authenticated
using (
  lower(email) = lower((select auth.jwt()->>'email'))
  and active = true
  and (access_until is null or access_until > now())
);

-- Mantiene acceso al equipo ya registrado; alumnos nuevos se añaden desde Table Editor.
insert into public.course_access (email, active, access_until)
select lower(email), true, null
from auth.users
where email is not null
on conflict (email) do nothing;

alter policy "Aula Foguista members read active course materials"
on public.course_materials
using (
  active = true
  and exists (
    select 1
    from public.course_access ca
    where lower(ca.email) = lower((select auth.jwt()->>'email'))
      and ca.active = true
      and (ca.access_until is null or ca.access_until > now())
  )
);

alter policy "Aula Foguista members read private course files"
on storage.objects
using (
  bucket_id = 'foguista-materiales'
  and exists (
    select 1
    from public.course_access ca
    where lower(ca.email) = lower((select auth.jwt()->>'email'))
      and ca.active = true
      and (ca.access_until is null or ca.access_until > now())
  )
);
