-- 보안 강화 2단계 — D단계: 브라우저(anon/authenticated)가 표를 직접 읽고 쓰지 못하게 잠그기
-- 전제: 화면의 모든 DB 요청이 /api/db(서버가 권한 확인 후 서비스 키로 대신 요청)를 거치는 코드가 운영에 배포되어 있어야 한다 (설계: docs/보안강화_설계.md).
-- 이후 서버 함수(서비스 키)만 표에 접근할 수 있다. 예전 화면을 열어 둔 사람은 새로고침해야 한다.
-- 되돌리기: docs/sql/security_04_rollback.sql

-- 1) "누구나 허용" 정책 삭제 (RLS 는 켜 둔 채로)
drop policy if exists "allow all app_settings"   on public.app_settings;
drop policy if exists "allow all chat_logs"      on public.chat_logs;
drop policy if exists "allow all documents"      on public.documents;
drop policy if exists "allow all group_members"  on public.group_members;
drop policy if exists "allow all group_products" on public.group_products;
drop policy if exists "allow all groups"         on public.groups;
drop policy if exists "allow all inquiries"      on public.inquiries;
drop policy if exists "allow all models"         on public.models;
drop policy if exists "allow all notices"        on public.notices;
drop policy if exists "allow all products"       on public.products;
drop policy if exists "allow all user_chat_logs" on public.user_chat_logs;
drop policy if exists "allow all users"          on public.users;
alter table public.app_settings   enable row level security;
alter table public.chat_logs      enable row level security;
alter table public.documents      enable row level security;
alter table public.group_members  enable row level security;
alter table public.group_products enable row level security;
alter table public.groups         enable row level security;
alter table public.inquiries      enable row level security;
alter table public.models         enable row level security;
alter table public.notices        enable row level security;
alter table public.products       enable row level security;
alter table public.user_chat_logs enable row level security;
alter table public.users          enable row level security;

-- 2) 표 권한 회수 (users 는 열 단위 읽기 권한까지 함께 사라진다)
revoke all on public.app_settings, public.chat_logs, public.documents, public.group_members, public.group_products, public.groups,
              public.inquiries, public.models, public.notices, public.products, public.user_chat_logs, public.users
  from anon, authenticated;

-- 3) 사용량 조회 함수는 서버(서비스 키)만
revoke execute on function public.get_db_usage(), public.get_storage_usage() from public, anon, authenticated;
grant  execute on function public.get_db_usage(), public.get_storage_usage() to service_role;
