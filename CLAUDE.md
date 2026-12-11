# ProGuide (fieldmind)

## 원본 자료실 기능

"원본 자료실"(챗봇과 별개인 PDF/이미지 열람 메뉴) 관련 작업은 **항상 `docs/원본자료실_설계서.md`를 기준**으로 합니다.

- 작업 전에 설계서를 먼저 읽는다.
- 설계서와 다르게 구현해야 할 이유가 생기면, 구현하기 전에 먼저 질문하고 설계서를 갱신한다.
- 기존 챗봇(RAG) 구조는 건드리지 않는다.
- 문서 사진(챗봇 답변에 사진 표시)은 `docs/문서사진_설계.md` 기준. 변경 후 `node --test tests/doc-images/api.test.js` 와 `node tests/doc-images/e2e.js` 실행. 사진은 비공개 저장소 + 서버가 주는 임시 주소로만 보여준다.
- 그룹의 "바로 채팅"(제품군·모델 선택 없이 전체 문서 검색 챗봇)은 `docs/바로채팅_설계.md` 기준. 변경 후 `node tests/direct-chat/e2e.js` 실행.
- 문서 관리의 모델 이동·복사, 문서 이동은 `docs/문서관리_이동.md` 기준. 변경 후 `node tests/doc-move/e2e.js` 와 `node tests/doc-enabled/e2e.js` 실행. ("폴더"라는 말은 원본 자료실이 아니라 문서 관리의 제품군/모델을 뜻할 수 있으니, 불분명하면 먼저 물어본다.)
- 회원 일괄 등록(CSV/엑셀)·그룹 배정·1000건 넘는 표 읽기(`dbQAll`)는 변경 후 `node tests/user-bulk/e2e.js` 실행. (서버는 한 번에 1000줄까지만 돌려주므로, 회원·그룹 회원·대화 로그처럼 늘어나는 표는 `dbQ`가 아니라 `dbQAll`로 읽는다.)
- 교육과정("나의 강의실", 관리자 "교육과정 관리")은 `docs/교육과정_설계서.md` 기준. 서버 함수는 12개 한도 때문에 새 파일을 만들지 않고 기존 함수에 연결한다(`api/_lib/course-*.js`). 변경 후 `node --test tests/course-core.test.js` 와 `tests/library` 의 `course-test.js`, `e2e-course.js`, `e2e-exam.js`(각각 `./reset-db.sh` 후 실행)를 실행한다. 새 표는 서버 전용(RLS 켜고 anon 권한 회수).

## 구조 메모

- 프론트엔드는 `index.html` 하나. 자료실 서버 코드는 `api/`(Vercel 서버 함수, 외부 패키지 없음, `api/_lib/` 공통).
- 자료실 테이블은 브라우저(anon)에서 접근할 수 없고 서버 함수가 서비스 키로만 접근한다. 비밀 값은 Vercel 환경변수에만 둔다(코드·문서·채팅에 붙여넣지 않는다).
- 자료실 변경 후에는 `node --test tests/library-core.test.js tests/gdrive-core.test.js` 와 `tests/library/README.md` 의 통합 테스트(`api-test.js`, `e2e-user.js`, `e2e-admin.js`)를 실행한다. 구글 드라이브 가져오기(`api/library-drive.js`, 설정은 `docs/원본자료실_설정방법.md` 7번)와 폴더 통째로 올리기는 `e2e-admin.js` 가 다룬다.
- 운영 DB(Supabase)를 바꾸는 작업(스키마 변경 등)은 하기 전에 사용자에게 먼저 확인한다.
- 로그인·비밀번호·회원 관리는 서버 함수(`api/auth-*.js`, `api/user-admin.js`)가 처리하고 비밀번호는 DB에서 암호화한다(설계: `docs/보안강화_설계.md`). 변경 후 `node --test tests/` 와 `node tests/doc-enabled/e2e.js`, `tests/user-bulk/e2e.js`, `tests/light-load/e2e.js` 를 실행한다. 화면은 회원 표의 비밀번호 열을 읽거나 쓰지 않는다(`USER_COLS`). 첫 비밀번호(이름) 강제 변경(5단계)은 `docs/보안강화_설계.md` 5단계 기준이고, 변경 후 `tests/library` 의 `e2e-pwchange.js`(`./reset-db.sh` 후)도 실행한다.
- 접속이 몰려도 버티도록 앱은 로그인한 사람의 자료만 불러오고 문서 본문은 필요할 때만 받는다(`loadUserData`, `ensureDocContent`). 변경 후 `node tests/light-load/e2e.js` 실행.
- 화면의 모든 DB 읽기·쓰기는 `/api/db`(규칙 `api/_lib/dbproxy.js`)를, Gemini 호출은 `/api/ai`를 거친다. 브라우저(anon)는 표에 직접 접근할 수 없다(설계: `docs/보안강화_설계.md` 2·3단계). 새 표를 화면에서 쓰려면 `TABLES`에 권한을 먼저 정한다. 변경 후 `node --test tests/dbproxy.test.js` 와 `node tests/secure-db/e2e.js` 실행.
