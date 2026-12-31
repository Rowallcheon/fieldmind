require('./env');
const assert = require('node:assert/strict');
const shim = require('./shim-postgrest'), s3 = require('./fake-s3'), drive = require('./fake-drive'), srv = require('./api-server').create(54332);
const BASE = 'http://127.0.0.1:54332';
let pass = 0; const fails = [];
const step = async (name, fn) => { try { await fn(); pass++; console.log('  ok  ' + name); } catch (e) { fails.push(name); console.log('  FAIL ' + name + '\n       ' + (e.message || e).toString().split('\n').slice(0, 4).join('\n       ')); } };
async function api(name, body, token) {
  const r = await fetch(BASE + '/api/' + name, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}), body: JSON.stringify(body || {}) });
  return { status: r.status, json: await r.json().catch(() => ({})) };
}
const login = async (id, pw) => (await api('library-login', { id, pw })).json.token;
const PDF = Buffer.from('%PDF-1.4\n% fake pdf for test\n');
async function upload(token, fileName, bytes, extra) {
  const u = await api('library-upload-url', { fileName, size: bytes.length }, token);
  assert.equal(u.status, 200, JSON.stringify(u.json));
  const put = await fetch(u.json.uploadUrl, { method: 'PUT', body: bytes, headers: { 'Content-Type': u.json.contentType } });
  assert.equal(put.status, 200);
  return api('library-admin', Object.assign({ action: 'doc.register', r2Key: u.json.r2Key, title: fileName }, extra), token);
}

(async () => {
  await Promise.all([shim.listen(54330), s3.listen(54331), drive.listen(54333), srv.listen()]);
  let A, M, U1, U2;

  console.log('[로그인/토큰]');
  await step('잘못된 비밀번호 → 401, 없는 아이디도 같은 메시지', async () => {
    const a = await api('library-login', { id: 'u1', pw: 'nope' }), b = await api('library-login', { id: 'ghost', pw: 'x' });
    assert.equal(a.status, 401); assert.equal(b.status, 401); assert.equal(a.json.error, b.json.error);
  });
  await step('비활성 계정 → 403', async () => assert.equal((await api('library-login', { id: 'off', pw: 'pwoff' })).status, 403));
  await step('정상 로그인 4종', async () => { A = await login('admin', 'adminpw'); M = await login('mgr', 'mgrpw'); U1 = await login('u1', 'pw1'); U2 = await login('u2', 'pw2'); assert.ok(A && M && U1 && U2); });
  await step('토큰 없음/변조/만료 → 401', async () => {
    assert.equal((await api('library-tree', {})).status, 401);
    assert.equal((await api('library-tree', {}, U1.slice(0, -3) + 'abc')).status, 401);
    const { signToken } = require('../../api/_lib/http');
    assert.equal((await api('library-tree', {}, signToken({ uid: 'u1' }, -10))).status, 401);
  });
  await step('GET 요청은 405', async () => assert.equal((await fetch(BASE + '/api/library-tree')).status, 405));
  await step('일반 사용자는 관리 함수 호출 불가(403), 관리자는 가능', async () => {
    assert.equal((await api('library-admin', { action: 'overview' }, U1)).status, 403);
    assert.equal((await api('library-upload-url', { fileName: 'a.pdf', size: 5 }, U1)).status, 403);
    assert.equal((await api('library-admin', { action: 'overview' }, A)).status, 200);
    assert.equal((await api('library-admin', { action: 'overview' }, M)).status, 200);
  });
  await step('토큰 발급 후 계정이 비활성화되면 즉시 거부', async () => {
    const t = await login('u2', 'pw2');
    await shim.pool.query("update users set status='inactive' where id='u2'");
    assert.equal((await api('library-tree', {}, t)).status, 401);
    await shim.pool.query("update users set status='active' where id='u2'");
  });
  await step('관리자 권한이 회수되면 이전 토큰으로 관리 불가', async () => {
    const t = await login('mgr', 'mgrpw');
    const { clearAuthCache } = require('../../api/_lib/http');
    await shim.pool.query("update users set role='user' where id='mgr'");
    clearAuthCache();                                  // 관리자 화면에서 권한을 바꾸면(user-admin) 같은 서버의 로그인 확인 기억은 바로 비워진다
    assert.equal((await api('library-admin', { action: 'overview' }, t)).status, 403);
    await shim.pool.query("update users set role='admin' where id='mgr'");
    clearAuthCache();
  });

  console.log('[분류 관리]');
  let c1, c2, c3, c1b;
  await step('대/중/소그룹 생성, 4단계는 거부', async () => {
    c1 = (await api('library-admin', { action: 'category.create', name: '교육과정' }, A)).json.category;
    c2 = (await api('library-admin', { action: 'category.create', name: '신입 입문', parentId: c1.id }, A)).json.category;
    c3 = (await api('library-admin', { action: 'category.create', name: '1주차', parentId: c2.id }, A)).json.category;
    assert.deepEqual([c1.level, c2.level, c3.level], [1, 2, 3]);
    const r = await api('library-admin', { action: 'category.create', name: '4단계', parentId: c3.id }, A);
    assert.equal(r.status, 400);
    c1b = (await api('library-admin', { action: 'category.create', name: '제품 자료' }, A)).json.category;
    assert.equal(c1b.sort_order, 1);
  });
  await step('같은 이름 중복은 409, 빈 이름은 400', async () => {
    assert.equal((await api('library-admin', { action: 'category.create', name: '교육과정' }, A)).status, 409);
    assert.equal((await api('library-admin', { action: 'category.create', name: '   ' }, A)).status, 400);
  });
  await step('이름 수정 / 순서 변경', async () => {
    assert.equal((await api('library-admin', { action: 'category.update', id: c1b.id, name: '제품 자료실' }, A)).status, 200);
    assert.equal((await api('library-admin', { action: 'category.reorder', parentId: null, ids: [c1b.id, c1.id] }, A)).status, 200);
    const o = (await api('library-admin', { action: 'overview' }, A)).json;
    const top = o.categories.filter(c => !c.parent_id).sort((a, b) => a.sort_order - b.sort_order).map(c => c.name);
    assert.deepEqual(top, ['제품 자료실', '교육과정']);
    assert.equal((await api('library-admin', { action: 'category.reorder', parentId: null, ids: [c1b.id] }, A)).status, 400);
  });

  console.log('[업로드/등록]');
  let d1;
  await step('허용되지 않는 확장자/큰 파일 거부', async () => {
    assert.equal((await api('library-upload-url', { fileName: 'virus.exe', size: 10 }, A)).status, 400);
    assert.equal((await api('library-upload-url', { fileName: 'big.pdf', size: 101 * 1024 * 1024 }, A)).status, 413);
    assert.equal((await api('library-upload-url', { fileName: 'a.pdf', size: 0 }, A)).status, 400);
  });
  await step('업로드 → 등록, 파일 크기가 실제 R2 값으로 기록됨', async () => {
    const r = await upload(A, '입문 교재.pdf', PDF, { categoryId: c3.id });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    d1 = r.json.doc; assert.equal(Number(d1.file_size), PDF.length); assert.equal(d1.file_type, 'pdf'); assert.equal(d1.uploader, 'admin');
  });
  await step('영상(mp4/webm/mov): 2GB 이하만, 종류는 video, 열람 주소는 30분(PDF는 60초)', async () => {
    const big = await api('library-upload-url', { fileName: 'a.mp4', size: 2 * 1024 * 1024 * 1024 + 1 }, A);
    assert.equal(big.status, 413); assert.ok(big.json.error.includes('720p'));
    for (const [n, mime] of [['a.mp4', 'video/mp4'], ['a.webm', 'video/webm'], ['a.mov', 'video/quicktime']]) {
      const u = await api('library-upload-url', { fileName: n, size: 1000 }, A);
      assert.equal(u.status, 200, n); assert.equal(u.json.fileType, 'video'); assert.equal(u.json.contentType, mime); assert.equal(u.json.maxBytes, 2 * 1024 * 1024 * 1024);
    }
    assert.equal((await api('library-upload-url', { fileName: 'b.pdf', size: 101 * 1024 * 1024 }, A)).status, 413, 'PDF 한도는 그대로 100MB');
    const r = await upload(A, '교육 영상.webm', Buffer.from('fake video bytes'), { categoryId: c3.id });
    assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(r.json.doc.file_type, 'video');
    const v = await api('library-url', { docId: r.json.doc.id }, A);
    assert.equal(v.status, 200); assert.equal(v.json.fileType, 'video'); assert.equal(v.json.expiresIn, 1800);
    const pp = await upload(A, '짧은 안내.pdf', PDF, { categoryId: c3.id });                     // 기존 자료의 열람 기록 횟수에 영향을 주지 않도록 별도 PDF 사용
    const p = await api('library-url', { docId: pp.json.doc.id }, A); assert.equal(p.json.expiresIn, 60);
    await api('library-admin', { action: 'doc.delete', id: pp.json.doc.id }, A);
    assert.equal((await api('library-admin', { action: 'doc.register', r2Key: 'library/2026/00000000-0000-4000-8000-000000000000.exe', title: 'x', categoryId: c3.id }, A)).status, 400);
    await api('library-admin', { action: 'doc.delete', id: r.json.doc.id }, A);
  });
  await step('구글 드라이브 가져오기: 관리자만, 폴더·하위 폴더 읽기(쪽 나누기), 복사 → 등록', async () => {
    const link = 'https://drive.google.com/drive/folders/' + drive.ROOT + '?usp=drive_link';
    assert.equal((await api('library-drive', { action: 'folder', folder: link }, U1)).status, 403, '일반 사용자는 거부');
    assert.equal((await api('library-drive', { action: 'folder', folder: link })).status, 401);
    const f = await api('library-drive', { action: 'folder', folder: link }, A);
    assert.equal(f.status, 200, JSON.stringify(f.json)); assert.equal(f.json.name, '챗봇 업데이트');
    assert.deepEqual(f.json.children.map(c => c.name).sort(), ['공기청정기', '매거진', '정수기']);
    const ch = await api('library-drive', { action: 'children', folderId: 'F_MODEL_A_0001' }, A);   // 4개 → 3개씩 두 쪽을 이어 받아야 한다
    assert.equal(ch.status, 200); assert.equal(ch.json.children.length, 4);
    assert.ok(ch.json.children.find(c => c.name === '1. 가이드 A.pdf' && c.size > 1000));
    assert.equal((await api('library-drive', { action: 'folder', folder: 'not a link' }, A)).status, 400);
    assert.equal((await api('library-drive', { action: 'folder', folder: 'F_NOSHARE_0001' }, A)).status, 404, '공유되지 않은 폴더');
    const notFolder = await api('library-drive', { action: 'folder', folder: 'P_A1_00000001' }, A); assert.equal(notFolder.status, 400); assert.ok(notFolder.json.error.includes('폴더 링크가 아닙니다'));
    const expectSize = drive.nodes.get('P_A1_00000001').body.length;
    const c1 = await api('library-drive', { action: 'copy', fileId: 'P_A1_00000001' }, A);
    assert.equal(c1.status, 200, JSON.stringify(c1.json)); assert.equal(c1.json.size, expectSize); assert.equal(c1.json.fileType, 'pdf'); assert.match(c1.json.r2Key, /^library\/\d{4}\/[0-9a-f-]{36}\.pdf$/);
    const reg = await api('library-admin', { action: 'doc.register', r2Key: c1.json.r2Key, title: '1. 가이드 A', categoryId: c3.id }, A);
    assert.equal(reg.status, 200, JSON.stringify(reg.json)); assert.equal(reg.json.doc.file_type, 'pdf'); assert.equal(Number(reg.json.doc.file_size), expectSize);
    const c2 = await api('library-drive', { action: 'copy', fileId: 'G_DOC_00000001' }, A); assert.equal(c2.status, 200); assert.equal(c2.json.fileType, 'pdf');   // 구글 문서 → PDF
    const c3i = await api('library-drive', { action: 'copy', fileId: 'I_IMG_00000001' }, A); assert.equal(c3i.status, 200); assert.equal(c3i.json.fileType, 'image'); assert.ok(c3i.json.r2Key.endsWith('.png'));
    assert.equal((await api('library-drive', { action: 'copy', fileId: 'X_XLS_0000001' }, A)).status, 400, '엑셀은 가져오지 않음');
    assert.equal((await api('library-drive', { action: 'copy', fileId: 'BIG_PDF_000001' }, A)).status, 413, '100MB 초과');
    const den = await api('library-drive', { action: 'copy', fileId: 'R_RESTRICT_001' }, A); assert.equal(den.status, 403); assert.ok(den.json.error.includes('편집자'));
    assert.equal((await api('library-drive', { action: 'copy', fileId: 'F_MODEL_A_0001' }, A)).status, 400, '폴더는 복사 불가');
    assert.equal((await api('library-drive', { action: 'wat' }, A)).status, 400);
    assert.equal(drive.stats.tokens, 1, '접근 토큰은 한 번만 받아 재사용'); assert.equal(drive.stats.tokenErrors, 0);
    // 연결 설정이 없을 때는 안내 메시지
    const keep = process.env.GOOGLE_SERVICE_ACCOUNT_JSON; delete process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
    const none = await api('library-drive', { action: 'folder', folder: link }, A); process.env.GOOGLE_SERVICE_ACCOUNT_JSON = keep;
    assert.equal(none.status, 500); assert.ok(none.json.error.includes('설정되지 않았습니다'));
    for (const r of [reg.json.doc]) await api('library-admin', { action: 'doc.delete', id: r.id }, A);
  });
  await step('업로드하지 않은 키/형식이 다른 키/남의 키는 등록 거부', async () => {
    const u = await api('library-upload-url', { fileName: 'x.pdf', size: 5 }, A);
    const noUp = await api('library-admin', { action: 'doc.register', r2Key: u.json.r2Key, title: 'x', categoryId: c3.id }, A);
    assert.equal(noUp.status, 400);
    const bad = await api('library-admin', { action: 'doc.register', r2Key: '../etc/passwd', title: 'x', categoryId: c3.id }, A);
    assert.equal(bad.status, 400);
    const other = await api('library-admin', { action: 'doc.register', r2Key: 'other/secret.pdf', title: 'x', categoryId: c3.id }, A);
    assert.equal(other.status, 400);
  });
  await step('같은 파일을 두 번 등록할 수 없다', async () => {
    const r = await api('library-admin', { action: 'doc.register', r2Key: d1.r2_key, title: 'dup', categoryId: c3.id }, A);
    assert.equal(r.status, 409);
  });
  await step('만료된 업로드 주소는 R2가 거부(PUT 403)', async () => {
    const u = await api('library-upload-url', { fileName: 'old.pdf', size: 5 }, A);
    s3.setClock(() => new Date(Date.now() + 11 * 60 * 1000));
    const put = await fetch(u.json.uploadUrl, { method: 'PUT', body: 'abcde' });
    s3.setClock(() => new Date());
    assert.equal(put.status, 403);
  });

  console.log('[열람 권한/주소 발급]');
  await step('전체 공개 상태에서는 일반 사용자도 목록·주소를 받는다', async () => {
    const t = (await api('library-tree', {}, U1)).json;
    assert.equal(t.categories.length, 4); assert.equal(t.docs.length, 1);
    const r = await api('library-url', { docId: d1.id }, U1);
    assert.equal(r.status, 200); assert.equal(r.json.expiresIn, 60);
    assert.ok(!r.json.url.includes('TESTSECRET'));
    const f = await fetch(r.json.url); assert.equal(f.status, 200); assert.deepEqual(Buffer.from(await f.arrayBuffer()), PDF);
  });
  await step('열람 기록이 남는다', async () => {
    const l = (await api('library-admin', { action: 'logs', docId: d1.id }, A)).json;
    assert.equal(l.total, 1); assert.equal(l.logs[0].user_id, 'u1'); assert.equal(l.logs[0].doc_title, '입문 교재.pdf');
  });
  await step('주소는 60초 뒤 만료된다', async () => {
    const r = await api('library-url', { docId: d1.id }, U1);
    s3.setClock(() => new Date(Date.now() + 61 * 1000));
    const f = await fetch(r.json.url); s3.setClock(() => new Date());
    assert.equal(f.status, 403);
  });
  await step('주소의 키를 바꾸면 서명 불일치로 거부', async () => {
    const r = await api('library-url', { docId: d1.id }, U1);
    const tampered = r.json.url.replace(/library\/\d{4}\//, 'library/2099/');
    assert.equal((await fetch(tampered)).status, 403);
    assert.equal((await fetch(r.json.url, { method: 'DELETE' })).status, 403);
  });
  await step('분류를 restricted로 두고 개인(u1)만 허용 → u1만 보임', async () => {
    const r = await api('library-admin', { action: 'access.set', targetType: 'category', targetId: c1.id, visibility: 'restricted', subjects: [{ type: 'user', id: 'u1' }] }, A);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal((await api('library-tree', {}, U1)).json.docs.length, 1);
    const t2 = (await api('library-tree', {}, U2)).json;
    assert.equal(t2.docs.length, 0); assert.deepEqual(t2.categories.map(c => c.name), ['제품 자료실']);
  });
  await step('권한 없는 사용자가 자료 ID로 직접 요청해도 404 (존재 여부도 숨김)', async () => {
    const r = await api('library-url', { docId: d1.id }, U2);
    assert.equal(r.status, 404);
    const ghost = await api('library-url', { docId: '00000000-0000-0000-0000-000000000000' }, U2);
    assert.equal(ghost.status, 404); assert.equal(r.json.error, ghost.json.error);
    assert.equal((await api('library-url', { docId: 'not-a-uuid' }, U2)).status, 404);
  });
  await step('관리자는 제한된 자료도 열람', async () => assert.equal((await api('library-url', { docId: d1.id }, M)).status, 200));
  await step('기존 그룹(group) 허용은 더 이상 지정할 수 없다 (자료실 전용 그룹/개인만)', async () => {
    const r = await api('library-admin', { action: 'access.set', targetType: 'category', targetId: c1.id, visibility: 'restricted', subjects: [{ type: 'user', id: 'u1' }, { type: 'group', id: 'g2' }] }, A);
    assert.ok(r.status >= 400, '상태: ' + r.status);
    await api('library-admin', { action: 'access.set', targetType: 'category', targetId: c1.id, visibility: 'restricted', subjects: [{ type: 'user', id: 'u1' }] }, A);
    assert.equal((await api('library-tree', {}, U2)).json.docs.length, 0);
    assert.equal((await api('library-url', { docId: d1.id }, U2)).status, 404);
  });
  let lg;
  await step('자료실 전용 그룹: 만들고 구성원 지정 → 허용 대상으로 사용', async () => {
    lg = (await api('library-admin', { action: 'group.create', name: '신입 1기' }, A)).json.group;
    assert.equal((await api('library-admin', { action: 'group.create', name: '신입 1기' }, A)).status, 409);
    const sm = await api('library-admin', { action: 'group.setMembers', groupId: lg.id, userIds: ['u2'] }, A);
    assert.deepEqual([sm.json.added, sm.json.removed], [1, 0]);
    await api('library-admin', { action: 'access.set', targetType: 'category', targetId: c1.id, visibility: 'restricted', subjects: [{ type: 'library_group', id: lg.id }] }, A);
    assert.equal((await api('library-tree', {}, U2)).json.docs.length, 1);
    assert.equal((await api('library-tree', {}, U1)).json.docs.length, 0);
    const sm2 = await api('library-admin', { action: 'group.setMembers', groupId: lg.id, userIds: ['u1'] }, A);
    assert.deepEqual([sm2.json.added, sm2.json.removed], [1, 1]);
    assert.equal((await api('library-tree', {}, U2)).json.docs.length, 0);
    assert.equal((await api('library-tree', {}, U1)).json.docs.length, 1);
  });
  await step('존재하지 않는 사용자/그룹을 허용 대상으로 지정하면 거부', async () => {
    assert.equal((await api('library-admin', { action: 'access.set', targetType: 'category', targetId: c1.id, visibility: 'restricted', subjects: [{ type: 'user', id: 'ghost' }] }, A)).status, 409);
    assert.equal((await api('library-admin', { action: 'group.setMembers', groupId: lg.id, userIds: ['ghost'] }, A)).status, 409);
  });
  await step('자료 단위 restricted: 분류가 전체 공개여도 자료는 지정된 사람만', async () => {
    await api('library-admin', { action: 'access.set', targetType: 'category', targetId: c1.id, visibility: 'all', subjects: [] }, A);
    await api('library-admin', { action: 'access.set', targetType: 'doc', targetId: d1.id, visibility: 'restricted', subjects: [{ type: 'user', id: 'u2' }] }, A);
    assert.equal((await api('library-tree', {}, U2)).json.docs.length, 1);
    assert.equal((await api('library-tree', {}, U1)).json.docs.length, 0);
    await api('library-admin', { action: 'access.set', targetType: 'doc', targetId: d1.id, visibility: 'inherit', subjects: [] }, A);
    assert.equal((await api('library-tree', {}, U1)).json.docs.length, 1);
  });
  await step('restricted인데 허용 대상이 없으면 아무도(관리자 제외) 못 본다', async () => {
    await api('library-admin', { action: 'access.set', targetType: 'category', targetId: c1.id, visibility: 'restricted', subjects: [] }, A);
    assert.equal((await api('library-tree', {}, U1)).json.docs.length, 0);
    assert.equal((await api('library-tree', {}, A)).json.docs.length, 1);
    await api('library-admin', { action: 'access.set', targetType: 'category', targetId: c1.id, visibility: 'inherit', subjects: [] }, A);
  });

  console.log('[버전 교체/이동/삭제]');
  let d2;
  await step('새 버전으로 교체: 기존본 숨김, 새 버전 공개, 권한 복사', async () => {
    await api('library-admin', { action: 'access.set', targetType: 'doc', targetId: d1.id, visibility: 'restricted', subjects: [{ type: 'user', id: 'u1' }] }, A);
    const r = await upload(A, '입문 교재 v2.pdf', Buffer.from('%PDF-1.4\nversion two'), { replaceDocId: d1.id, title: '입문 교재' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    d2 = r.json.doc; assert.equal(d2.version, 2); assert.equal(d2.previous_doc_id, d1.id); assert.equal(d2.visibility, 'restricted');
    const t = (await api('library-tree', {}, U1)).json;
    assert.deepEqual(t.docs.map(d => d.id), [d2.id]);
    assert.equal((await api('library-url', { docId: d1.id }, U1)).status, 404, '일반 사용자는 이전 버전 열람 불가');
    assert.equal((await api('library-url', { docId: d1.id }, A)).status, 200, '관리자는 이전 버전 열람 가능');
    assert.equal((await api('library-tree', {}, U2)).json.docs.length, 0, '복사된 권한: u2는 못 봄');
    const again = await api('library-admin', { action: 'doc.register', r2Key: 'library/2026/00000000-0000-0000-0000-000000000000.pdf', replaceDocId: d1.id, title: 'x' }, A);
    assert.equal(again.status, 400);
  });
  await step('이전 버전은 다시 교체할 수 없다(최신만)', async () => {
    const r = await upload(A, 'again.pdf', PDF, { replaceDocId: d1.id });
    assert.equal(r.status, 400);
  });
  await step('자료 이동/제목 수정은 이전 버전까지 함께', async () => {
    const r = await api('library-admin', { action: 'doc.update', id: d2.id, title: '입문 교재(개정)', categoryId: c1b.id }, A);
    assert.equal(r.status, 200);
    const o = (await api('library-admin', { action: 'overview' }, A)).json;
    const rows = o.docs.filter(d => [d1.id, d2.id].includes(d.id));
    assert.ok(rows.every(d => d.category_id === c1b.id && d.title === '입문 교재(개정)'));
  });
  await step('분류 삭제: 자료/하위가 있으면 개수와 함께 거부, 비면 삭제', async () => {
    const r = await api('library-admin', { action: 'category.delete', id: c1b.id }, A);
    assert.equal(r.status, 409); assert.equal(r.json.docs, 2); assert.match(r.json.error, /자료 2건/);
    const r2 = await api('library-admin', { action: 'category.delete', id: c1.id }, A);
    assert.equal(r2.status, 409); assert.equal(r2.json.children, 1);
    assert.equal((await api('library-admin', { action: 'category.delete', id: c3.id }, A)).status, 200);
    assert.equal((await api('library-admin', { action: 'category.delete', id: c2.id }, A)).status, 200);
    assert.equal((await api('library-admin', { action: 'category.delete', id: c1.id }, A)).status, 200);
  });
  await step('최신 버전만 삭제하면 이전 버전이 최신으로 복원되고 R2 파일도 삭제', async () => {
    await api('library-url', { docId: d2.id }, A); // 삭제 전에 열람 기록을 하나 남겨 둠
    const before = s3.store.size;
    const r = await api('library-admin', { action: 'doc.delete', id: d2.id }, A);
    assert.equal(r.status, 200); assert.equal(r.json.deleted, 1); assert.deepEqual(r.json.orphanedKeys, []);
    assert.equal(s3.store.size, before - 1);
    const o = (await api('library-admin', { action: 'overview' }, A)).json;
    const old = o.docs.find(d => d.id === d1.id); assert.equal(old.is_latest, true);
    assert.equal((await api('library-tree', {}, U1)).json.docs.length, 1);
  });
  await step('열람 기록은 자료가 삭제돼도 남는다', async () => {
    const l = (await api('library-admin', { action: 'logs', limit: 100 }, A)).json;
    assert.ok(l.total >= 3); assert.ok(l.logs.some(x => x.doc_id === null && x.doc_title));
  });
  await step('전체 버전 삭제 + R2 파일 모두 삭제, 사용량 0', async () => {
    const r2 = await upload(A, 'v2.pdf', PDF, { replaceDocId: d1.id });
    const before = s3.store.size;
    const r = await api('library-admin', { action: 'doc.delete', id: r2.json.doc.id, allVersions: true }, A);
    assert.equal(r.json.deleted, 2); assert.equal(s3.store.size, before - 2);
    const o = (await api('library-admin', { action: 'overview' }, A)).json;
    assert.equal(o.docs.length, 0); assert.equal(o.usage.usedBytes, 0);
  });
  await step('R2 삭제가 실패해도 DB는 정리되고 남은 키를 알려준다', async () => {
    const r = await upload(A, 'keep.pdf', PDF, { categoryId: c1b.id });
    const real = s3.store.get; // R2가 DELETE에 500을 돌려주도록 시계를 쓰지 않고 키만 바꿔서 흉내
    const key = r.json.doc.r2_key;
    const { makeR2 } = require('../../api/_lib/r2');
    const broken = makeR2(process.env, async () => ({ status: 500, ok: false, headers: { get: () => null } }));
    const admin = require('../../api/library-admin');
    const out = await admin.run({ body: { action: 'doc.delete', id: r.json.doc.id }, db: require('../../api/_lib/db').makeDb(), r2: broken });
    assert.deepEqual(out.orphanedKeys, [key]);
  });

  console.log('[사용량]');
  await step('overview 사용량 합계가 파일 크기와 일치', async () => {
    await upload(A, 'a.pdf', Buffer.alloc(1000, 1), { categoryId: c1b.id });
    await upload(A, 'b.png', Buffer.alloc(2500, 2), { categoryId: c1b.id });
    const o = (await api('library-admin', { action: 'overview' }, A)).json;
    assert.equal(o.usage.usedBytes, 3500); assert.equal(o.usage.limitBytes, 10 * 1024 ** 3);
    assert.deepEqual(o.docs.map(d => d.file_type).sort(), ['image', 'pdf']);
    assert.ok(!JSON.stringify(o.users).includes('pw'), '회원 비밀번호가 응답에 없어야 함');
  });
  await step('1000건 넘는 자료도 전부 불러온다(페이지 이동)', async () => {
    await shim.pool.query("insert into library_docs(title,category_id,r2_key,file_type,file_size) select 'bulk '||g,'" + c1b.id + "','library/2026/bulk-'||g||'.pdf','pdf',1 from generate_series(1,1100) g");
    const o = (await api('library-admin', { action: 'overview' }, A)).json;
    assert.equal(o.docs.length, 1102);
    assert.equal((await api('library-tree', {}, U1)).json.docs.length, 1102);
  });
  await step('아이디 변경 시 자료실 기록이 따라온다(연쇄 갱신)', async () => {
    await api('library-admin', { action: 'group.setMembers', groupId: lg.id, userIds: ['u1'] }, A);
    await shim.pool.query("update users set id='u1_new' where id='u1'");
    const g = await shim.pool.query("select user_id from library_group_members where group_id=$1", [lg.id]);
    assert.equal(g.rows[0].user_id, 'u1_new');
    const lg2 = await shim.pool.query("select count(*)::int n from library_view_logs where user_id='u1_new'");
    assert.ok(lg2.rows[0].n >= 1);
    await shim.pool.query("update users set id='u1' where id='u1_new'");
  });

  console.log('[첫 비밀번호(이름) 강제 변경]');
  const must = async (id, pw) => (await api('auth-login', { id, pw }));
  await step('user-admin create 로 새로 만든 계정은 비밀번호가 이름이든 아니든 모두 표시되고, 기존 회원은 표시되지 않는다', async () => {
    const r = await api('user-admin', { op: 'create', users: [{ id: 'inst1', pw: '박설치', name: '박설치', dept: '설치법인' }, { id: 'inst2', pw: 'Zx9!kq', name: '최설치', dept: '설치법인' }] }, A);
    assert.equal(r.status, 200, JSON.stringify(r.json)); assert.deepEqual(r.json.inserted.sort(), ['inst1', 'inst2']);
    const q = await shim.pool.query("select id, must_change_pw from users where id in ('inst1','inst2','u1') order by id");
    assert.deepEqual(q.rows.map(x => x.id + ':' + x.must_change_pw), ['inst1:true', 'inst2:true', 'u1:false']);
    assert.equal((await must('inst1', '박설치')).json.user.mustChangePw, true);
    assert.equal((await must('inst2', 'Zx9!kq')).json.user.mustChangePw, true);   // 이름이 아닌 비밀번호로 만들어도 표시
    assert.equal((await must('u1', 'pw1')).json.user.mustChangePw, false);
  });
  let I1;
  await step('바꾸기 전에는 비밀번호 변경·세션 확인 외 모든 API가 403 PW_CHANGE_REQUIRED', async () => {
    I1 = (await must('inst1', '박설치')).json.token;
    for (const [name, body] of [['library-tree', {}], ['library-admin', { action: 'overview' }], ['course', { action: 'list' }], ['user-admin', { op: 'status', ids: ['x'], status: 'active' }], ['db', { method: 'GET', path: '/rest/v1/groups', query: 'select=*' }], ['ai', { model: 'gemini-x', request: { a: 1 } }]]) {
      const r = await api(name, body, I1);
      assert.equal(r.status, 403, name + ' ' + JSON.stringify(r.json));
      assert.equal(r.json.code || (r.json.error && r.json.error.code), 'PW_CHANGE_REQUIRED', name + ' ' + JSON.stringify(r.json));
    }
    const ses = await api('auth-session', {}, I1);
    assert.equal(ses.status, 200); assert.equal(ses.json.user.mustChangePw, true);
  });
  await step('이름(공백·대소문자 달라도)과 같은 비밀번호로는 못 바꾼다 · 틀린 현재 비밀번호도 거절', async () => {
    assert.equal((await api('auth-password', { current: '박설치', next: '박설치' }, I1)).status, 400);
    const r = await api('auth-password', { current: '박설치', next: ' 박 설치 ' }, I1);
    assert.equal(r.status, 400); assert.match(r.json.error, /이름/);
    assert.equal((await api('auth-password', { current: 'wrong', next: 'NewPass#1' }, I1)).status, 403);
    assert.equal((await api('library-tree', {}, I1)).status, 403);   // 실패한 시도로는 풀리지 않는다
  });
  await step('새 비밀번호로 바꾸면 같은 토큰으로 바로 풀리고, 예전 비밀번호는 로그인 불가', async () => {
    assert.equal((await api('auth-password', { current: '박설치', next: 'NewPass#1' }, I1)).status, 200);
    assert.equal((await api('library-tree', {}, I1)).status, 200);
    { const d = await api('db', { method: 'GET', path: '/rest/v1/groups', query: 'select=*' }, I1); assert.equal(d.status, 200, JSON.stringify(d.json)); }
    assert.equal((await must('inst1', '박설치')).status, 401);
    const again = await must('inst1', 'NewPass#1');
    assert.equal(again.json.user.mustChangePw, false);
    assert.equal((await shim.pool.query("select must_change_pw from users where id='inst1'")).rows[0].must_change_pw, false);
  });
  await step('기존 회원은 영향 없음 · 이름 아닌 비밀번호로 만든 새 계정도 바꾸기 전에는 제한', async () => {
    assert.equal((await api('library-tree', {}, U1)).status, 200);
    const I2 = (await must('inst2', 'Zx9!kq')).json.token;
    assert.equal((await api('library-tree', {}, I2)).status, 403);
    assert.equal((await api('auth-password', { current: 'Zx9!kq', next: '최설치' }, I2)).status, 400);   // 이름으로는 못 바꿈
    assert.equal((await api('auth-password', { current: 'Zx9!kq', next: 'Fresh#4321' }, I2)).status, 200);
    assert.equal((await api('library-tree', {}, I2)).status, 200);
  });
  await step('관리자가 비밀번호를 이름으로 되돌리면 다시 제한되고, 일반 회원도 이름으로는 못 바꾼다', async () => {
    const r = await api('user-admin', { op: 'update', id: 'inst1', changes: { pw: '박설치' } }, A);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const T = (await must('inst1', '박설치')).json;
    assert.equal(T.user.mustChangePw, true);
    assert.equal((await api('library-tree', {}, T.token)).status, 403);
    assert.equal((await api('auth-password', { current: '박설치', next: '박설치' }, T.token)).status, 400);
    assert.equal((await api('auth-password', { current: '박설치', next: 'Other#77' }, T.token)).status, 200);
    assert.equal((await api('library-tree', {}, T.token)).status, 200);
    const t1 = await login('u2', 'pw2');   // 기존 회원이 이름으로 바꾸려는 경우도 같은 규칙
    assert.equal((await api('auth-password', { current: 'pw2', next: '이현장' }, t1)).status, 400);
  });

  console.log('[아이디 변경(승진) — 기존 기록이 따라와야 저장된다]');
  await step('연쇄 변경이 꺼진 DB(운영과 같은 상태)에서는 대화 기록·그룹·문의가 있는 회원의 아이디 변경이 409 로 막힌다 → library_03 적용 후에는 저장되고 기록이 따라온다', async () => {
    const q = t => shim.pool.query(t);
    const noCascade = async () => { for (const [t, c] of [['inquiries', 'inquiries_user_id_fkey'], ['user_chat_logs', 'user_chat_logs_user_id_fkey'], ['group_members', 'group_members_user_id_fkey']]) await q(`alter table ${t} drop constraint ${c}; alter table ${t} add constraint ${c} foreign key (user_id) references users(id) on delete cascade`); };
    await noCascade();   // 운영 DB 와 같은 상태
    await q("insert into users(id,pw,name,dept) values ('promo1','x','승진자','설치') on conflict do nothing");
    await q("insert into group_members values ('g1','promo1') on conflict do nothing");
    await q("insert into inquiries(id,user_id,title) values ('qpromo','promo1','문의') on conflict do nothing");
    await q("insert into user_chat_logs(user_id,ts) values ('promo1', 1)");
    const before = await api('user-admin', { op: 'update', id: 'promo1', changes: { newId: 'promo1b' } }, A);
    assert.equal(before.status, 409, '재현: ' + JSON.stringify(before.json));
    assert.equal((await q("select count(*)::int n from users where id='promo1'")).rows[0].n, 1, '실패하면 원래 아이디 그대로');
    await q(require('fs').readFileSync(require('path').join(__dirname, '../../docs/sql/library_03_user_id_cascade.sql'), 'utf8'));   // 운영에 적용할 SQL 그대로
    const after = await api('user-admin', { op: 'update', id: 'promo1', changes: { newId: 'promo1b' } }, A);
    assert.equal(after.status, 200, JSON.stringify(after.json));
    const n = async t => (await q(`select count(*)::int n from ${t} where user_id='promo1b'`)).rows[0].n;
    assert.deepEqual([await n('group_members'), await n('inquiries'), await n('user_chat_logs')], [1, 1, 1]);
    await q("delete from users where id='promo1b'");
  });

  console.log('\n통과 ' + pass + ' / 실패 ' + fails.length);
  if (fails.length) console.log('실패 목록:\n - ' + fails.join('\n - '));
  await Promise.all([shim.close(), s3.close(), drive.close(), srv.close()]); await shim.pool.end();
  process.exit(fails.length ? 1 : 0);
})().catch(e => { console.error('테스트 중단:', e); process.exit(2); });
