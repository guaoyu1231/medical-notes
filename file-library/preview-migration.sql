begin;

alter policy "published study files downloadable" on storage.objects to authenticated using (
  bucket_id='study-files' and (select public.is_file_admin()) and exists (select 1 from public.study_files where object_key=storage.objects.name)
);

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

commit;
