'use strict';
// 로그인·비밀번호·회원 관리 서버 함수 시험 (가짜 DB, 네트워크 없음). 실행: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const { verifyToken } = require('../api/_lib/http');
process.env.LIBRARY_TOKEN_SECRET = 'x'.repeat(40);
const auth = require('../api/_lib/auth');
const authLogin = require('../api/auth-login');
const authSession = require('../api/_lib/auth-session');
const authPassword = require('../api/auth-password');
const userAdmin = require('../api/user-admin');
const libLogin = require('../api/library-login');

// 가짜 DB: users 표 + auth_* DB 함수 흉내 (비밀번호는 'H:' 접두사를 붙여 "암호화"한 것으로 취급)
function fakeDb(initial) {
  const users = initial.map(u => Object.assign({ dept: '', status: 'active', role: 'user', pw: '', pw_hash: '', must_change_pw: false }, u));
  const calls = [];
  const match = (row, [col, op, val]) => op === 'eq' ? row[col] === val : op === 'in' ? val.includes(row[col]) : false;
  const db = {
    users, calls,
    async rpc(fn, args) {
      calls.push(['rpc', fn]);
      if (fn === 'auth_login') {
        const u = users.find(x => x.id === args.p_id);
        if (!u || !args.p_pw) return null;
        if (u.pw_hash && u.pw_hash === 'H:' + args.p_pw) return { id: u.id, name: u.name, dept: u.dept, role: u.role, status: u.status };
        if (u.pw && u.pw === args.p_pw) { u.pw_hash = 'H:' + args.p_pw; return { id: u.id, name: u.name, dept: u.dept, role: u.role, status: u.status }; }
        return null;
      }
      if (fn === 'auth_set_password') { const u = users.find(x => x.id === args.p_id); if (!u) return false; u.pw_hash = 'H:' + args.p_pw; u.pw = ''; return true; }
      if (fn === 'auth_create_users') {
        const out = [];
        for (const r of args.p_rows) if (!users.find(x => x.id === r.id)) { users.push({ id: r.id, name: r.name, dept: r.dept || '', role: r.role === 'admin' ? 'admin' : 'user', status: 'active', pw: '', pw_hash: 'H:' + r.pw, must_change_pw: !!r.must_change }); out.push(r.id); }
        return out;
      }
      throw new Error('unknown rpc ' + fn);
    },
    async select(table, { select, filters = [], limit } = {}) {
      if (db.noFlagCol && /must_change_pw/.test(select || '')) { const e = new Error('db'); e.status = 500; e.detail = { status: 400, body: { code: '42703' } }; throw e; }   // 아직 SQL이 적용되지 않은 DB 흉내
      return users.filter(r => filters.every(f => match(r, f))).slice(0, limit || 1e9).map(r => Object.assign({}, r)); },
    async update(table, filters, patch) { const rows = users.filter(r => filters.every(f => match(r, f))); rows.forEach(r => Object.assign(r, patch)); return rows.map(r => Object.assign({}, r)); },
    async remove(table, filters) { const rows = users.filter(r => filters.every(f => match(r, f))); rows.forEach(r => users.splice(users.indexOf(r), 1)); return rows; },
  };
  return db;
}
const base = () => fakeDb([
  { id: 'admin', name: '최종관리자', role: 'admin', pw: '1234' },
  { id: 'adm2', name: '관리자2', role: 'admin', pw_hash: 'H:pw2' },
  { id: 'u1', name: '사용자', dept: '지국', pw_hash: 'H:pw1' },
  { id: 'old', name: '옛비번', pw: 'legacy' },
  { id: 'off', name: '비활성', status: 'inactive', pw_hash: 'H:pw' },
]);
const req = (ip = '1.1.1.1') => ({ headers: { 'x-forwarded-for': ip } });
const L = (db, id, pw, ip) => auth.login(db, { id, pw }, req(ip), { failDelayMs: 0 });
const rejects = (p, status) => assert.rejects(p, e => e.status === status);

test('로그인: 암호화된 비밀번호로 성공하고 응답에 비밀번호가 없다', async () => {
  const db = base();
  const r = await L(db, 'u1', 'pw1');
  assert.deepEqual(r.user, { id: 'u1', name: '사용자', dept: '지국', role: 'user', status: 'active', mustChangePw: false });
  assert.ok(!JSON.stringify(r).includes('pw1'));
  assert.equal(verifyToken(r.token).uid, 'u1');
});
test('로그인: 아직 평문인 계정도 로그인되고 그때 암호화 값이 생긴다', async () => {
  const db = base();
  await L(db, 'old', 'legacy');
  assert.equal(db.users.find(u => u.id === 'old').pw_hash, 'H:legacy');
});
test('로그인: 틀린 비밀번호·없는 아이디는 401, 비활성은 403, 빈 값은 400', async () => {
  const db = base();
  await rejects(L(db, 'u1', 'nope'), 401);
  await rejects(L(db, 'ghost', 'x'), 401);
  await rejects(L(db, 'off', 'pw'), 403);
  await rejects(L(db, '', ''), 400);
});
test('로그인: 8번 틀리면 잠시 막힌다 (다른 IP는 영향 없음)', async () => {
  const db = base(); auth._fails.clear();
  for (let i = 0; i < 8; i++) await rejects(L(db, 'u1', 'bad' + i, '9.9.9.9'), 401);
  await rejects(L(db, 'u1', 'pw1', '9.9.9.9'), 429);
  assert.equal((await L(db, 'u1', 'pw1', '8.8.8.8')).user.id, 'u1');
});
test('/api/auth-login 은 마지막 로그인 시각을 기록하고, 자료실 로그인은 같은 확인을 쓴다', async () => {
  const db = base(); auth._fails.clear();
  const r = await authLogin.run({ body: { id: 'u1', pw: 'pw1' }, db, req: req('2.2.2.2') });
  assert.ok(db.users.find(u => u.id === 'u1').last_login);
  assert.equal(r.user.dept, '지국');
  const l = await libLogin.run({ body: { id: 'u1', pw: 'pw1' }, db, req: req('2.2.2.3') });
  assert.deepEqual(Object.keys(l.user).sort(), ['id', 'name', 'role']);
});
test('세션 복원: 활성 계정만, 비활성·삭제된 계정은 401', async () => {
  const db = base();
  assert.equal((await authSession.run({ user: { id: 'u1' }, db })).user.name, '사용자');
  await rejects(authSession.run({ user: { id: 'off' }, db }), 401);
  await rejects(authSession.run({ user: { id: 'ghost' }, db }), 401);
});
test('비밀번호 변경: 현재 비밀번호를 확인하고, 새 값은 암호화 저장, 평문은 비운다', async () => {
  const db = base(); auth._fails.clear();
  await rejects(authPassword.run({ body: { current: 'zzz', next: 'newpass' }, user: { id: 'u1', name: '사용자' }, db, req: req('3.3.3.3') }), 403);
  await rejects(authPassword.run({ body: { current: 'pw1', next: 'abc' }, user: { id: 'u1' }, db, req: req() }), 400);
  await rejects(authPassword.run({ body: { current: 'pw1', next: 'pw1' }, user: { id: 'u1' }, db, req: req() }), 400);
  await authPassword.run({ body: { current: 'pw1', next: 'newpass' }, user: { id: 'u1' }, db, req: req() });
  assert.equal(db.users.find(u => u.id === 'u1').pw_hash, 'H:newpass');
  assert.equal((await L(db, 'u1', 'newpass')).user.id, 'u1');
});

// ── 첫 비밀번호(이름) 강제 변경 ──
const freshAuth = () => { const h = require('../api/_lib/http'); h.clearAuthCache(); return h; };
const rq = uid => ({ headers: { authorization: 'Bearer ' + require('../api/_lib/http').signToken({ uid }) } });
test('이름 비교: 공백·대소문자·한글 조합 방식 차이는 같은 것으로 본다', () => {
  assert.ok(auth.sameAsName('홍길동', '홍길동')); assert.ok(auth.sameAsName(' 홍 길동 ', '홍길동')); assert.ok(auth.sameAsName('Kim Lee', 'kim lee'));
  assert.ok(auth.sameAsName('\u1112\u1169\u11bc\u1100\u1175\u11af\u1103\u1169\u11bc', '홍길동'));   // 풀어쓴 한글(NFD)
  assert.ok(!auth.sameAsName('홍길동1', '홍길동')); assert.ok(!auth.sameAsName('', '')); assert.ok(!auth.sameAsName('abc', ''));
});
test('첫 비밀번호: 새로 만든 계정은 비밀번호가 무엇이든 로그인 응답에 mustChangePw, 기존 회원은 아님', async () => {
  freshAuth(); auth._fails.clear();
  const db = base();
  await U('create', A, { db, body: { users: [{ id: 't1', pw: '홍길동', name: '홍길동' }, { id: 't2', pw: 'Other1!', name: '김철수' }] } });
  assert.equal(db.users.find(u => u.id === 't1').must_change_pw, true);
  assert.equal(db.users.find(u => u.id === 't2').must_change_pw, true);   // 이름이 아닌 비밀번호로 만들어도 새 계정은 모두 표시
  assert.equal((await L(db, 't1', '홍길동', '4.4.4.1')).user.mustChangePw, true);
  assert.equal((await L(db, 't2', 'Other1!', '4.4.4.2')).user.mustChangePw, true);
  assert.equal((await L(db, 'u1', 'pw1', '4.4.4.3')).user.mustChangePw, false);   // 기존 회원
});
test('첫 비밀번호: 바꾸기 전에는 다른 요청이 403(PW_CHANGE_REQUIRED), 비밀번호 변경·세션 확인은 허용', async () => {
  const { authenticate } = freshAuth(); auth._fails.clear();
  const db = base(); db.users.find(u => u.id === 'u1').must_change_pw = true;
  await assert.rejects(authenticate(rq('u1'), db), e => e.status === 403 && e.extra.code === 'PW_CHANGE_REQUIRED');
  await assert.rejects(authenticate(rq('u1'), db), e => e.status === 403);   // 기억해 두지 않으므로 계속 막힌다
  const ok = await authenticate(rq('u1'), db, { allowMustChange: true });
  assert.equal(ok.mustChangePw, true);
  assert.equal((await authSession.run({ user: ok, db })).user.mustChangePw, true);
});
test('첫 비밀번호: 이름과 같은 비밀번호로는 못 바꾸고, 바꾸면 제한이 풀린다', async () => {
  const { authenticate } = freshAuth(); auth._fails.clear();
  const db = base(); const u = db.users.find(x => x.id === 'u1'); u.must_change_pw = true; u.pw_hash = 'H:사용자';
  const me = await authenticate(rq('u1'), db, { allowMustChange: true });
  await rejects(authPassword.run({ body: { current: '사용자', next: ' 사용자 ' }, user: me, db, req: req('5.5.5.1') }), 400);
  assert.equal(u.must_change_pw, true);
  await authPassword.run({ body: { current: '사용자', next: 'Better#1' }, user: me, db, req: req('5.5.5.2') });
  assert.equal(u.must_change_pw, false);
  assert.equal((await authenticate(rq('u1'), db)).id, 'u1');   // 이제 다른 요청도 된다
  assert.equal((await L(db, 'u1', 'Better#1', '5.5.5.3')).user.mustChangePw, false);
});
test('첫 비밀번호: 관리자가 비밀번호를 이름으로 되돌리면 다시 표시된다', async () => {
  freshAuth();
  const db = base();
  await U('update', A, { db, body: { id: 'u1', changes: { pw: '사용자' } } });
  assert.equal(db.users.find(u => u.id === 'u1').must_change_pw, true);
  await U('update', A, { db, body: { id: 'u1', changes: { pw: 'elsewhere1' } } });   // 다른 값으로 지정해도 표시는 그대로(바꿀 때까지 유지)
  assert.equal(db.users.find(u => u.id === 'u1').must_change_pw, true);
});
test('첫 비밀번호: DB에 열이 아직 없으면 로그인·요청은 그대로 되고, 계정 만들기만 막는다', async () => {
  const { authenticate } = freshAuth(); auth._fails.clear();
  const db = base(); db.noFlagCol = true;
  assert.equal((await L(db, 'u1', 'pw1', '6.6.6.1')).user.mustChangePw, false);
  assert.equal((await authenticate(rq('u1'), db)).id, 'u1');
  await rejects(U('create', A, { db, body: { users: [{ id: 'z1', pw: '이름', name: '이름' }] } }), 503);
  assert.ok(!db.users.find(u => u.id === 'z1'));
  await rejects(U('create', A, { db, body: { users: [{ id: 'z2', pw: 'x1234', name: '이름' }] } }), 503);   // 표시 없이 만들어지는 계정이 없도록
});

// ── 회원 관리 ──
const A = { id: 'admin', role: 'admin' }, A2 = { id: 'adm2', role: 'admin' };
const U = (op, user, extra) => userAdmin.run({ db: extra.db, user, body: Object.assign({ op }, extra.body) });

test('회원 관리: 알 수 없는 요청은 400', async () => { await rejects(userAdmin.run({ db: base(), user: A, body: { op: 'drop' } }), 400); });
test('계정 만들기: 일반 회원 등록, 중복은 건너뜀, 관리자 권한은 최종관리자만', async () => {
  const db = base();
  const r = await U('create', A2, { db, body: { users: [{ id: 'n1', pw: '1234', name: '신규', dept: '지국' }, { id: 'u1', pw: '1234', name: '중복' }] } });
  assert.deepEqual(r.inserted, ['n1']); assert.deepEqual(r.skipped, ['u1']);
  assert.equal(db.users.find(u => u.id === 'n1').pw, '');
  await rejects(U('create', A2, { db, body: { users: [{ id: 'n2', pw: '1', name: 'x', role: 'admin' }] } }), 403);
  assert.ok((await U('create', A, { db, body: { users: [{ id: 'n3', pw: '1', name: 'x', role: 'admin' }] } })).inserted.includes('n3'));
  const lenient = await U('create', A, { db, body: { users: [{ id: 'a b', pw: '1', name: 'x' }, { id: 'ok1', pw: '1', name: '정상' }, { id: 'dup', pw: '1', name: 'x' }, { id: 'dup', pw: '1', name: 'y' }] } });
  assert.deepEqual(lenient.inserted.sort(), ['dup', 'ok1']); assert.deepEqual(lenient.invalid.sort(), ['a b', 'dup']);   // 형식이 틀린 줄·같은 파일 안 중복은 건너뛰고 나머지는 저장
  await rejects(U('create', A, { db, body: { users: Array.from({ length: 201 }, (_, i) => ({ id: 'x' + i, pw: '1', name: 'n' })) } }), 400);
});
test('회원 수정: 일반 관리자는 일반 회원만, 관리자 계정·권한 부여는 최종관리자만', async () => {
  const db = base();
  await U('update', A2, { db, body: { id: 'u1', changes: { name: '새이름', dept: '본사', pw: 'abcd' } } });
  assert.equal(db.users.find(u => u.id === 'u1').name, '새이름'); assert.equal(db.users.find(u => u.id === 'u1').pw_hash, 'H:abcd');
  await rejects(U('update', A2, { db, body: { id: 'u1', changes: { role: 'admin' } } }), 403);
  await rejects(U('update', A2, { db, body: { id: 'admin', changes: { name: 'x' } } }), 403);
  await rejects(U('update', A2, { db, body: { id: 'adm2x', changes: { name: 'x' } } }), 404);
  await U('update', A, { db, body: { id: 'u1', changes: { role: 'admin' } } });
  assert.equal(db.users.find(u => u.id === 'u1').role, 'admin');
  await rejects(U('update', A2, { db, body: { id: 'u1', changes: { name: '타관리자수정' } } }), 403);   // 이제 관리자 계정
  await rejects(U('update', A, { db, body: { id: 'admin', changes: { role: 'user' } } }), 403);          // 본인 권한 변경 불가
  await rejects(U('update', A, { db, body: { id: 'admin', changes: { status: 'inactive' } } }), 403);
  await rejects(U('update', A, { db, body: { id: 'old', changes: { pw: 'abc' } } }), 400);               // 4자 미만
});
test('회원 수정: 아이디 바꾸기 (중복·최종관리자 아이디는 거절)', async () => {
  const db = base();
  const r = await U('update', A, { db, body: { id: 'old', changes: { newId: 'renamed' } } });
  assert.equal(r.id, 'renamed'); assert.ok(db.users.find(u => u.id === 'renamed'));
  await rejects(U('update', A, { db, body: { id: 'renamed', changes: { newId: 'u1' } } }), 409);
  await rejects(U('update', A, { db, body: { id: 'renamed', changes: { newId: 'admin' } } }), 403);
  await rejects(U('update', A, { db, body: { id: 'admin', changes: { newId: 'boss' } } }), 403);
});
test('삭제·상태 일괄: 본인/최종관리자 보호, 일반 관리자는 관리자 계정을 못 건드림', async () => {
  const db = base();
  await rejects(U('delete', A, { db, body: { ids: ['admin'] } }), 403);
  await rejects(U('delete', A2, { db, body: { ids: ['u1', 'adm2'] } }), 403);
  await rejects(U('delete', A2, { db, body: { ids: ['admin'] } }), 403);
  await rejects(U('status', A2, { db, body: { ids: ['u1', 'adm2'], status: 'inactive' } }), 403);
  assert.equal((await U('status', A2, { db, body: { ids: ['u1', 'old'], status: 'inactive' } })).changed, 2);
  assert.equal(db.users.find(u => u.id === 'u1').status, 'inactive');
  assert.equal((await U('delete', A2, { db, body: { ids: ['u1', 'old'] } })).deleted, 2);
  assert.ok(!db.users.find(u => u.id === 'u1'));
  await rejects(U('status', A, { db, body: { ids: ['u1'], status: 'weird' } }), 400);
  await rejects(U('delete', A, { db, body: { ids: [] } }), 400);
});

// ── 자료실 전용 그룹: 기존 그룹 회원을 한 번 복사 ──
const libAdmin = require('../api/library-admin');
const GID = '11111111-1111-4111-8111-111111111111';
function copyDb({ baseMembers, libMembers }) {
  const lib = libMembers.map(u => ({ group_id: GID, user_id: u })), inserted = [];
  return {
    inserted,
    async select(table, { filters = [] } = {}) {
      if (table === 'library_groups') return filters.some(f => f[2] === GID) ? [{ id: GID }] : [];
      if (table === 'groups') return filters.some(f => f[2] === 'g1') ? [{ id: 'g1' }] : [];
      return [];
    },
    async selectAll(table) {
      if (table === 'group_members') return baseMembers.map(u => ({ user_id: u }));
      if (table === 'library_group_members') return lib.map(r => ({ user_id: r.user_id }));
      return [];
    },
    async insert(table, rows) { inserted.push(...rows); return rows; },
  };
}
test('기존 그룹 회원 복사: 이미 있는 회원은 건너뛰고 나머지만 자료실 그룹에 넣는다', async () => {
  const db = copyDb({ baseMembers: ['a', 'b', 'c', 'a'], libMembers: ['b'] });
  const r = await libAdmin.actions['group.copyFrom']({ db, body: { groupId: GID, baseGroupId: 'g1' } });
  assert.equal(r.added, 2);
  assert.deepEqual(db.inserted.map(x => x.user_id).sort(), ['a', 'c']);
  assert.ok(db.inserted.every(x => x.group_id === GID));
});
test('기존 그룹 회원 복사: 없는 그룹·잘못된 값은 거절', async () => {
  const db = copyDb({ baseMembers: ['a'], libMembers: [] });
  await rejects(libAdmin.actions['group.copyFrom']({ db, body: { groupId: GID, baseGroupId: 'nope' } }), 404);
  await rejects(libAdmin.actions['group.copyFrom']({ db, body: { groupId: GID, baseGroupId: '' } }), 400);
  await rejects(libAdmin.actions['group.copyFrom']({ db, body: { groupId: 'x', baseGroupId: 'g1' } }), 400);
});
test('허용 대상에 기존 그룹(group)을 넣으면 거절된다', async () => {
  const db = { async update() { return [{ id: 1 }]; }, async select() { return []; } };
  await rejects(libAdmin.actions['access.set']({ db, body: { targetType: 'category', targetId: GID, visibility: 'restricted', subjects: [{ type: 'group', id: 'g1' }] } }), 400);
});

test('로그인 확인은 짧게 기억하고, 회원 관리 후에는 바로 다시 확인한다', async () => {
  const { authenticate, clearAuthCache, signToken } = require('../api/_lib/http');
  clearAuthCache();
  let lookups = 0, row = { id: 'u9', name: '홍', role: 'user', status: 'active' };
  const db = { select: async () => { lookups++; return row ? [row] : []; } };
  const token = signToken({ uid: 'u9' });
  const rq = { headers: { authorization: 'Bearer ' + token } };
  const a = await authenticate(rq, db), b = await authenticate(rq, db);
  assert.deepStrictEqual(a, { id: 'u9', name: '홍', role: 'user', mustChangePw: false }); assert.deepStrictEqual(b, a);
  assert.strictEqual(lookups, 1, '두 번째 요청은 DB 조회 없이');
  a.role = 'admin';                                      // 돌려준 객체를 바꿔도 기억된 값은 안전
  assert.strictEqual((await authenticate(rq, db)).role, 'user');
  row = { id: 'u9', name: '홍', role: 'admin', status: 'inactive' };
  clearAuthCache();                                       // 회원 관리(user-admin) 직후
  await assert.rejects(authenticate(rq, db), e => e.status === 401);
  assert.strictEqual(lookups, 2);
  row = null; clearAuthCache();
  await assert.rejects(authenticate(rq, db), e => e.status === 401);
});
