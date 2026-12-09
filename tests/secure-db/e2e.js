// 서버 경유 DB 시험: 진짜 supabase-js 를 쓰는 화면이 Supabase 로 직접 가지 않고 /api/db 를 거치는지,
// 서버 규칙(api/_lib/dbproxy.js)이 화면에서 조작한 요청도 막는지, Gemini 는 /api/ai 로 가고 키가 화면에 없는지.
// 실행: node tests/secure-db/e2e.js   (Playwright + Chromium, @supabase/supabase-js 필요:
//        cd tests/secure-db && npm i --no-save @supabase/supabase-js@2  또는 SUPABASE_JS_UMD=…/supabase.js)
const http = require('http'), fs = require('fs'), path = require('path');
const authStub = require('../_helpers/auth-stub'), AUTH_STATE = { calls: [] };
const { plan, execute } = require('../../api/_lib/dbproxy');
let chromium; try { ({ chromium } = require('playwright')); } catch (e) { ({ chromium } = require('/opt/node22/lib/node_modules/playwright')); }
let UMD = process.env.SUPABASE_JS_UMD;
if (!UMD) { try { UMD = require.resolve('@supabase/supabase-js/dist/umd/supabase.js', { paths: [__dirname, process.cwd(), '/home/claude/sbjs'] }); } catch (e) { console.log('건너뜀: @supabase/supabase-js 가 없습니다 (위 실행 방법 참고)'); process.exit(0); } }

const PORT = 54371, BASE = 'http://127.0.0.1:' + PORT, INDEX = path.join(__dirname, '..', '..', 'index.html');
const srv = http.createServer((req, res) => { if (req.url.split('?')[0] === '/') { res.setHeader('Content-Type', 'text/html; charset=utf-8'); return res.end(fs.readFileSync(INDEX)); } res.statusCode = 404; res.end(); });
const KEY = 'AIzaREALSECRETKEY0000';
const bigDocs = Array.from({ length: 30 }, (_, i) => ({ id: 'big' + String(i).padStart(2, '0'), model_id: 'm3', title: '큰문서' + i, cat: '기타', content: ('가나다라마바사' + i).repeat(20000), enabled: true, created_at: '2026-01-01T00:00:00Z' }));
const FX = {
  users: [{ id: 'admin', pw: '1234', pw_hash: 'HASH', name: '관리자', dept: '', role: 'admin', status: 'active' }, { id: 'u1', pw: '1234', pw_hash: 'HASH', name: '사용자', dept: '', role: 'user', status: 'active' }],
  products: [{ id: 'p1', name: '사무행정', icon: '🗂️', sort_order: 1 }, { id: 'p2', name: '인사', icon: '👤', sort_order: 2 }, { id: 'p3', name: '큰자료', icon: '📚', sort_order: 3 }],
  models: [{ id: 'm1', product_id: 'p1', name: '그룹웨어', sort_order: 1 }, { id: 'm2', product_id: 'p2', name: '인사시스템', sort_order: 1 }, { id: 'm3', product_id: 'p3', name: '큰모델', sort_order: 1 }],
  documents: [{ id: 'd1', model_id: 'm1', title: '결재 방법', cat: '기술교본', content: '결재 본문 AAA', enabled: true, created_at: '2026-01-01T00:00:00Z' },
    { id: 'd3', model_id: 'm2', title: '급여 안내', cat: '기타', content: '급여 본문 SECRETPAY', enabled: true, created_at: '2026-01-03T00:00:00Z' }].concat(bigDocs),
  groups: [{ id: 'g1', name: '행정팀', direct_chat: false }], group_products: [{ group_id: 'g1', product_id: 'p1' }], group_members: [{ group_id: 'g1', user_id: 'u1' }],
  app_settings: [{ key: 'gemini_api_key', value: KEY }, { key: 'gemini_model', value: 'gemini-2.5-flash-lite' }],
  notices: [{ id: 'n1', title: '공지', body: '내용', created_at: '2026-01-01T00:00:00Z' }],
  inquiries: [{ id: 'q1', user_id: 'u1', name: '사용자', title: '내 문의', body: 'x', pw: '', answer: '', is_read: false, created_at: '2026-01-01T00:00:00Z' }, { id: 'q2', user_id: 'zz', name: '남', title: '남의 문의', body: 'y', pw: '', answer: '', is_read: false, created_at: '2026-01-01T00:00:00Z' }],
  chat_logs: [{ id: 1, ts: 1, user_name: '누군가', question: 'q', is_ok: true }], user_chat_logs: [],
};
// 아주 작은 가짜 PostgREST (eq·in·gte, select, order(무시), limit/offset, 쓰기, HEAD 개수)
function match(rows, sp) {
  for (const [k, v] of sp) {
    if (['select', 'order', 'limit', 'offset', 'on_conflict', 'columns'].includes(k)) continue;
    const m = /^(eq|in|gte|is)\.(.*)$/.exec(v);
    if (m[1] === 'eq') rows = rows.filter(r => String(r[k]) === m[2]);
    else if (m[1] === 'gte') rows = rows.filter(r => Number(r[k]) >= Number(m[2]));
    else if (m[1] === 'in') { const set = m[2].replace(/^\(|\)$/g, '').split(',').map(s => s.replace(/^"|"$/g, '')); rows = rows.filter(r => set.includes(String(r[k]))); }
  }
  return rows;
}
const SB_LOG = [];
async function fakePg(url, init) {
  const u = new URL(url), t = u.pathname.split('/').pop(), sp = u.searchParams; SB_LOG.push({ t, method: init.method, qs: u.search, headers: init.headers });
  const resp = (status, obj, extra) => ({ ok: status < 300, status, headers: new Map(Object.entries(Object.assign({ 'content-type': 'application/json' }, extra || {}))), text: async () => obj === undefined ? '' : JSON.stringify(obj) });
  if (u.pathname.includes('/rpc/')) return resp(200, { db_bytes: 1000 });
  const tbl = FX[t] = FX[t] || [];
  if (init.method === 'POST') { const b = JSON.parse(init.body); (Array.isArray(b) ? b : [b]).forEach(r => tbl.push(r)); return resp(201, undefined); }
  if (init.method === 'PATCH') { const b = JSON.parse(init.body); match(tbl, sp).forEach(r => Object.assign(r, b)); return resp(204, undefined); }
  if (init.method === 'DELETE') { const del = new Set(match(tbl, sp)); FX[t] = tbl.filter(r => !del.has(r)); return resp(204, undefined); }
  let rows = match(tbl.slice(), sp);
  if (init.method === 'HEAD') return resp(200, undefined, { 'content-range': '0-0/' + rows.length });
  const off = Number(sp.get('offset') || 0), lim = Number(sp.get('limit') || 1000); rows = rows.slice(off, off + lim);
  const sel = sp.get('select');
  if (sel && sel !== '*') rows = rows.map(r => Object.fromEntries(sel.split(',').filter(c => c in r).map(c => [c, r[c]])));
  else rows = rows.map(r => Object.assign({}, r));
  return resp(200, rows);
}
const fakeDb = { selectAll: async (t, o) => { const f = o.filters[0]; return FX[t].filter(r => (f[1] === 'eq' ? r[f[0]] === f[2] : f[2].includes(r[f[0]]))); } };
const ENV = { SUPABASE_URL: 'http://fake', SUPABASE_SERVICE_ROLE_KEY: 'service-key' };
const DB_CALLS = [];
async function handleDb(r) {
  const req = r.request(), bearer = ((req.headers().authorization || '').match(/^Bearer\s+(.+)$/) || [])[1];
  const me = bearer && FX.users.find(u => 'T:' + u.id === bearer);
  const body = JSON.parse(req.postData() || '{}'); DB_CALLS.push({ as: me && me.id, body });
  if (!me) return r.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ message: '로그인이 필요합니다.' }) });
  const user = { id: me.id, name: me.name, role: me.role };
  try {
    const out = await execute(plan(body, user), user, { env: ENV, fetchImpl: fakePg, db: fakeDb });
    return r.fulfill({ status: out.status, headers: Object.assign({}, out.headers, { 'access-control-expose-headers': 'content-range, x-next-offset' }), body: out.body || '' });
  } catch (e) { return r.fulfill({ status: e.status || 500, contentType: 'application/json', body: JSON.stringify({ message: e.message }) }); }
}
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok   ' + m); } else { fail++; console.log('  FAIL ' + m); } };
(async () => {
  await new Promise(r => srv.listen(PORT, r));
  const browser = await chromium.launch();
  const AI = [];
  const mkPage = async () => {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 1000 } })).newPage();
    const errs = [], outside = []; page.on('pageerror', e => errs.push(e.message));
    await page.route('**/*', r => { const u = r.request().url();
      if (authStub.match(u)) return authStub.handle(r, FX, AUTH_STATE);
      if (u.includes('supabase-js')) return r.fulfill({ contentType: 'application/javascript', body: fs.readFileSync(UMD) });
      if (/\/api\/db(\?|$)/.test(u)) return handleDb(r);
      if (/\/api\/ai(\?|$)/.test(u)) { const b = JSON.parse(r.request().postData()); AI.push({ b, auth: r.request().headers().authorization });
        const route = b.request.generationConfig && b.request.generationConfig.responseMimeType === 'application/json';
        const text = route ? JSON.stringify({ action: 'select', docs: [1], compare: false }) : '답변입니다.\n[[참조: 1]]';
        return r.fulfill({ contentType: 'application/json', body: JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }) }); }
      if (u.includes('supabase.co') || u.includes('generativelanguage.googleapis.com')) { outside.push(u); return r.abort(); }
      if (u.startsWith(BASE) || u.startsWith('data:') || u.startsWith('blob:')) return r.continue(); return r.abort(); });
    page.errs = errs; page.outside = outside; return page;
  };
  const login = async (page, id) => { await page.fill('#login-id', id); await page.fill('#login-pw', '1234'); await page.click('.login-btn'); };

  console.log('[앱을 열 때]');
  const a = await mkPage(); await a.goto(BASE + '/'); await a.waitForFunction(() => document.body.classList.contains('app-ready'), null, { timeout: 15000 });
  ok(DB_CALLS.length >= 1 && DB_CALLS.every(c => !c.as), '로그인 전에는 서버가 DB 요청을 거절한다(토큰 없음)');
  ok(a.errs.length === 0, '로그인 전 거절로 페이지 오류가 나지 않는다 ' + a.errs.join('|'));

  console.log('[일반 사용자]');
  await login(a, 'u1'); await a.waitForSelector('#screen-chat.active', { timeout: 15000 });
  ok(a.outside.length === 0 && SB_LOG.length > 0, 'Supabase·Google 로 직접 가는 요청이 없다 (모두 /api/db·/api/ai 경유) ' + a.outside.join(' '));
  const st = await a.evaluate(() => ({ prods: products.map(p => p.name), key: GEMINI_API_KEY, inq: inquiries.map(i => i.id) }));
  ok(JSON.stringify(st.prods) === '["사무행정"]' && JSON.stringify(st.inq) === '["q1"]', '내 제품군·내 문의만 받는다');
  ok(st.key && !st.key.includes('SECRETKEY'), '화면에는 Gemini 키 전체가 없다 (' + st.key + ')');
  const forged = await a.evaluate(async () => {
    const d = await sb.from('documents').select('id,content'); const u = await sb.from('users').select('*');
    const pw = await sb.from('users').select('id,pw'); const w = await sb.from('documents').insert({ id: 'hack', model_id: 'm1', title: 'x' });
    const role = await sb.from('group_members').insert({ group_id: 'g9', user_id: 'u1' }); const iq = await sb.from('inquiries').select('*');
    const logs = await sb.from('chat_logs').select('*');
    return { docs: (d.data || []).map(x => x.id), users: (u.data || []).map(x => Object.keys(x).join(',') + ':' + x.id), pwErr: !!pw.error, wErr: !!w.error, roleErr: !!role.error, iq: (iq.data || []).map(x => x.id), logsErr: !!logs.error };
  });
  ok(JSON.stringify(forged.docs) === '["d1"]', '화면에서 조작해도 다른 그룹 문서(급여)는 못 받는다: ' + forged.docs.join(','));
  ok(forged.users.length === 1 && !forged.users[0].includes('pw') && forged.users[0].endsWith(':u1'), '회원 표는 내 정보만, 비밀번호 열 없이: ' + forged.users);
  ok(forged.pwErr && forged.wErr && forged.roleErr && forged.logsErr, '비밀번호 읽기·문서 쓰기·그룹 가입·전체 대화기록 읽기는 거절된다');
  ok(JSON.stringify(forged.iq) === '["q1"]', '남의 문의는 못 본다');
  ok(!FX.documents.some(d => d.id === 'hack') && !FX.group_members.some(g => g.group_id === 'g9'), 'DB에 아무것도 써지지 않았다');

  console.log('[질문]');
  await a.evaluate(() => { document.getElementById('dd-cat').value = 'p1'; onCatChange(); document.getElementById('dd-model').value = 'm1'; onModelChange(); });
  await a.waitForFunction(() => products[0].models[0].docs.every(d => d.content !== undefined), null, { timeout: 8000 });
  const n0 = await a.evaluate(() => document.querySelectorAll('.msg.bot').length);
  await a.evaluate(() => { document.getElementById('chat-inp').value = '결재 방법'; sendMsg(); });
  await a.waitForFunction(c => document.querySelectorAll('.msg.bot').length > c && !document.querySelector('.msg.bot .typing'), n0, { timeout: 20000 });
  ok(AI.length >= 1 && AI.every(x => x.auth === 'Bearer T:u1' && x.b.model === 'gemini-2.5-flash-lite' && !JSON.stringify(x.b).includes('AIza')), 'AI 질문은 로그인 토큰과 함께 /api/ai 로 가고, 요청에 키가 없다');
  ok(/답변입니다/.test(await a.evaluate(() => Array.from(document.querySelectorAll('.msg.bot .msg-bubble')).pop().textContent)), '답변이 화면에 나온다');
  await a.waitForTimeout(500);
  ok(FX.chat_logs.some(l => l.question === '결재 방법' && l.user_name === '사용자') && FX.user_chat_logs.some(l => l.user_id === 'u1' && l.question === '결재 방법'), '대화 기록이 저장된다 (본인 이름·아이디로)');
  ok(a.errs.length === 0, '페이지 오류 없음 ' + a.errs.join('|'));

  console.log('[관리자]');
  const b = await mkPage(); await b.goto(BASE + '/'); await b.waitForFunction(() => document.body.classList.contains('app-ready'), null, { timeout: 15000 });
  await login(b, 'admin'); await b.waitForSelector('#screen-admin.active', { timeout: 20000 });
  const ad = await b.evaluate(() => ({ docs: products.flatMap(p => p.models.flatMap(m => m.docs)).length, big: products.find(p => p.id === 'p3').models[0].docs.filter(d => d.content && d.content.length > 100000).length, users: users.length, logs: chatLogs.length }));
  ok(ad.docs === FX.documents.length && ad.big === 30, '관리자는 큰 문서(약 ' + Math.round(30 * 140000 * 3 / 1e6) + 'MB)도 나눠 받아 전부 불러온다: ' + ad.docs + '건');
  ok(ad.users === 2 && ad.logs >= 2, '관리자는 회원·대화기록 전체를 본다');
  const w = await b.evaluate(async () => { const r = await sb.from('notices').insert({ id: 'n2', title: '새 공지', body: 'b' }); const k = await sb.from('app_settings').upsert({ key: 'gemini_api_key', value: 'AIzaNEW' }, { onConflict: 'key' }); return { n: !r.error, k: !k.error }; });
  ok(w.n && FX.notices.some(n => n.id === 'n2'), '관리자는 공지를 쓸 수 있다');
  // 문서 복사(여러 건을 한 번에 insert): supabase-js 가 columns="id","model_id",… 를 붙여 보내도 서버 규칙을 통과해 저장되어야 한다
  { const before = SB_LOG.length;
    const cp = await b.evaluate(async () => {
      const a = await dbIns('documents', [{ id: 'cp1', model_id: 'm2', title: '복사본1', cat: '기타', content: '본문1' }, { id: 'cp2', model_id: 'm2', title: '복사본2', cat: '기타', content: '본문2' }]);
      const c = await dbIns('documents', [{ id: 'cp3', model_id: 'm2', title: '복사본3', cat: '기타', content: '본문3' }, { id: 'cp4', model_id: 'm2', title: '복사본4', cat: '기타', content: '본문4', enabled: false }]);   // 끈 문서가 섞여 열이 다른 경우
      return { a, c };
    });
    const posts = SB_LOG.slice(before).filter(x => x.t === 'documents' && x.method === 'POST');
    ok(cp.a && cp.c && ['cp1', 'cp2', 'cp3', 'cp4'].every(id => FX.documents.some(d => d.id === id)) && FX.documents.find(d => d.id === 'cp4').enabled === false, '문서를 여러 건씩 복사(insert 배열)하면 서버 규칙을 통과해 모두 저장된다 (열이 다른 행이 섞여도)');
    ok(posts.length === 2 && posts.every(x => /columns=/.test(x.qs) && !/%22|"/.test(x.qs)), '서버는 columns 의 큰따옴표를 벗겨 DB에 전달한다 (' + posts.map(x => decodeURIComponent(x.qs)).join(' | ') + ')'); }
  ok(w.k, '최종관리자(admin)는 API 키를 저장할 수 있다');
  ok(b.outside.length === 0 && b.errs.length === 0, '관리자 화면도 직접 요청·오류 없음 ' + b.errs.join('|'));

  await browser.close(); srv.close();
  console.log('\n통과 ' + pass + ' / 실패 ' + fail);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
