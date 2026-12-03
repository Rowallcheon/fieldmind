-- 보안 강화 1차 — A단계: "더하기만 하는" 변경 (기존 화면·로그인에 영향 없음)
-- 설계: docs/보안강화_설계.md   실행: Supabase → SQL Editor 에 붙여넣고 Run
-- 되돌리기: drop function / drop column (아래 맨 끝 주석 참고)

-- 1) 열 추가 (pw_hash: 암호화된 비밀번호, last_login: 마지막 로그인 시각)
alter table public.users add column if not exists pw_hash text;
alter table public.users add column if not exists last_login timestamptz;

-- 2) 로그인 확인 — 서버(service_role)만 호출할 수 있다.
--    ① 암호화된 값(pw_hash)이 있으면 그것으로 확인
--    ② 없거나 맞지 않으면(옛 화면에서 비밀번호를 바꾼 경우 포함) 평문 pw로 확인하고, 맞으면 암호화 값을 새로 만들어 둔다
--    (평문 pw는 B단계 전까지 지우지 않는다 → 배포 전의 옛 화면도 계속 로그인된다)
create or replace function public.auth_login(p_id text, p_pw text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r public.users%rowtype; ok boolean := false;
begin
  if p_id is null or p_pw is null or p_pw = '' then return null; end if;
  select * into r from public.users where users.id = p_id;
  if not found then return null; end if;
  if coalesce(r.pw_hash, '') <> '' and r.pw_hash = crypt(p_pw, r.pw_hash) then
    ok := true;
  elsif coalesce(r.pw, '') <> '' and r.pw = p_pw then
    ok := true;
    update public.users set pw_hash = crypt(p_pw, gen_salt('bf', 8)) where users.id = p_id;
  end if;
  if not ok then return null; end if;
  return jsonb_build_object('id', r.id, 'name', r.name, 'dept', coalesce(r.dept, ''), 'role', r.role, 'status', r.status);
end $$;

-- 3) 비밀번호 바꾸기 (서버 전용). 평문 pw 열은 비운다.
create or replace function public.auth_set_password(p_id text, p_pw text) returns boolean
language plpgsql security definer set search_path = public, extensions as $$
begin
  if p_id is null or p_pw is null or p_pw = '' then return false; end if;
  update public.users set pw_hash = crypt(p_pw, gen_salt('bf', 8)), pw = '' where users.id = p_id;
  return found;
end $$;

-- 4) 계정 여러 건 만들기 (서버 전용). 이미 있는 아이디는 건너뛴다. 만들어진 아이디 목록을 돌려준다.
create or replace function public.auth_create_users(p_rows jsonb) returns jsonb
language sql security definer set search_path = public, extensions as $$
  with ins as (
    insert into public.users (id, pw, pw_hash, name, dept, role, status)
    select x.id, '', crypt(x.pw, gen_salt('bf', 8)), x.name, coalesce(x.dept, ''),
           case when x.role = 'admin' then 'admin' else 'user' end, 'active'
    from jsonb_to_recordset(p_rows) as x(id text, pw text, name text, dept text, role text)
    where coalesce(x.id, '') <> '' and coalesce(x.pw, '') <> '' and coalesce(x.name, '') <> ''
    on conflict (id) do nothing
    returning id
  ) select coalesce(jsonb_agg(id), '[]'::jsonb) from ins
$$;

-- 5) 이 함수들은 서버(service_role)만 실행할 수 있다 (브라우저의 anon/authenticated는 실행 불가)
revoke all on function public.auth_login(text, text) from public, anon, authenticated;
revoke all on function public.auth_set_password(text, text) from public, anon, authenticated;
revoke all on function public.auth_create_users(jsonb) from public, anon, authenticated;
grant execute on function public.auth_login(text, text) to service_role;
grant execute on function public.auth_set_password(text, text) to service_role;
grant execute on function public.auth_create_users(jsonb) to service_role;

-- (되돌리기) drop function public.auth_login(text,text); drop function public.auth_set_password(text,text);
--            drop function public.auth_create_users(jsonb); alter table public.users drop column pw_hash;
