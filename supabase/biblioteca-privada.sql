-- Biblioteca privada del Aula Foguista
-- Ejecutar una sola vez en Supabase > SQL Editor > New query.

-- Bucket privado para videos y documentos del curso.
insert into storage.buckets (id, name, public)
values ('foguista-materiales', 'foguista-materiales', false)
on conflict (id) do update set public = false;

-- El catálogo guarda la ubicación privada y los datos que se muestran en el aula.
create table if not exists public.course_materials (
  id uuid primary key default gen_random_uuid(),
  module_key text not null,
  module_title text not null,
  module_description text not null default '',
  module_order integer not null default 0,
  title text not null,
  description text not null default '',
  kind text not null check (kind in ('video', 'doc')),
  storage_path text not null unique,
  position integer not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

alter table public.course_materials enable row level security;
revoke all on public.course_materials from anon, authenticated;
grant select on public.course_materials to authenticated;

drop policy if exists "Authorized students read active course materials" on public.course_materials;
create policy "Authorized students read active course materials"
on public.course_materials
for select
to authenticated
using (active = true);

-- Los alumnos autenticados pueden ver y reproducir los objetos del bucket.
-- No se concede upload/delete desde la web; el equipo carga los archivos desde el panel de Supabase.
drop policy if exists "Authorized students read private course files" on storage.objects;
create policy "Authorized students read private course files"
on storage.objects
for select
to authenticated
using (bucket_id = 'foguista-materiales');
