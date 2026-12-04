-- D단계(표 잠금) 되돌리기 — 잠금 직후 사이트에 문제가 생겼을 때만 사용한다. 이전 상태(누구나 읽기·쓰기 가능)로 돌아가므로 임시 조치로만 쓸 것.
-- 이전 상태: 12개 표에 anon 대상 "allow all <표>" 정책(ALL, using true, with check true), anon·authenticated 에 표 권한 전부, users 는 열 단위 읽기만.
create policy "allow all app_settings"   on public.app_settings   for all to anon using (true) with check (true);
create policy "allow all chat_logs"      on public.chat_logs      for all to anon using (true) with check (true);
create policy "allow all documents"      on public.documents      for all to anon using (true) with check (true);
create policy "allow all group_members"  on public.group_members  for all to anon using (true) with check (true);
create policy "allow all group_products" on public.group_products for all to anon using (true) with check (true);
create policy "allow all groups"         on public.groups         for all to anon using (true) with check (true);
create policy "allow all inquiries"      on public.inquiries      for all to anon using (true) with check (true);
create policy "allow all models"         on public.models         for all to anon using (true) with check (true);
create policy "allow all notices"        on public.notices        for all to anon using (true) with check (true);
create policy "allow all products"       on public.products       for all to anon using (true) with check (true);
create policy "allow all user_chat_logs" on public.user_chat_logs for all to anon using (true) with check (true);
create policy "allow all users"          on public.users          for all to anon using (true) with check (true);
grant all on public.app_settings, public.chat_logs, public.documents, public.group_members, public.group_products, public.groups,
             public.inquiries, public.models, public.notices, public.products, public.user_chat_logs
  to anon, authenticated;
-- users 는 C단계 이후 상태(비밀번호 열 제외 읽기만)로 복구: 비밀번호 열은 다시 열지 않는다
grant select (id, name, dept, role, status, created_at, last_login) on public.users to anon, authenticated;
grant execute on function public.get_db_usage(), public.get_storage_usage() to anon, authenticated;
