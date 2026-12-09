'use strict';
// 서버 경유 DB 통로(api/_lib/dbproxy.js)의 권한 규칙 시험. 실행: node --test tests/dbproxy.test.js
const test = require('node:test');
const assert = require('node:assert');
const { plan, execute, MAX_RESP_BYTES } = require('../api/_lib/dbproxy');

const ADMIN = { id: 'admin', name: '관리자', role: 'admin' };
const MGR = { id: 'm1', name: '담당', role: 'admin' };
const USER = { id: 'u1', name: '사용자', role: 'user' };
const req = (method, path, query, extra) => Object.assign({ method, path: '/rest/v1/' + path, query: query || '' }, extra || {});
const denied = (fn, status) => assert.throws(fn, e => e.status === (status || 403));

test('일반 사용자는 관리 표를 고칠 수 없다', () => {
  for (const t of ['products', 'models', 'documents', 'groups', 'group_products', 'group_members', 'notices', 'app_settings']) {
    denied(() => plan(req('POST', t, '', { body: '{}' }), USER));
    denied(() => plan(req('PATCH', t, 'id=eq.1', { body: '{}' }), USER));
    denied(() => plan(req('DELETE', t, 'id=eq.1'), USER));
  }
  denied(() => plan(req('GET', 'chat_logs', 'select=*'), USER));
  denied(() => plan(req('PATCH', 'users', 'id=eq.u1', { body: '{"role":"admin"}' }), ADMIN));
  denied(() => plan(req('GET', 'library_items', ''), ADMIN));
});

test('비밀번호 열은 누구도 읽거나 조건으로 쓸 수 없다', () => {
  denied(() => plan(req('GET', 'users', 'select=id,pw'), ADMIN));
  denied(() => plan(req('GET', 'users', 'select=id&pw_hash=eq.x'), ADMIN));
  denied(() => plan(req('GET', 'users', 'select=id&pw=like.a*'), ADMIN));
  assert.throws(() => plan(req('GET', 'users', 'select=id&order=pw'), ADMIN), e => e.status === 400);
  const p = plan(req('GET', 'users', 'select=*'), ADMIN);
  assert.strictEqual(p.params.get('select'), 'id,name,dept,role,status,created_at,last_login');
  denied(() => plan(req('GET', 'app_settings', 'value=eq.AIza'), ADMIN));
});

test('일반 사용자는 본인 행만 읽고 지운다', () => {
  const p = plan(req('GET', 'users', 'select=id,name'), USER);
  assert.deepStrictEqual(p.params.getAll('id'), ['eq.u1']);
  const q = plan(req('GET', 'inquiries', 'select=*&user_id=eq.u2'), USER);
  assert.deepStrictEqual(q.params.getAll('user_id'), ['eq.u2', 'eq.u1']);   // 두 조건이 함께 걸려 남의 것은 0건
  const d = plan(req('DELETE', 'user_chat_logs', 'id=in.(1,2)'), USER);
  assert.deepStrictEqual(d.params.getAll('user_id'), ['eq.u1']);
  const i = plan(req('POST', 'user_chat_logs', '', { body: JSON.stringify({ user_id: 'u2', question: 'q' }) }), USER);
  assert.strictEqual(i.body.user_id, 'u1');
  const c = plan(req('POST', 'chat_logs', '', { body: JSON.stringify({ user_name: '가짜', question: 'q' }) }), USER);
  assert.strictEqual(c.body.user_name, '사용자');
  denied(() => plan(req('PATCH', 'inquiries', 'id=eq.q1', { body: '{"answer":"x"}' }), USER));
});

test('조건 없는 수정·삭제, 위험한 쿼리는 막는다', () => {
  assert.throws(() => plan(req('DELETE', 'documents', ''), ADMIN), e => e.status === 400);
  assert.throws(() => plan(req('GET', 'documents', 'or=(id.eq.1)'), ADMIN), e => e.status === 400);
  assert.throws(() => plan(req('GET', 'documents', 'select=*,models(*)'), ADMIN), e => e.status === 400);
  assert.throws(() => plan(req('GET', 'documents', 'id=not.eq.1'), ADMIN), e => e.status === 400);
  assert.throws(() => plan(req('GET', 'documents', '', { prefer: 'tx=rollback' }), ADMIN), e => e.status === 400);
  assert.throws(() => plan({ method: 'GET', path: '/rest/v1/../auth' }, ADMIN), e => e.status === 400);
});

test('최종관리자만 설정(API 키)을 바꾼다, DB 함수는 관리자만', () => {
  denied(() => plan(req('POST', 'app_settings', 'on_conflict=key', { prefer: 'resolution=merge-duplicates', body: '{"key":"gemini_api_key","value":"x"}' }), MGR));
  assert.ok(plan(req('POST', 'app_settings', 'on_conflict=key', { prefer: 'resolution=merge-duplicates', body: '{"key":"gemini_api_key","value":"x"}' }), ADMIN));
  assert.ok(plan(req('POST', 'documents', '', { body: '{"id":"d1"}' }), MGR));
  denied(() => plan(req('POST', 'rpc/get_db_usage', ''), USER));
  assert.strictEqual(plan(req('POST', 'rpc/get_db_usage', ''), MGR).kind, 'rpc');
  denied(() => plan(req('POST', 'rpc/auth_login', '', { body: '{}' }), ADMIN));
});

// 가짜 Supabase
function fakeFetch(tables, log) {
  return async (url, init) => {
    const u = new URL(url); log && log.push({ url: u, init });
    const t = u.pathname.split('/').pop();
    let rows = (tables[t] || []).slice();
    for (const [k, v] of u.searchParams) {
      if (['select', 'order', 'limit', 'offset'].includes(k)) continue;
      const m = /^(eq|in)\.(.*)$/.exec(v);
      if (m[1] === 'eq') rows = rows.filter(r => String(r[k]) === m[2]);
      else { const set = m[2].replace(/^\(|\)$/g, '').split(','); rows = rows.filter(r => set.includes(String(r[k]))); }
    }
    const off = Number(u.searchParams.get('offset') || 0), lim = Number(u.searchParams.get('limit') || 1000);
    rows = rows.slice(off, off + lim);
    const sel = u.searchParams.get('select');
    if (sel && sel !== '*') rows = rows.map(r => Object.fromEntries(sel.split(',').filter(c => c in r).map(c => [c, r[c]])));
    return { ok: true, status: 200, headers: new Map([['content-type', 'application/json']]), text: async () => JSON.stringify(rows) };
  };
}
const ENV = { SUPABASE_URL: 'http://fake', SUPABASE_SERVICE_ROLE_KEY: 'service-key' };
const DATA = {
  group_members: [{ group_id: 'g1', user_id: 'u1' }],
  group_products: [{ group_id: 'g1', product_id: 'p1' }, { group_id: 'g2', product_id: 'p2' }],
  models: [{ id: 'm1', product_id: 'p1' }, { id: 'm2', product_id: 'p2' }],
  documents: [{ id: 'd1', model_id: 'm1', title: 'A', content: 'x' }, { id: 'd2', model_id: 'm2', title: 'B', content: 'SECRET' }],
  app_settings: [{ key: 'gemini_api_key', value: 'AIzaREALKEY123456' }, { key: 'gemini_model', value: 'gemini-2.5-flash' }],
};
const fakeDb = { selectAll: async (t, o) => { const f = o.filters[0]; return DATA[t].filter(r => (f[1] === 'eq' ? r[f[0]] === f[2] : f[2].includes(r[f[0]]))); } };

test('일반 사용자는 내 그룹의 문서만 받는다 (요청을 조작해도)', async () => {
  const p = plan(req('GET', 'documents', 'select=id,content&id=in.(d1,d2)'), USER);
  const out = await execute(p, USER, { env: ENV, fetchImpl: fakeFetch(DATA), db: fakeDb });
  assert.deepStrictEqual(JSON.parse(out.body), [{ id: 'd1', content: 'x' }]);
  const a = await execute(plan(req('GET', 'documents', 'select=id'), ADMIN), ADMIN, { env: ENV, fetchImpl: fakeFetch(DATA), db: fakeDb });
  assert.strictEqual(JSON.parse(a.body).length, 2);
});

test('Gemini 키는 앞 8자리만 화면으로 간다', async () => {
  const out = await execute(plan(req('GET', 'app_settings', 'select=*'), USER), USER, { env: ENV, fetchImpl: fakeFetch(DATA), db: fakeDb });
  const rows = JSON.parse(out.body);
  assert.strictEqual(rows.find(r => r.key === 'gemini_api_key').value, 'AIzaREAL••••••••');
  assert.strictEqual(rows.find(r => r.key === 'gemini_model').value, 'gemini-2.5-flash');
  assert.ok(!out.body.includes('KEY123456'));
});

test('응답이 크면 나눠 보낸다', async () => {
  const big = Array.from({ length: 40 }, (_, i) => ({ id: 'b' + String(i).padStart(2, '0'), model_id: 'm1', content: 'x'.repeat(200000) }));
  const p = plan(req('GET', 'documents', 'select=*'), ADMIN);
  const out = await execute(p, ADMIN, { env: ENV, fetchImpl: fakeFetch({ documents: big }), db: fakeDb });
  const n = JSON.parse(out.body).length;
  assert.ok(n > 0 && n < 40);
  assert.strictEqual(out.headers['x-next-offset'], String(n));
  assert.ok(Buffer.byteLength(out.body) <= MAX_RESP_BYTES);
  assert.strictEqual(p.params.get('order'), 'id');
});

test('큰 표(문서)는 서버 안에서 작게 이어 읽어, 이어 받아도 같은 데이터를 두 번 읽지 않는다', async () => {
  const docs = Array.from({ length: 250 }, (_, i) => ({ id: 'c' + String(i).padStart(3, '0'), model_id: 'm1', content: 'x'.repeat(20000) }));   // 약 5MB
  const log = [];
  const f = fakeFetch({ documents: docs }, log);
  let all = [], offset = 0, calls = 0;
  for (;;) {   // 화면(_sbFetch)이 하는 대로 x-next-offset 이 있으면 이어서 요청
    const q = 'select=*&order=id&offset=' + offset + '&limit=' + (1000 - all.length);
    const out = await execute(plan(req('GET', 'documents', q), ADMIN), ADMIN, { env: ENV, fetchImpl: f, db: fakeDb });
    calls++;
    const rows = JSON.parse(out.body);
    assert.ok(Buffer.byteLength(out.body) <= MAX_RESP_BYTES, '응답 한도 이내');
    all = all.concat(rows);
    const next = out.headers['x-next-offset'];
    if (!next || all.length >= 1000) break;
    offset = Number(next);
  }
  assert.strictEqual(all.length, 250);
  assert.deepStrictEqual(all.map(r => r.id), docs.map(r => r.id), '빠짐·중복 없이 순서대로');
  assert.ok(calls >= 2 && calls <= 3, '요청 횟수: ' + calls);
  const asked = log.reduce((n, c) => n + Number(c.url.searchParams.get('limit')), 0);
  assert.ok(asked <= 250 + 100, 'DB에 요청한 줄 수가 실제 줄 수에 가깝다(낭비 없음): ' + asked);
  assert.ok(log.every(c => Number(c.url.searchParams.get('limit')) <= 100), 'DB 요청은 100줄 이하 단위');
});

test('작은 표와 일반 사용자의 문서 읽기는 그대로 한 번에 읽는다', async () => {
  const log = [];
  await execute(plan(req('GET', 'models', 'select=*'), ADMIN), ADMIN, { env: ENV, fetchImpl: fakeFetch(DATA, log), db: fakeDb });
  assert.strictEqual(log.length, 1);
  const out = await execute(plan(req('GET', 'documents', 'select=id,content&id=in.(d1,d2)'), USER), USER, { env: ENV, fetchImpl: fakeFetch(DATA), db: fakeDb });
  assert.deepStrictEqual(JSON.parse(out.body), [{ id: 'd1', content: 'x' }]);   // 범위 밖 d2 는 걸러진다
});

test('여러 건 insert 의 columns="id","model_id" (supabase-js 가 큰따옴표를 붙여 보냄)는 허용되고 따옴표를 벗겨 전달한다 — 문서 복사', () => {
  const q = 'columns=' + encodeURIComponent('"id","model_id","title","cat","content","enabled"');
  const p = plan(req('POST', 'documents', q, { prefer: 'return=minimal', body: [{ id: 'a', model_id: 'm', title: 't', cat: 'c', content: 'x' }] }), ADMIN);
  assert.strictEqual(p.params.get('columns'), 'id,model_id,title,cat,content,enabled');
  assert.strictEqual(plan(req('POST', 'documents', 'columns=id,model_id', { body: '[]' }), ADMIN).params.get('columns'), 'id,model_id');   // 따옴표 없이도
  // 엉뚱한 값은 계속 막는다
  for (const bad of ['"id;drop table x"', '"id"x', '"id', 'id"', '*', '"*"', '', '"id",', '"id"|"title"', "'id'", '"i d"']) {
    if (bad === '"i d"') continue;   // 공백은 제거되므로 "id" 로 읽힌다(허용)
    denied(() => plan(req('POST', 'documents', 'columns=' + encodeURIComponent(bad), { body: '[]' }), ADMIN), 400);
  }
});
