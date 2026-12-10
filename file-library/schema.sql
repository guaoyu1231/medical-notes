begin;

create schema if not exists private;
create table if not exists private.file_library_admin (
  singleton boolean primary key default true check (singleton),
  user_id uuid not null references auth.users(id) on delete cascade
);

alter table private.file_library_admin enable row level security;

create or replace function public.is_file_admin()
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from private.file_library_admin where user_id = (select auth.uid())
  )
$$;

create table if not exists public.file_categories (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (name = btrim(name) and char_length(name) between 1 and 40),
  created_at timestamptz not null default now()
);
insert into public.file_categories (id, name) values
 ('51000000-0000-4000-8000-000000000001', '内科学'),
 ('51000000-0000-4000-8000-000000000002', '妇科学'),
 ('51000000-0000-4000-8000-000000000003', '儿科学'),
 ('51000000-0000-4000-8000-000000000004', '其他')
on conflict do nothing;

create table if not exists public.study_files (
  object_key text primary key check (object_key ~ '^[a-f0-9-]{36}\.[a-z0-9]+$'),
  category_id uuid not null references public.file_categories(id),
  original_name text not null check (char_length(original_name) between 1 and 255 and original_name !~ '[[:cntrl:]/\\]'),
  uploaded_at timestamptz not null default now()
);
alter table public.file_categories enable row level security;
alter table public.study_files enable row level security;
revoke all on public.file_categories, public.study_files from public, anon, authenticated;
grant select on public.file_categories, public.study_files to anon, authenticated;
grant insert(name) on public.file_categories to authenticated;
grant update(category_id) on public.study_files to authenticated;
revoke all on function public.is_file_admin() from public, anon;
grant execute on function public.is_file_admin() to authenticated;
create policy "file categories readable" on public.file_categories for select to anon,authenticated using (true);
create policy "only owner adds categories" on public.file_categories for insert to authenticated with check ((select public.is_file_admin()));
create policy "published files readable" on public.study_files for select to anon,authenticated using (true);
create policy "only owner changes categories" on public.study_files for update to authenticated
  using ((select public.is_file_admin())) with check ((select public.is_file_admin()));

insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values ('study-files','study-files',false,25000000,array[
 'application/pdf','application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document',
 'application/vnd.ms-powerpoint','application/vnd.openxmlformats-officedocument.presentationml.presentation',
 'application/vnd.ms-excel','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
 'image/jpeg','image/png','image/webp','image/gif','text/plain','text/markdown','text/csv'
])
on conflict(id) do update set public=false, file_size_limit=excluded.file_size_limit,
  allowed_mime_types=excluded.allowed_mime_types;

create policy "only owner uploads study files" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'study-files' and (select public.is_file_admin())
    and name ~ '^[a-f0-9-]{36}\.(pdf|doc|docx|ppt|pptx|xls|xlsx|jpg|jpeg|png|webp|gif|txt|md|csv)$'
  );
create policy "published study files downloadable" on storage.objects for select to authenticated
  using (bucket_id = 'study-files' and (select public.is_file_admin()) and exists (
    select 1 from public.study_files where object_key = storage.objects.name
  ));

create or replace function public.publish_study_file(p_key text, p_name text, p_category uuid)
returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  if not public.is_file_admin() then
    raise exception 'Owner only' using errcode='42501';
  end if;
  if not exists (select 1 from storage.objects where bucket_id='study-files' and name=p_key) then
    raise exception 'Upload has not completed' using errcode='P0002';
  end if;
  if p_key !~ '^[a-f0-9-]{36}\.(pdf|doc|docx|ppt|pptx|xls|xlsx|jpg|jpeg|png|webp|gif|txt|md|csv)$'
     or lower(regexp_replace(p_name, '^.*\.', '')) <> split_part(p_key, '.', 2) then
    raise exception 'Invalid file extension' using errcode='22023';
  end if;
  insert into public.study_files (object_key, original_name, category_id)
  values (p_key, p_name, p_category) on conflict (object_key) do nothing;
end;
$$;
revoke all on function public.publish_study_file(text,text,uuid) from public,anon;
grant execute on function public.publish_study_file(text,text,uuid) to authenticated;

alter table public.study_files add column if not exists preview_count integer not null default 0 check (preview_count between 0 and 100);

insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values ('study-previews','study-previews',false,3000000,array['image/webp'])
on conflict (id) do nothing;

create policy "owner inserts preview pages" on storage.objects for insert to authenticated
  with check (bucket_id='study-previews' and (select public.is_file_admin())
    and name ~ '^[a-f0-9-]{36}\.[a-z0-9]+/[1-9][0-9]{0,2}\.webp$');
create policy "owner updates preview pages" on storage.objects for update to authenticated
  using (bucket_id='study-previews' and (select public.is_file_admin()))
  with check (bucket_id='study-previews' and (select public.is_file_admin())
    and name ~ '^[a-f0-9-]{36}\.[a-z0-9]+/[1-9][0-9]{0,2}\.webp$');
create policy "owner reads preview drafts" on storage.objects for select to authenticated
  using (bucket_id='study-previews' and (select public.is_file_admin()));
create policy "visitors view published preview pages" on storage.objects for select to anon, authenticated
  using (bucket_id='study-previews' and exists (
    select 1 from public.study_files as f
    where f.object_key=split_part(storage.objects.name,'/',1)
      and storage.objects.name in (
        select f.object_key || '/' || page || '.webp' from generate_series(1, f.preview_count) as page
      )
  ));

create or replace function public.publish_study_preview(p_key text, p_count integer)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_file_admin() then raise exception 'Owner only' using errcode='42501'; end if;
  if p_count is null or p_count not between 1 and 100 then
    raise exception 'Invalid preview page count' using errcode='22023';
  end if;
  if exists (
    select 1 from generate_series(1,p_count) as page where not exists (
      select 1 from storage.objects where bucket_id='study-previews' and name=p_key || '/' || page || '.webp'
    )
  ) then
    raise exception 'Preview is incomplete' using errcode='P0002';
  end if;
  update public.study_files set preview_count=p_count where object_key=p_key;
  if not found then raise exception 'File is not published' using errcode='P0002'; end if;
end;
$$;
revoke all on function public.publish_study_preview(text,integer) from public,anon;
grant execute on function public.publish_study_preview(text,integer) to authenticated;

grant delete on public.study_files to authenticated;
create policy "only owner deletes file entries" on public.study_files for delete to authenticated
  using ((select public.is_file_admin()));
create policy "only owner deletes library objects" on storage.objects for delete to authenticated
  using (bucket_id in ('study-files','study-previews') and (select public.is_file_admin()));

commit;
