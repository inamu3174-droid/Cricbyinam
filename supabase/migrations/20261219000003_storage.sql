-- Storage buckets: team logos (public read) and replay clips (private, signed URLs).
-- Object path convention: <owner_user_id>/<anything>  — the first folder is the owner's uid.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('team-logos', 'team-logos', true, 2097152, array['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml']),
  ('replay-clips', 'replay-clips', false, 52428800, array['video/mp4', 'video/webm'])
on conflict (id) do nothing;

create policy "logos: owner write" on storage.objects for insert to authenticated
  with check (bucket_id = 'team-logos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "logos: owner update" on storage.objects for update to authenticated
  using (bucket_id = 'team-logos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "logos: owner delete" on storage.objects for delete to authenticated
  using (bucket_id = 'team-logos' and (storage.foldername(name))[1] = auth.uid()::text);

-- Replay clips are stored under <match_id>/<detection_id>.mp4 and readable by anyone who can view the match.
create policy "clips: scorer write" on storage.objects for insert to authenticated
  with check (bucket_id = 'replay-clips' and can_score_match(((storage.foldername(name))[1])::uuid));
create policy "clips: viewer read" on storage.objects for select to authenticated, anon
  using (bucket_id = 'replay-clips' and can_view_match(((storage.foldername(name))[1])::uuid));
