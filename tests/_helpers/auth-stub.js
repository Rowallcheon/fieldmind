// 시험용 가짜 서버: /api/auth-login, /api/auth-session, /api/auth-password, /api/user-admin 을 흉내 낸다.
// 각 시험의 page.route 안에서  if (authStub.match(url)) return authStub.handle(r, FIXTURE, state);  로 쓴다.
const MATCH = /\/api\/(auth-login|auth-session|auth-password|user-admin)(\?|$)/;
const match = url => MATCH.test(url);
const pub = u => ({ id: u.id, name: u.name, dept: u.dept || '', role: u.role === 'admin' ? 'admin' : 'user', status: u.status || 'active' });
function json(r, status, obj) { return r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(obj) }); }
// state: { calls: [], tokenMap: {아이디: 토큰}, failures: {함수이름: 횟수} }
//   calls: 서버로 간 요청 기록 / tokenMap: 로그인 때 돌려줄 토큰을 시험이 정함(기본 'T:아이디') / failures: 앞으로 n번은 서버 오류(500)를 돌려줌
async function handle(r, FIXTURE, state) {
  state = state || {};
  const req = r.request(), url = req.url(), name = (MATCH.exec(url) || [])[1];
  let body = {}; try { body = JSON.parse(req.postData() || '{}'); } catch (e) { /* 빈 요청 */ }
  const map = state.tokenMap || {}, tokFor = id => map[id] || 'T:' + id;
  const bearer = ((req.headers().authorization || '').match(/^Bearer\s+(.+)$/) || [])[1];
  const me = bearer && FIXTURE.users.find(u => tokFor(u.id) === bearer);
  (state.calls = state.calls || []).push({ name, body, as: me && me.id });
  if (state.failures && state.failures[name] > 0) { state.failures[name]--; return json(r, 500, { error: '서버 오류' }); }
  if (name === 'auth-login') {
    const u = FIXTURE.users.find(x => x.id === body.id && x.pw === body.pw);
    if (!u) return json(r, 401, { error: '아이디 또는 비밀번호가 올바르지 않습니다.' });
    if (u.status === 'inactive') return json(r, 403, { error: '비활성화된 계정입니다.' });
    return json(r, 200, { token: tokFor(u.id), expiresIn: 28800, user: pub(u) });
  }
  if (!me || me.status === 'inactive') return json(r, 401, { error: '로그인이 필요합니다. 다시 로그인해 주세요.' });
  if (name === 'auth-session') return json(r, 200, { user: pub(me) });
  if (name === 'auth-password') {
    if (body.current !== me.pw) return json(r, 403, { error: '현재 비밀번호가 올바르지 않습니다.' });
    me.pw = body.next; return json(r, 200, { ok: true });
  }
  if (name === 'user-admin') {
    if (me.role !== 'admin') return json(r, 403, { error: '관리자만 사용할 수 있습니다.' });
    if (state.denyAdminRole && ((body.users || []).some(u => u.role === 'admin') || (body.changes && body.changes.role === 'admin'))) return json(r, 403, { error: '관리자 권한은 최종관리자(admin)만 줄 수 있습니다.' });
    if (body.op === 'create') {
      const inserted = [], skipped = [];
      (body.users || []).forEach(u => { if (FIXTURE.users.find(x => x.id === u.id)) skipped.push(u.id); else { FIXTURE.users.push({ id: u.id, pw: u.pw, name: u.name, dept: u.dept, role: u.role === 'admin' ? 'admin' : 'user', status: 'active' }); inserted.push(u.id); } });
      return json(r, 200, { ok: true, inserted, skipped, invalid: [] });
    }
    if (body.op === 'update') return json(r, 200, { ok: true, id: (body.changes && body.changes.newId) || body.id });
    if (body.op === 'delete') return json(r, 200, { ok: true, deleted: (body.ids || []).length });
    if (body.op === 'status') return json(r, 200, { ok: true, changed: (body.ids || []).length });
  }
  return json(r, 400, { error: '지원하지 않는 요청입니다.' });
}
module.exports = { match, handle };
