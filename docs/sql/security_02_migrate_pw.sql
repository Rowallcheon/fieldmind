-- 보안 강화 1차 — B단계: 새 코드를 운영에 배포한 "뒤에" 실행 (전체 비밀번호 암호화 + 평문 삭제)
-- 되돌리기: Supabase Pro 일일 백업에서 복구 (별도의 평문 백업은 만들지 않는다)
update public.users set pw_hash = crypt(pw, gen_salt('bf', 8))
 where coalesce(pw_hash, '') = '' and coalesce(pw, '') <> '';
update public.users set pw = '' where coalesce(pw_hash, '') <> '' and pw <> '';
-- 확인: select count(*) filter (where coalesce(pw_hash,'')<>'') hashed, count(*) filter (where pw<>'') plain from public.users;  → plain = 0
