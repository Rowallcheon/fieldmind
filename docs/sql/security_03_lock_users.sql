-- 보안 강화 1차 — C단계: 회원 표 잠그기 (B단계 후, 접속이 적은 시간에)
-- 이후 브라우저(anon)는 회원 표를 고치거나 지울 수 없고, 비밀번호 열(pw, pw_hash)도 읽을 수 없다. 서버 함수만 가능하다.
-- 주의: 배포 전에 열어 둔 옛 화면은 로그인이 안 되므로 새로고침 안내가 필요하다.
revoke insert, update, delete, truncate, references, trigger on public.users from anon, authenticated;
revoke select on public.users from anon, authenticated;
grant select (id, name, dept, role, status, created_at, last_login) on public.users to anon, authenticated;
-- (되돌리기) grant select, insert, update, delete on public.users to anon, authenticated;
