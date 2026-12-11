-- 첫 비밀번호(이름) 강제 변경 (설계: docs/보안강화_설계.md 5단계)
-- 적용 순서: 이 SQL을 먼저 운영 DB에 적용 → 그다음 코드 배포. (SQL은 추가만 하므로 예전 코드와도 함께 동작한다)
-- 기존 회원은 모두 false 로 시작하므로 영향이 없다.

-- 1) 표시 열: true 이면 비밀번호를 바꾸기 전까지 비밀번호 변경 외에는 쓸 수 없다
alter table public.users add column if not exists must_change_pw boolean not null default false;

-- 2) 계정 여러 건 만들기: 행마다 must_change(true/false)를 받아 같은 쓰기 안에서 표시한다
create or replace function public.auth_create_users(p_rows jsonb) returns jsonb
language sql security definer set search_path = public, extensions as $$
  with ins as (
    insert into public.users (id, pw, pw_hash, name, dept, role, status, must_change_pw)
    select x.id, '', crypt(x.pw, gen_salt('bf', 8)), x.name, coalesce(x.dept, ''),
           case when x.role = 'admin' then 'admin' else 'user' end, 'active', coalesce(x.must_change, false)
    from jsonb_to_recordset(p_rows) as x(id text, pw text, name text, dept text, role text, must_change boolean)
    where coalesce(x.id, '') <> '' and coalesce(x.pw, '') <> '' and coalesce(x.name, '') <> ''
    on conflict (id) do nothing
    returning id
  ) select coalesce(jsonb_agg(id), '[]'::jsonb) from ins
$$;

revoke all on function public.auth_create_users(jsonb) from public, anon, authenticated;
grant execute on function public.auth_create_users(jsonb) to service_role;

-- (되돌리기) security_01_auth.sql 의 auth_create_users 정의를 다시 실행한 뒤,
--            alter table public.users drop column must_change_pw;
