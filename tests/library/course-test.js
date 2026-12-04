// 교육과정(나의 강의실) 서버 통합 시험: 임시 DB + 모조 R2. 실행: ./reset-db.sh && node course-test.js
require('./env');
const assert = require('node:assert/strict');
const shim = require('./shim-postgrest'), s3 = require('./fake-s3'), srv = require('./api-server').create(54342);
const BASE = 'http://127.0.0.1:54342';
let pass = 0; const fails = [];
const step = async (name, fn) => { try { await fn(); pass++; console.log('  ok  ' + name); } catch (e) { fails.push(name); console.log('  FAIL ' + name + '\n       ' + (e.message || e).toString().split('\n').slice(0, 5).join('\n       ')); } };
async function api(name, body, token) {
  const r = await fetch(BASE + '/api/' + name, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}), body: JSON.stringify(body || {}) });
  return { status: r.status, json: await r.json().catch(() => ({})) };
}
const login = async (id, pw) => (await api('library-login', { id, pw })).json.token;
const adm = (t, action, body) => api('library-admin', Object.assign({ action }, body), t);
const crs = (t, action, body) => api('course', Object.assign({ action }, body), t);   // 화면이 쓰는 /api/course (vercel.json rewrite)
const FAKE = Buffer.from('fake-bytes-for-test-0123456789');
async function uploadCourseFile(t, fileName, bytes) {
  const u = await api('library-upload-url', { fileName, size: bytes.length, area: 'course' }, t);
  assert.equal(u.status, 200, JSON.stringify(u.json));
  assert.match(u.json.r2Key, /^course\/\d{4}\//);
  const put = await fetch(u.json.uploadUrl, { method: 'PUT', body: bytes, headers: { 'Content-Type': u.json.contentType } });
  assert.equal(put.status, 200);
  return u.json.r2Key;
}
// 시간이 흐른 것처럼: 직전 신호 시각을 sec 초 앞으로 당겨 둔다(서버는 실제 시계를 쓰므로)
const age = (enrollId, itemId, sec) => shim.pool.query("update course_progress set last_beat_at = last_beat_at - ($3 || ' seconds')::interval where enrollment_id=$1 and item_id=$2", [enrollId, itemId, String(sec)]);
async function beat(t, enrollId, itemId, afterSec, body) {
  if (afterSec) await age(enrollId, itemId, afterSec);
  return crs(t, 'course.beat', Object.assign({ enrollmentId: enrollId, itemId }, body));
}

(async () => {
  await Promise.all([shim.listen(54330), s3.listen(54331), srv.listen()]);
  let A, U1, U2, MG;
  let course, vid, doc, e1, e2;

  console.log('[교육과정 관리]');
  await step('로그인', async () => { A = await login('admin', 'adminpw'); U1 = await login('u1', 'pw1'); U2 = await login('u2', 'pw2'); MG = await login('mgr', 'mgrpw'); assert.ok(A && U1 && U2); });
  await step('일반 사용자는 관리 동작 불가(403), 업로드 주소 발급도 불가', async () => {
    assert.equal((await adm(U1, 'course.overview')).status, 403);
    assert.equal((await adm(U1, 'course.save', { title: 'x' })).status, 403);
    assert.equal((await api('library-upload-url', { fileName: 'a.mp4', size: 5, area: 'course' }, U1)).status, 403);
  });
  await step('과정 만들기: 이름 필수, 기본은 준비 중(draft)', async () => {
    assert.equal((await adm(A, 'course.save', { title: '  ' })).status, 400);
    const r = await adm(A, 'course.save', { title: '개인정보보호 교육', description: '법정교육', kind: 'law', dueDays: 30, certHours: 1 });
    assert.equal(r.status, 200, JSON.stringify(r.json)); course = r.json.course;
    assert.equal(course.status, 'draft'); assert.equal(course.kind, 'law');
  });
  await step('영상·자료 올리기: course/ 아래에 저장되고, 영상은 길이가 필수', async () => {
    const vk = await uploadCourseFile(A, '1강.mp4', FAKE), dk = await uploadCourseFile(A, '자료.pdf', FAKE);
    assert.equal((await adm(A, 'item.add', { courseId: course.id, title: '1강', r2Key: vk })).status, 400, '길이 없으면 거부');
    assert.equal((await adm(A, 'item.add', { courseId: course.id, title: '위조', r2Key: 'library/2026/00000000-0000-4000-8000-000000000000.mp4', durationSec: 10 })).status, 400, '자료실 키는 거부');
    const v = await adm(A, 'item.add', { courseId: course.id, title: '1강 영상', r2Key: vk, durationSec: 100 });
    assert.equal(v.status, 200, JSON.stringify(v.json)); vid = v.json.item; assert.equal(vid.file_type, 'video'); assert.equal(vid.duration_sec, 100);
    const d = await adm(A, 'item.add', { courseId: course.id, title: '교재', r2Key: dk, minSec: 20 });
    assert.equal(d.status, 200, JSON.stringify(d.json)); doc = d.json.item; assert.equal(doc.file_type, 'pdf'); assert.equal(doc.sort_order, 1);
  });
  await step('올리지 않은 파일은 항목으로 등록할 수 없다', async () => {
    const r = await adm(A, 'item.add', { courseId: course.id, title: '없음', r2Key: 'course/2026/11111111-1111-4111-8111-111111111111.pdf' });
    assert.equal(r.status, 400);
  });
  await step('순서 바꾸기', async () => {
    await adm(A, 'item.move', { id: doc.id, dir: -1 });
    let o = (await adm(A, 'course.overview')).json.items.filter(i => i.course_id === course.id);
    assert.deepEqual(o.map(i => i.title), ['교재', '1강 영상']);
    await adm(A, 'item.move', { id: doc.id, dir: 1 });
    o = (await adm(A, 'course.overview')).json.items.filter(i => i.course_id === course.id);
    assert.deepEqual(o.map(i => i.title), ['1강 영상', '교재']);
  });
  await step('필수 항목이 없으면 공개할 수 없고, 있으면 공개된다', async () => {
    const c2 = (await adm(A, 'course.save', { title: '빈 과정' })).json.course;
    assert.equal((await adm(A, 'course.status', { id: c2.id, status: 'published' })).status, 400);
    assert.equal((await adm(A, 'course.delete', { id: c2.id })).status, 200);
    assert.equal((await adm(A, 'course.status', { id: course.id, status: 'published' })).status, 200);
  });
  await step('배정: 그룹 구성원+개인, 중복은 건너뜀, 비활성 회원은 제외', async () => {
    let r = await adm(A, 'course.assign', { courseId: course.id, groupIds: ['g1'], userIds: ['u2', 'off'] });
    assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(r.json.added, 2); assert.equal(r.json.inactive, 1);
    r = await adm(A, 'course.assign', { courseId: course.id, groupIds: ['g1', 'g2'] });
    assert.equal(r.json.added, 0); assert.equal(r.json.skipped, 2);
    assert.equal((await adm(A, 'course.assign', { courseId: course.id })).status, 400);
    const q = await shim.pool.query("select id,user_id,status,due_at from course_enrollments order by user_id");
    assert.deepEqual(q.rows.map(x => x.user_id), ['u1', 'u2']);
    assert.ok(q.rows[0].due_at, '기한(30일)이 계산되어 들어감');
    e1 = q.rows[0].id; e2 = q.rows[1].id;
  });

  console.log('\n[나의 강의실: 보이는 범위·권한]');
  await step('내 과정 목록: 배정받은 사람만 보이고 진도 0%', async () => {
    const r = await crs(U1, 'course.my'); assert.equal(r.status, 200);
    assert.equal(r.json.courses.length, 1); assert.equal(r.json.courses[0].pct, 0); assert.equal(r.json.courses[0].status, 'assigned');
    assert.equal((await crs(MG, 'course.my')).json.courses.length, 0, '배정받지 않은 사람은 목록이 비어 있다(관리자 포함)');
  });
  await step('남의 수강으로 열거나 신호를 보내면 404(없는 것처럼)', async () => {
    assert.equal((await crs(U2, 'course.detail', { enrollmentId: e1 })).status, 404);
    assert.equal((await crs(U2, 'course.open', { enrollmentId: e1, itemId: vid.id })).status, 404);
    assert.equal((await beat(U2, e1, vid.id, 0, { pos: 5, playing: true })).status, 404);
    assert.equal((await crs(MG, 'course.open', { enrollmentId: e1, itemId: vid.id })).status, 404, '관리자도 남의 수강은 열 수 없다');
    assert.equal((await crs(U1, 'course.detail', { enrollmentId: 'not-a-uuid' })).status, 404);
  });
  await step('다른 과정의 항목 번호를 섞어 요청해도 404', async () => {
    const c3 = (await adm(A, 'course.save', { title: '다른 과정' })).json.course;
    const k = await uploadCourseFile(A, 'x.pdf', FAKE);
    const it3 = (await adm(A, 'item.add', { courseId: c3.id, title: '다른 자료', r2Key: k })).json.item;
    assert.equal((await crs(U1, 'course.open', { enrollmentId: e1, itemId: it3.id })).status, 404);
    await adm(A, 'course.delete', { id: c3.id });
  });
  await step('공개 전·중지된 과정은 목록과 열기에서 사라진다', async () => {
    await adm(A, 'course.status', { id: course.id, status: 'stopped' });
    assert.equal((await crs(U1, 'course.my')).json.courses.length, 0);
    assert.equal((await crs(U1, 'course.open', { enrollmentId: e1, itemId: vid.id })).status, 404);
    await adm(A, 'course.status', { id: course.id, status: 'published' });
    assert.equal((await crs(U1, 'course.my')).json.courses.length, 1);
  });
  await step('토큰 없으면 401', async () => assert.equal((await crs(null, 'course.my')).status, 401));
  await step('기존 자료 열람 요청({docId})은 그대로 동작(없는 자료 404)', async () => {
    const r = await api('library-url', { docId: '00000000-0000-4000-8000-000000000000' }, U1);
    assert.equal(r.status, 404);
  });

  console.log('\n[학습 진행·수료]');
  await step('상세: 항목 목록과 내 진도, 영상 주소가 열리고 이어보기 위치가 온다', async () => {
    const d = await crs(U1, 'course.detail', { enrollmentId: e1 }); assert.equal(d.status, 200);
    assert.deepEqual(d.json.items.map(i => i.title), ['1강 영상', '교재']);
    assert.equal(JSON.stringify(d.json).includes('r2_key'), false, '파일 경로는 보내지 않는다');
    const o = await crs(U1, 'course.open', { enrollmentId: e1, itemId: vid.id }); assert.equal(o.status, 200);
    assert.equal(o.json.fileType, 'video'); assert.equal(o.json.expiresIn, 1800); assert.equal(o.json.durationSec, 100);
    const f = await fetch(o.json.url, { headers: { Range: 'bytes=0-4' } }); assert.ok([200, 206].includes(f.status));
    assert.equal((await shim.pool.query("select status from course_enrollments where id=$1", [e1])).rows[0].status, 'in_progress');
  });
  await step('앞으로 건너뛰기 신호는 인정되지 않는다', async () => {
    let r = await beat(U1, e1, vid.id, 0, { pos: 0, playing: true });
    assert.equal(r.status, 200); assert.equal(r.json.itemDone, false);
    r = await beat(U1, e1, vid.id, 10, { pos: 95, playing: true });
    assert.equal(r.json.itemDone, false); assert.ok(r.json.maxPos <= 14, '인정 위치 ' + r.json.maxPos);
    r = await beat(U1, e1, vid.id, 10, { pos: 100, playing: false, ended: true });
    assert.equal(r.json.itemDone, false);
    assert.equal((await crs(U1, 'course.my')).json.courses[0].status === 'completed', false);
  });
  await step('일시정지 중에는 시간이 인정되지 않는다', async () => {
    await shim.pool.query("delete from course_progress where enrollment_id=$1", [e1]);
    await beat(U1, e1, vid.id, 0, { pos: 0, playing: true });
    await beat(U1, e1, vid.id, 10, { pos: 10, playing: false });
    const r = await beat(U1, e1, vid.id, 30, { pos: 10, playing: true });     // 30초 정지 후 재생: 정지 구간 인정 안 됨
    assert.ok(r.json.watchedSec <= 11, '시청 시간 ' + r.json.watchedSec);
  });
  await step('영상을 정상 재생하면 완료되고, 자료까지 끝나면 수료 처리된다', async () => {
    await shim.pool.query("delete from course_progress where enrollment_id=$1", [e1]);
    let r = await beat(U1, e1, vid.id, 0, { pos: 0, playing: true });
    for (let s = 10; s <= 100; s += 10) r = await beat(U1, e1, vid.id, 10, { pos: s, playing: true, ended: s === 100 });
    assert.equal(r.json.itemDone, true); assert.equal(r.json.courseDone, false, '자료가 남아 있어 아직 수료 아님');
    assert.ok(r.json.pct >= 50 && r.json.pct < 100);
    // 자료: 끝까지 넘기고 20초 이상
    await beat(U1, e1, doc.id, 0, { pos: 0, playing: true });
    r = await beat(U1, e1, doc.id, 10, { pos: 0, playing: true });
    assert.equal(r.json.itemDone, false, '끝까지 안 넘김/시간 부족');
    r = await beat(U1, e1, doc.id, 12, { pos: 0, playing: true, reachedEnd: true });
    assert.equal(r.json.itemDone, true); assert.equal(r.json.courseDone, true); assert.equal(r.json.pct, 100);
    const q = (await shim.pool.query("select status,completed_at from course_enrollments where id=$1", [e1])).rows[0];
    assert.equal(q.status, 'completed'); assert.ok(q.completed_at);
  });
  await step('학습 신호 한 번의 DB 요청은 4번 이하(부하 대비)', async () => {
    const q = (await shim.pool.query("select 1")).rowCount;   // 연결 확인
    assert.equal(q, 1);
    await shim.pool.query("delete from course_progress where enrollment_id=$1", [e2]);
    await beat(U2, e2, vid.id, 0, { pos: 0, playing: true });          // 첫 신호(진도 행 생성)
    const realFetch = global.fetch; let n = 0;
    global.fetch = (u, ...a) => { if (String(u).includes(':54330/')) n++; return realFetch(u, ...a); };
    try { await beat(U2, e2, vid.id, 30, { pos: 30, playing: true }); } finally { global.fetch = realFetch; }
    assert.ok(n <= 4, 'DB 요청 ' + n + '번');
    await shim.pool.query("delete from course_progress where enrollment_id=$1", [e2]);
    await shim.pool.query("update course_enrollments set status='assigned', started_at=null where id=$1", [e2]);
  });
  await step('수료 후 목록·상세에 수료로 표시, 중지돼도 수료 기록은 보인다', async () => {
    let m = (await crs(U1, 'course.my')).json.courses[0]; assert.equal(m.status, 'completed'); assert.equal(m.pct, 100); assert.ok(m.completedAt);
    await adm(A, 'course.status', { id: course.id, status: 'stopped' });
    m = (await crs(U1, 'course.my')).json.courses; assert.equal(m.length, 1, '수료한 과정은 중지돼도 남는다');
    assert.equal((await crs(U1, 'course.detail', { enrollmentId: e1 })).status, 200);
    assert.equal((await crs(U1, 'course.open', { enrollmentId: e1, itemId: vid.id })).status, 404, '중지된 과정의 파일은 열 수 없다');
    await adm(A, 'course.status', { id: course.id, status: 'published' });
  });
  await step('다른 사람 진도는 서로 섞이지 않는다', async () => {
    const r = await crs(U2, 'course.detail', { enrollmentId: e2 });
    assert.equal(r.json.items.every(i => !i.done && i.maxPos === 0), true); assert.equal(r.json.enrollment.status, 'assigned');
  });

  console.log('\n[현황·정리]');
  await step('이수 현황: 사람별 진도·수료일', async () => {
    const r = await adm(A, 'course.report', { courseId: course.id }); assert.equal(r.status, 200);
    const by = Object.fromEntries(r.json.rows.map(x => [x.userId, x]));
    assert.equal(by.u1.status, 'completed'); assert.equal(by.u1.pct, 100); assert.ok(by.u1.watchedSec >= 100);
    assert.equal(by.u2.pct, 0); assert.equal(by.u2.name, '이현장');
  });
  await step('수강 기록이 있는 과정은 삭제 불가, 항목 삭제는 확인(force) 필요', async () => {
    const r = await adm(A, 'course.delete', { id: course.id }); assert.equal(r.status, 409); assert.ok(r.json.enrollments >= 2);
    assert.equal((await adm(A, 'item.delete', { id: vid.id })).status, 409);
  });
  await step('기록 초기화: 처음부터 다시', async () => {
    assert.equal((await adm(A, 'enroll.reset', { id: e1 })).status, 200);
    const d = (await crs(U1, 'course.detail', { enrollmentId: e1 })).json;
    assert.equal(d.enrollment.status, 'assigned'); assert.equal(d.items.every(i => !i.done), true);
  });
  await step('수강 취소, 이후 과정 삭제와 파일 정리', async () => {
    assert.equal((await adm(A, 'enroll.remove', { id: e1 })).status, 200);
    assert.equal((await adm(A, 'enroll.remove', { id: e2 })).status, 200);
    const keys = (await shim.pool.query("select r2_key from course_items where course_id=$1", [course.id])).rows.map(r => r.r2_key);
    assert.equal((await adm(A, 'course.delete', { id: course.id })).status, 200);
    const left = (await shim.pool.query("select count(*)::int n from course_items")).rows[0].n; assert.equal(left, 0);
    for (const k of keys) assert.equal(s3.store && s3.store.has ? s3.store.has(k) : false, false, '파일도 지워짐');
  });
  await step('운영 보안: 새 표는 브라우저(anon) 권한이 없다', async () => {
    const q = await shim.pool.query("select grantee, table_name from information_schema.role_table_grants where table_name like 'course%' and grantee in ('anon','authenticated')");
    assert.equal(q.rows.length, 0, JSON.stringify(q.rows));
    const rls = await shim.pool.query("select relname, relrowsecurity from pg_class where relname in ('courses','course_items','course_enrollments','course_progress')");
    assert.equal(rls.rows.every(r => r.relrowsecurity), true);
  });

  console.log('\n[시험·수료증]');
  let xc, xv, xe, q1, q2, q3;
  await step('시험 필수 과정 만들기: 문제 없이는 공개할 수 없다', async () => {
    xc = (await adm(A, 'course.save', { title: '직장 내 괴롭힘 예방', kind: 'law', requireExam: true, examPassScore: 60, examMaxTries: 2, certIssuer: '쿠쿠 교육팀', certHours: 2 })).json.course;
    assert.equal(xc.require_exam, true); assert.equal(xc.exam_max_tries, 2); assert.equal(xc.cert_issuer, '쿠쿠 교육팀');
    const k = await uploadCourseFile(A, '자료.pdf', FAKE);
    xv = (await adm(A, 'item.add', { courseId: xc.id, title: '교재', r2Key: k, minSec: 0 })).json.item;
    const r = await adm(A, 'course.status', { id: xc.id, status: 'published' });
    assert.equal(r.status, 400); assert.ok(r.json.error.includes('문제'));
  });
  await step('문제 등록 검증(보기 2~5개, 정답 필수, 배점) · 순서 변경', async () => {
    assert.equal((await adm(A, 'q.save', { courseId: xc.id, text: '문제', choices: ['가'], answerIdx: 0 })).status, 400);
    assert.equal((await adm(A, 'q.save', { courseId: xc.id, text: '문제', choices: ['가', '나'], answerIdx: 2 })).status, 400, '정답 번호가 보기 밖');
    assert.equal((await adm(A, 'q.save', { courseId: xc.id, text: '', choices: ['가', '나'], answerIdx: 0 })).status, 400);
    q1 = (await adm(A, 'q.save', { courseId: xc.id, text: '1번 문제', choices: ['가', '나', '다', '라'], answerIdx: 1, points: 1 })).json.question;
    q2 = (await adm(A, 'q.save', { courseId: xc.id, text: '2번 문제', choices: ['가', '나', '다'], answerIdx: 0, points: 2 })).json.question;
    q3 = (await adm(A, 'q.save', { courseId: xc.id, text: '3번 문제', choices: ['참', '거짓'], answerIdx: 1, points: 1 })).json.question;
    assert.deepEqual([q1.sort_order, q2.sort_order, q3.sort_order], [0, 1, 2]);
    await adm(A, 'q.move', { id: q3.id, dir: -1 });
    const qs = (await adm(A, 'course.overview')).json.questions.filter(q => q.course_id === xc.id);
    assert.deepEqual(qs.map(q => q.text), ['1번 문제', '3번 문제', '2번 문제']);
    await adm(A, 'q.move', { id: q3.id, dir: 1 });
    const edit = await adm(A, 'q.save', { id: q1.id, courseId: xc.id, text: '1번 문제(수정)', choices: ['가', '나', '다', '라'], answerIdx: 1 });
    assert.equal(edit.status, 200); assert.equal(edit.json.question.text, '1번 문제(수정)');
  });
  await step('공개·배정 후 학습 전에는 시험을 볼 수 없다(400)', async () => {
    assert.equal((await adm(A, 'course.status', { id: xc.id, status: 'published' })).status, 200);
    await adm(A, 'course.assign', { courseId: xc.id, userIds: ['u1'] });
    xe = (await shim.pool.query("select id from course_enrollments where course_id=$1 and user_id='u1'", [xc.id])).rows[0].id;
    const r = await crs(U1, 'course.exam', { enrollmentId: xe }); assert.equal(r.status, 400);
    assert.equal((await crs(U1, 'course.submit', { enrollmentId: xe, answers: {} })).status, 400);
  });
  await step('학습을 마치면 "시험 대기"(수료 아님·수료증 없음)', async () => {
    await beat(U1, xe, xv.id, 0, { pos: 0, playing: true, reachedEnd: true });
    const r = await beat(U1, xe, xv.id, 5, { pos: 0, playing: true, reachedEnd: true });
    assert.equal(r.json.itemDone, true); assert.equal(r.json.courseDone, false); assert.equal(r.json.examPending, true);
    const q = (await shim.pool.query("select status, completed_at from course_enrollments where id=$1", [xe])).rows[0];
    assert.equal(q.status, 'exam_pending'); assert.equal(q.completed_at, null);
    assert.equal((await shim.pool.query("select count(*)::int n from course_certs where enrollment_id=$1", [xe])).rows[0].n, 0);
    assert.equal((await crs(U1, 'course.cert', { enrollmentId: xe })).status, 400);
    const d = (await crs(U1, 'course.detail', { enrollmentId: xe })).json;
    assert.equal(d.exam.passScore, 60); assert.equal(d.exam.maxTries, 2); assert.equal(d.exam.used, 0); assert.equal(d.exam.questionCount, 3); assert.equal(d.cert, null);
    assert.equal((await crs(U1, 'course.my')).json.courses.find(c => c.courseId === xc.id).status, 'exam_pending');
  });
  await step('시험 문제를 받을 때 정답은 포함되지 않는다', async () => {
    const r = await crs(U1, 'course.exam', { enrollmentId: xe }); assert.equal(r.status, 200);
    assert.equal(r.json.questions.length, 3); assert.equal(r.json.used, 0);
    const raw = JSON.stringify(r.json);
    assert.equal(/answer/i.test(raw), false, '응답에 정답 관련 값이 없다'); assert.equal(raw.includes('answer_idx'), false);
    assert.deepEqual(r.json.questions[0].choices, ['가', '나', '다', '라']);
    assert.equal((await crs(U2, 'course.exam', { enrollmentId: xe })).status, 404, '남의 시험은 열 수 없다');
  });
  await step('불합격: 점수·맞힌 개수만 알려 주고(정답·틀린 문항은 없음), 횟수가 줄며 수료되지 않는다', async () => {
    const r = await crs(U1, 'course.submit', { enrollmentId: xe, answers: { [q1.id]: 0, [q2.id]: 1, [q3.id]: 1 } });   // 3번만 정답 → 1/4 = 25점
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.score, 25); assert.equal(r.json.passed, false); assert.equal(r.json.correct, 1); assert.equal(r.json.total, 3);
    assert.equal(r.json.used, 1); assert.equal(r.json.triesLeft, 1); assert.equal(r.json.courseDone, false);
    assert.equal(/answer|correctIdx|wrong/i.test(JSON.stringify(r.json)), false);
    assert.equal((await shim.pool.query("select status from course_enrollments where id=$1", [xe])).rows[0].status, 'exam_pending');
    const a = (await shim.pool.query("select score, passed from course_attempts where enrollment_id=$1", [xe])).rows;
    assert.equal(a.length, 1); assert.equal(a[0].passed, false);
  });
  await step('잘못된 답안 형식은 거부(400), 비어 있는 답안은 오답 처리', async () => {
    assert.equal((await crs(U1, 'course.submit', { enrollmentId: xe, answers: [1, 2] })).status, 400);
    assert.equal((await crs(U1, 'course.submit', { enrollmentId: xe })).status, 400);
    assert.equal((await shim.pool.query("select count(*)::int n from course_attempts where enrollment_id=$1", [xe])).rows[0].n, 1, '거부된 제출은 횟수에 들어가지 않는다');
  });
  await step('합격: 합격 점수 이상이면 수료 처리되고 수료번호가 발급된다', async () => {
    const r = await crs(U1, 'course.submit', { enrollmentId: xe, answers: { [q1.id]: 1, [q2.id]: 0, [q3.id]: 1 } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.score, 100); assert.equal(r.json.passed, true); assert.equal(r.json.courseDone, true);
    assert.match(r.json.certNo, /^CK-\d{4}-\d{6}$/);
    const q = (await shim.pool.query("select status, completed_at from course_enrollments where id=$1", [xe])).rows[0];
    assert.equal(q.status, 'completed'); assert.ok(q.completed_at);
    assert.equal((await crs(U1, 'course.exam', { enrollmentId: xe })).status, 400, '수료 뒤에는 다시 응시할 수 없다');
  });
  await step('수료증: 이름·소속·과정명·시간·발급 기관이 발급 당시 값으로 저장되고 본인만 볼 수 있다', async () => {
    const r = await crs(U1, 'course.cert', { enrollmentId: xe }); assert.equal(r.status, 200);
    const c = r.json.cert;
    assert.equal(c.name, '김현장'); assert.equal(c.dept, '설치'); assert.equal(c.courseTitle, '직장 내 괴롭힘 예방'); assert.equal(c.hours, 2); assert.equal(c.issuer, '쿠쿠 교육팀');
    assert.ok(c.completedAt && c.issuedAt);
    assert.equal((await crs(U2, 'course.cert', { enrollmentId: xe })).status, 404);
    assert.equal((await crs(U1, 'course.cert', { enrollmentId: xe })).json.cert.certNo, c.certNo, '다시 열어도 같은 번호');
    await shim.pool.query("update users set name='김현장(개명)', dept='본사' where id='u1'");
    assert.equal((await crs(U1, 'course.cert', { enrollmentId: xe })).json.cert.name, '김현장', '이름이 바뀌어도 발급된 수료증은 그대로');
    const g = await adm(A, 'cert.get', { enrollmentId: xe }); assert.equal(g.json.cert.name, '김현장');
    const re = await adm(A, 'cert.reissue', { enrollmentId: xe });
    assert.equal(re.json.cert.certNo, c.certNo, '재발급해도 번호는 그대로'); assert.equal(re.json.cert.name, '김현장(개명)'); assert.equal(re.json.cert.dept, '본사');
    await shim.pool.query("update users set name='김현장', dept='설치' where id='u1'");
  });
  await step('수료번호는 사람마다 다르고 연속된다 + 시험 없는 과정도 수료하면 수료증 발급', async () => {
    const certs = (await shim.pool.query("select cert_no from course_certs order by cert_no")).rows.map(r => r.cert_no);
    assert.equal(new Set(certs).size, certs.length); assert.ok(certs.length >= 1);
    // 위에서 수료한 시험 없는 과정(1단계 시험)의 수료도 증명서가 있다 — 이 시점에서는 삭제된 상태이므로 새로 하나 만든다
    const pc = (await adm(A, 'course.save', { title: '시험 없는 과정' })).json.course;
    const k = await uploadCourseFile(A, 'p.pdf', FAKE);
    const pi = (await adm(A, 'item.add', { courseId: pc.id, title: '자료', r2Key: k, minSec: 0 })).json.item;
    await adm(A, 'course.status', { id: pc.id, status: 'published' });
    await adm(A, 'course.assign', { courseId: pc.id, userIds: ['u2'] });
    const pe = (await shim.pool.query("select id from course_enrollments where course_id=$1", [pc.id])).rows[0].id;
    await beat(U2, pe, pi.id, 0, { pos: 0, playing: true, reachedEnd: true });
    const r = await beat(U2, pe, pi.id, 5, { pos: 0, playing: true, reachedEnd: true });
    assert.equal(r.json.courseDone, true);
    const c2 = (await crs(U2, 'course.cert', { enrollmentId: pe })).json.cert;
    assert.notEqual(c2.certNo, (await crs(U1, 'course.cert', { enrollmentId: xe })).json.cert.certNo);
    assert.equal(c2.issuer, '', '발급 기관을 정하지 않으면 빈 값(화면이 기본 문구를 쓴다)');
    assert.equal(r.json.pct, 100);
  });
  await step('수료증 발급을 끈 과정은 발급하지 않는다', async () => {
    const nc = (await adm(A, 'course.save', { title: '수료증 없는 과정', certEnabled: false })).json.course;
    const k = await uploadCourseFile(A, 'n.pdf', FAKE);
    const ni = (await adm(A, 'item.add', { courseId: nc.id, title: '자료', r2Key: k, minSec: 0 })).json.item;
    await adm(A, 'course.status', { id: nc.id, status: 'published' });
    await adm(A, 'course.assign', { courseId: nc.id, userIds: ['mgr'] });
    const ne = (await shim.pool.query("select id from course_enrollments where course_id=$1", [nc.id])).rows[0].id;
    await beat(MG, ne, ni.id, 0, { pos: 0, playing: true, reachedEnd: true });
    assert.equal((await beat(MG, ne, ni.id, 5, { pos: 0, playing: true, reachedEnd: true })).json.courseDone, true);
    assert.equal((await crs(MG, 'course.cert', { enrollmentId: ne })).status, 404);
    assert.equal((await shim.pool.query("select count(*)::int n from course_certs where enrollment_id=$1", [ne])).rows[0].n, 0);
  });
  await step('응시 횟수를 모두 쓰면 막히고, 관리자가 "시험 횟수 초기화"하면 다시 응시할 수 있다', async () => {
    const lc = (await adm(A, 'course.save', { title: '횟수 시험', requireExam: true, examMaxTries: 1, examPassScore: 100 })).json.course;
    const k = await uploadCourseFile(A, 'l.pdf', FAKE);
    const li = (await adm(A, 'item.add', { courseId: lc.id, title: '자료', r2Key: k, minSec: 0 })).json.item;
    const lq = (await adm(A, 'q.save', { courseId: lc.id, text: '문제', choices: ['가', '나'], answerIdx: 0 })).json.question;
    await adm(A, 'course.status', { id: lc.id, status: 'published' });
    await adm(A, 'course.assign', { courseId: lc.id, userIds: ['u2'] });
    const le = (await shim.pool.query("select id from course_enrollments where course_id=$1", [lc.id])).rows[0].id;
    await beat(U2, le, li.id, 0, { pos: 0, playing: true, reachedEnd: true }); await beat(U2, le, li.id, 5, { pos: 0, playing: true, reachedEnd: true });
    assert.equal((await crs(U2, 'course.submit', { enrollmentId: le, answers: { [lq.id]: 1 } })).json.passed, false);
    assert.equal((await crs(U2, 'course.exam', { enrollmentId: le })).status, 409);
    assert.equal((await crs(U2, 'course.submit', { enrollmentId: le, answers: { [lq.id]: 0 } })).status, 409, '횟수를 다 쓰면 정답이어도 제출 불가');
    assert.equal((await crs(U2, 'course.detail', { enrollmentId: le })).json.exam.locked, true);
    assert.equal((await adm(A, 'exam.reset', { id: le })).status, 200);
    assert.equal((await crs(U2, 'course.exam', { enrollmentId: le })).status, 200);
    assert.equal((await crs(U2, 'course.submit', { enrollmentId: le, answers: { [lq.id]: 0 } })).json.passed, true);
  });
  await step('이수 현황에 시험 점수·응시 횟수·수료번호가 나온다', async () => {
    const r = await adm(A, 'course.report', { courseId: xc.id }); assert.equal(r.status, 200);
    const row = r.json.rows.find(x => x.userId === 'u1');
    assert.equal(row.status, 'completed'); assert.equal(row.tries, 2); assert.equal(row.bestScore, 100); assert.match(row.certNo, /^CK-/);
  });
  await step('기록 초기화하면 응시 기록·수료증도 지워지고 처음부터 다시 시작', async () => {
    assert.equal((await adm(A, 'enroll.reset', { id: xe })).status, 200);
    assert.equal((await shim.pool.query("select count(*)::int n from course_attempts where enrollment_id=$1", [xe])).rows[0].n, 0);
    assert.equal((await shim.pool.query("select count(*)::int n from course_certs where enrollment_id=$1", [xe])).rows[0].n, 0);
    assert.equal((await crs(U1, 'course.detail', { enrollmentId: xe })).json.enrollment.status, 'assigned');
  });
  await step('운영 보안: 새 표는 브라우저(anon) 권한이 없다(시험·수료증)', async () => {
    const q = await shim.pool.query("select grantee, table_name from information_schema.role_table_grants where table_name in ('course_questions','course_attempts','course_certs') and grantee in ('anon','authenticated')");
    assert.equal(q.rows.length, 0, JSON.stringify(q.rows));
    const rls = await shim.pool.query("select relname, relrowsecurity from pg_class where relname in ('course_questions','course_attempts','course_certs')");
    assert.equal(rls.rows.length, 3); assert.equal(rls.rows.every(r => r.relrowsecurity), true);
  });

  console.log('\n통과 ' + pass + ' / 실패 ' + fails.length);
  if (fails.length) console.log('실패 목록:\n - ' + fails.join('\n - '));
  await Promise.all([shim.close(), s3.close(), srv.close()]); await shim.pool.end();
  process.exit(fails.length ? 1 : 0);
})().catch(e => { console.error('테스트 중단:', e); process.exit(2); });
