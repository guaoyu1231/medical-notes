begin;

grant delete on public.study_files to authenticated;
create policy "only owner deletes file entries" on public.study_files for delete to authenticated
  using ((select public.is_file_admin()));
create policy "only owner deletes library objects" on storage.objects for delete to authenticated
  using (bucket_id in ('study-files','study-previews') and (select public.is_file_admin()));

commit;
