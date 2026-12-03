-- 자료실 영상 지원 — 자료 종류(file_type)에 'video'를 허용한다.
-- 기존 자료(pdf, image)는 그대로이며, 허용 값만 하나 늘어난다. 새 코드 배포 "전에" 실행한다.
-- 되돌리기: 영상 자료가 없을 때만 → alter table public.library_docs drop constraint library_docs_file_type_check;
--          alter table public.library_docs add constraint library_docs_file_type_check check (file_type in ('pdf','image'));
alter table public.library_docs drop constraint if exists library_docs_file_type_check;
alter table public.library_docs add constraint library_docs_file_type_check check (file_type in ('pdf','image','video'));
