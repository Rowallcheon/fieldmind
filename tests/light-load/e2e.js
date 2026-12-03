// 가볍게 불러오기 시험: 앱을 열 때·로그인할 때 필요한 자료만 받고, 문서 본문은 답변에 필요할 때만 받는지 (가짜 DB/Gemini)
// 실행: node tests/light-load/e2e.js   (Playwright + Chromium 필요)
const http = require('http'), fs = require('fs'), path = require('path');
const authStub = require('../_helpers/auth-stub'), AUTH_STATE = { calls: [] };
let chromium; try { ({ chromium } = require('playwright')); } catch (e) { ({ chromium } = require('/opt/node22/lib/node_modules/playwright')); }
const PORT = 54346, BASE = 'http://127.0.0.1:' + PORT, INDEX = path.join(__dirname, '..', '..', 'index.html');
const srv = http.createServer((req, res) => { if (req.url.split('?')[0] === '/') { res.setHeader('Content-Type', 'text/html; charset=utf-8'); return res.end(fs.readFileSync(INDEX)); } res.statusCode = 404; res.end(); });
const bigDocs = Array.from({ length: 160 }, (_, i) => ({ id: 'big' + (i + 1), model_id: 'm3', title: '큰문서' + (i + 1), cat: '기타', content: ('BIGCONTENT' + (i + 1) + ' ').repeat(60), enabled: true, created_at: '2026-01-01T00:00:00Z' }));
const FIXTURE = {
  users: [{ id: 'admin', pw: '1234', name: '관리자', role: 'admin', status: 'active' }, { id: 'u1', pw: '1234', name: '사용자', role: 'user', status: 'active' },
    { id: 'u3', pw: '1234', name: '큰그룹', role: 'user', status: 'active' }, { id: 'u4', pw: '1234', name: '작은바로', role: 'user', status: 'active' }, { id: 'u5', pw: '1234', name: '그룹없음', role: 'user', status: 'active' }, { id: 'u6', pw: '1234', name: '비활성', role: 'user', status: 'inactive' }],
  products: [{ id: 'p1', name: '사무행정', icon: '🗂️', sort_order: 1 }, { id: 'p2', name: '인사', icon: '👤', sort_order: 2 }, { id: 'p3', name: '큰자료', icon: '📚', sort_order: 3 }, { id: 'p4', name: '작은자료', icon: '📄', sort_order: 4 }],
  models: [{ id: 'm1', product_id: 'p1', name: '그룹웨어', sort_order: 1 }, { id: 'm2', product_id: 'p2', name: '인사시스템', sort_order: 1 }, { id: 'm3', product_id: 'p3', name: '큰모델', sort_order: 1 }, { id: 'm4', product_id: 'p4', name: '작은모델', sort_order: 1 }],
  documents: [
    { id: 'd1', model_id: 'm1', title: '결재 방법', cat: '기술교본', content: '결재 본문 AAA', enabled: true, created_at: '2026-01-01T00:00:00Z' },
    { id: 'd2', model_id: 'm1', title: '휴가 신청', cat: '사용설명서', content: '휴가 본문 BBB', enabled: true, created_at: '2026-01-02T00:00:00Z' },
    { id: 'd3', model_id: 'm2', title: '급여 안내', cat: '기타', content: '급여 본문 SECRETPAY', enabled: true, created_at: '2026-01-03T00:00:00Z' },
    { id: 's1', model_id: 'm4', title: '작은 A', cat: '기타', content: '작은문서 ONE', enabled: true, created_at: '2026-01-04T00:00:00Z' },
    { id: 's2', model_id: 'm4', title: '작은 B', cat: '기타', content: '작은문서 TWO', enabled: true, created_at: '2026-01-05T00:00:00Z' }].concat(bigDocs),
  groups: [{ id: 'g1', name: '행정팀', direct_chat: false }, { id: 'g2', name: '큰바로', direct_chat: true }, { id: 'g3', name: '작은바로', direct_chat: true }],
  group_products: [{ group_id: 'g1', product_id: 'p1' }, { group_id: 'g2', product_id: 'p3' }, { group_id: 'g3', product_id: 'p4' }],
  group_members: [{ group_id: 'g1', user_id: 'u1' }, { group_id: 'g2', user_id: 'u3' }, { group_id: 'g3', user_id: 'u4' }],
  app_settings: [{ key: 'gemini_api_key', value: 'AIzaFAKEFAKEFAKE' }], notices: [{ id: 'n1', title: '공지', body: '내용', created_at: '2026-01-01T00:00:00Z' }],
  inquiries: [{ id: 'q1', user_id: 'u1', name: '사용자', title: '내 문의', body: 'x', answer: '', is_read: false, created_at: '2026-01-01T00:00:00Z' }, { id: 'q2', user_id: 'u3', name: '큰그룹', title: '남의 문의', body: 'y', answer: '', is_read: false, created_at: '2026-01-01T00:00:00Z' }],
  chat_logs: [{ id: 1, ts: 1, user_name: '누군가', question: 'q', is_ok: true }], user_chat_logs: []
};
const STUB = `(function(){
 const FX=${JSON.stringify(FIXTURE)}; window.__writes=[]; window.__reqs=[]; window.__fail={};
 function mk(t){ const f={eq:[],inn:[],order:[],range:null,sel:'*',limit:null}; const q={};
  q.select=c=>{f.sel=c;return q;}; q.eq=(c,v)=>{f.eq.push([c,v]);return q;}; q.in=(c,v)=>{f.inn.push([c,v]);return q;}; q.order=c=>{f.order.push(c);return q;};
  q.range=(a,b)=>{f.range=[a,b];return q;}; q.limit=n=>{f.limit=n;return q;}; q.neq=q.gte=q.is=()=>q;
  q.insert=a=>{window.__writes.push({t,k:'insert',a});return Promise.resolve({error:null});}; q.upsert=a=>Promise.resolve({error:null});
  q.update=a=>({match:m=>{window.__writes.push({t,k:'update',a,m});return Promise.resolve({error:null});}});
  q.delete=()=>({match:m=>Promise.resolve({error:null}),in:()=>Promise.resolve({error:null})});
  q.then=(res,rej)=>{ window.__reqs.push({t,sel:f.sel,eq:f.eq,inCols:f.inn.map(x=>x[0]),inIds:f.inn.map(x=>x[1]),range:f.range});
   if(window.__fail[t]>0){ window.__fail[t]--; return Promise.resolve({data:null,error:{message:'boom'}}).then(res,rej); }
   let d=(FX[t]||[]).slice(); f.eq.forEach(([c,v])=>{d=d.filter(r=>r[c]===v);}); f.inn.forEach(([c,v])=>{d=d.filter(r=>v.includes(r[c]));});
   if(f.range) d=d.slice(f.range[0],f.range[1]+1); else if(f.limit) d=d.slice(0,f.limit); else d=d.slice(0,1000);
   if(f.sel!=='*'){ const cols=f.sel.split(',').map(s=>s.trim()); d=d.map(r=>{const o={}; cols.forEach(c=>{ if(c in r) o[c]=r[c]; }); return o;}); }
   return Promise.resolve({data:d,error:null}).then(res,rej); }; return q; }
 window.supabase={createClient:()=>({from:mk, rpc:()=>Promise.resolve({data:null,error:{message:'x'}}), storage:{from:()=>({})}})};
})()`;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok   ' + m); } else { fail++; console.log('  FAIL ' + m); } };
(async () => {
  await new Promise(r => srv.listen(PORT, r));
  const browser = await chromium.launch();
  const mkPage = async () => {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 1000 } })).newPage();
    const errs = []; page.on('pageerror', e => errs.push(e.message)); page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource|net::ERR|boom|로그인 실패\(서버\)/.test(m.text())) errs.push('console: ' + m.text()); });
    page.gem = { reqs: [], mode: 'answer' };
    await page.route('**/*', r => { const u = r.request().url();
      if (authStub.match(u)) return authStub.handle(r, FIXTURE, AUTH_STATE); if (u.includes('supabase-js')) return r.fulfill({ contentType: 'application/javascript', body: STUB });
      if (u.includes('generativelanguage.googleapis.com')) { const body = JSON.parse(r.request().postData()); page.gem.reqs.push(body);
        const route = body.generationConfig && body.generationConfig.responseMimeType === 'application/json';
        const text = route ? JSON.stringify({ action: 'select', docs: [2], compare: false }) : '답변입니다.\n[[참조: 1]]';
        return r.fulfill({ contentType: 'application/json', body: JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }) }); }
      if (u.startsWith(BASE) || u.startsWith('data:') || u.startsWith('blob:')) return r.continue(); return r.abort(); });
    page.errs = errs; return page;
  };
  const reqs = p => p.evaluate(() => window.__reqs.slice());
  const login = async (page, id, pw) => { await page.fill('#login-id', id); await page.fill('#login-pw', pw || '1234'); await page.click('.login-btn'); };
  const ask = async (page, q) => { const n = await page.evaluate(() => document.querySelectorAll('.msg.bot').length); await page.evaluate(t => { document.getElementById('chat-inp').value = t; sendMsg(); }, q); await page.waitForFunction(c => document.querySelectorAll('.msg.bot').length > c && !document.querySelector('.msg.bot .typing'), n, { timeout: 20000 }); };   // 입력 중(...) 표시가 사라진 뒤 = 답이 나온 뒤

  console.log('[앱을 열 때]');
  const a = await mkPage(); await a.goto(BASE + '/'); await a.waitForFunction(() => document.body.classList.contains('app-ready'), null, { timeout: 15000 });
  let r = await reqs(a);
  ok(r.length >= 1 && r.every(x => x.t === 'app_settings'), '열기만 하면 설정(API 키)만 읽고 회원·문서·그룹·기록은 읽지 않는다 (요청: ' + r.map(x => x.t).join(',') + ')');

  console.log('[일반 사용자 로그인]');
  await a.evaluate(() => window.__reqs.length = 0);
  await login(a, 'u1'); await a.waitForSelector('#screen-chat.active', { timeout: 15000 });
  r = await reqs(a);
  const byT = t => r.filter(x => x.t === t);
  ok(byT('users').length === 0 && AUTH_STATE.calls.some(c => c.name === 'auth-login' && c.body.id === 'u1'), '로그인은 서버(/api/auth-login)가 확인하고, 화면은 회원 표를 읽지 않는다 (비밀번호도 받지 않음)');
  ok(byT('group_members').every(x => x.eq.some(e => e[0] === 'user_id')) && byT('documents').length >= 1 && byT('documents').every(x => !/content/.test(x.sel) && x.inCols.includes('model_id')), '내 그룹의 문서는 제목 정보만 받는다 (본문 content는 요청하지 않음)');
  ok(byT('chat_logs').length === 0 && byT('inquiries').every(x => x.eq.some(e => e[0] === 'user_id' && e[1] === 'u1')), '대화 기록 전체는 받지 않고, 문의는 내 것만 받는다');
  const st = await a.evaluate(() => ({ users: users.length, prods: products.map(p => p.name), docs: products.flatMap(p => p.models.flatMap(m => m.docs.map(d => d.title + ':' + (d.content === undefined ? 'U' : 'C')))), inq: inquiries.map(i => i.id), logs: chatLogs.length, grp: groups.map(g => g.name) }));
  ok(st.users === 1 && JSON.stringify(st.prods) === JSON.stringify(['사무행정']) && st.logs === 0, '내 제품군(사무행정)만 올라오고, 회원 1명·기록 0건이다: ' + JSON.stringify(st.prods));
  ok(st.docs.length === 2 && st.docs.every(x => x.endsWith(':U')) && JSON.stringify(st.inq) === '["q1"]' && JSON.stringify(st.grp) === '["행정팀"]', '문서 2건은 제목만 있고 본문은 아직 없다. 문의·그룹도 내 것만이다: ' + st.docs.join(', '));
  ok(await a.evaluate(() => !JSON.stringify(products).includes('SECRETPAY')), '허용되지 않은 제품군(인사)의 문서는 아예 받지 않는다');
  ok(await a.evaluate(() => document.getElementById('dd-cat').options.length === 2), '제품군 선택 목록에는 허용된 제품군만 나온다');

  console.log('[문서 본문은 필요할 때만]');
  await a.evaluate(() => window.__reqs.length = 0);
  await a.evaluate(() => { document.getElementById('dd-cat').value = 'p1'; onCatChange(); document.getElementById('dd-model').value = 'm1'; onModelChange(); });
  await a.waitForFunction(() => products[0].models[0].docs.every(d => d.content !== undefined), null, { timeout: 8000 });
  r = await reqs(a);
  const cf = r.filter(x => x.t === 'documents');
  ok(cf.length === 1 && cf[0].sel === 'id,content' && cf[0].inCols[0] === 'id' && cf[0].inIds[0].length === 2, '모델을 고르면 그 모델 문서 2건의 본문만 한 번에 받는다');
  await ask(a, '결재 방법');
  ok(a.gem.reqs.length === 1 && a.gem.reqs[0].system_instruction.parts[0].text.includes('결재 본문 AAA') && a.gem.reqs[0].system_instruction.parts[0].text.includes('휴가 본문 BBB'), 'AI에게 보내는 문서에 본문이 들어 있다');
  r = await reqs(a);
  ok(r.filter(x => x.t === 'documents').length === 1, '이미 받은 본문은 다시 받지 않는다');

  console.log('[본문 받기 실패]');
  const f = await mkPage(); await f.goto(BASE + '/'); await f.waitForFunction(() => document.body.classList.contains('app-ready'), null, { timeout: 15000 });
  await login(f, 'u1'); await f.waitForSelector('#screen-chat.active', { timeout: 15000 });
  await f.evaluate(() => { window.__fail.documents = 3; selProduct = products[0]; selModel = products[0].models[0]; activateChat(); });   // 미리 받기가 실패해도 조용히 넘어간다
  await f.waitForTimeout(4500);
  await f.evaluate(() => { window.__fail.documents = 3; });                                                                              // 답할 때 받기도 실패
  await ask(f, '결재 방법');
  ok(/문서를 불러오지 못했습니다/.test(await f.evaluate(() => Array.from(document.querySelectorAll('.msg.bot .msg-bubble')).pop().textContent)) && f.gem.reqs.length === 0, '본문을 못 받으면 AI에게 빈 문서를 보내지 않고 안내 문구를 보여 준다');
  await f.evaluate(() => { window.__fail.documents = 0; });
  await ask(f, '결재 방법');
  ok(f.gem.reqs.length === 1 && f.gem.reqs[0].system_instruction.parts[0].text.includes('결재 본문 AAA'), '다시 물으면 본문을 받아 정상으로 답한다');

  console.log('[바로 채팅]');
  const s = await mkPage(); await s.goto(BASE + '/'); await s.waitForFunction(() => document.body.classList.contains('app-ready'), null, { timeout: 15000 });
  await login(s, 'u4'); await s.waitForSelector('#screen-chat.active.direct-mode', { timeout: 15000 });
  await s.evaluate(() => window.__reqs.length = 0);
  await ask(s, '작은 문서 알려줘');
  ok(s.gem.reqs.length === 1 && /ONE/.test(s.gem.reqs[0].system_instruction.parts[0].text) && /TWO/.test(s.gem.reqs[0].system_instruction.parts[0].text), '문서가 적으면(150건 이하) 본문을 받아 선택 단계 없이 전부 전달한다');
  const big = await mkPage(); await big.goto(BASE + '/'); await big.waitForFunction(() => document.body.classList.contains('app-ready'), null, { timeout: 15000 });
  await login(big, 'u3'); await big.waitForSelector('#screen-chat.active.direct-mode', { timeout: 15000 });
  await big.evaluate(() => window.__reqs.length = 0);
  await ask(big, '큰 문서 알려줘');
  r = await reqs(big);
  const cr = r.filter(x => x.t === 'documents' && x.sel === 'id,content');
  ok(big.gem.reqs.length === 2 && big.gem.reqs[0].generationConfig.responseMimeType === 'application/json', '문서가 150건을 넘으면 먼저 제목 목록으로 문서를 고른다 (선택 단계)');
  ok(cr.length === 1 && cr[0].inIds[0].length === 1 && cr[0].inIds[0][0] === 'big2', '고른 문서 1건(big2)의 본문만 받는다 (160건 전부 받지 않음): ' + JSON.stringify(cr.map(x => x.inIds[0].length)));
  ok(/BIGCONTENT2 /.test(big.gem.reqs[1].system_instruction.parts[0].text) && !/BIGCONTENT3 /.test(big.gem.reqs[1].system_instruction.parts[0].text), '답변 요청에는 고른 문서의 본문만 들어간다');

  console.log('[관리자 · 로그인 오류 · 새로고침]');
  const ad = await mkPage(); await ad.goto(BASE + '/'); await ad.waitForFunction(() => document.body.classList.contains('app-ready'), null, { timeout: 15000 });
  await ad.evaluate(() => window.__reqs.length = 0);
  await login(ad, 'admin'); await ad.waitForSelector('#screen-admin.active', { timeout: 15000 });
  const adm = await ad.evaluate(() => ({ users: users.length, docs: products.flatMap(p => p.models.flatMap(m => m.docs)).length, withC: products.flatMap(p => p.models.flatMap(m => m.docs)).every(d => d.content !== undefined), logs: chatLogs.length, grp: groups.length }));
  const admUsersReq = (await reqs(ad)).filter(x => x.t === 'users');
  ok(admUsersReq.length >= 1 && admUsersReq.every(x => x.sel === 'id,name,dept,role,status,created_at,last_login' && !/pw/.test(x.sel)), '관리자가 회원 목록을 읽을 때도 비밀번호 열(pw, pw_hash)은 요청하지 않는다');
  ok(adm.users === 6 && adm.docs === 165 && adm.withC && adm.logs === 1 && adm.grp === 3, '관리자는 예전처럼 전체(회원·문서 본문·기록·그룹)를 받는다: ' + JSON.stringify(adm));
  const w = await mkPage(); await w.goto(BASE + '/'); await w.waitForFunction(() => document.body.classList.contains('app-ready'), null, { timeout: 15000 });
  await login(w, 'u1', 'wrong');
  await w.waitForSelector('#login-error', { state: 'visible', timeout: 8000 });
  ok(/올바르지 않습니다/.test(await w.textContent('#login-error')) && await w.evaluate(() => !currentUser), '비밀번호가 틀리면 안내가 나오고 로그인되지 않는다');
  await w.fill('#login-id', 'u6'); await w.fill('#login-pw', '1234'); await w.click('.login-btn');
  await w.waitForFunction(() => /비활성/.test(document.getElementById('login-error').textContent), null, { timeout: 8000 });
  ok(true, '비활성 계정은 안내가 나온다');
  AUTH_STATE.failures = { 'auth-login': 3 }; await w.evaluate(() => { document.getElementById('login-error').style.display = 'none'; });
  await w.fill('#login-id', 'u1'); await w.fill('#login-pw', '1234'); await w.click('.login-btn');
  await w.waitForFunction(() => /접속이 몰려/.test(document.getElementById('login-error').textContent), null, { timeout: 15000 });
  ok(await w.evaluate(() => !currentUser) && AUTH_STATE.failures['auth-login'] === 0, '서버가 계속 오류를 내면 3번 다시 시도한 뒤 "접속이 몰려" 안내를 보여 주고 로그인하지 않는다');
  await w.click('.login-btn'); await w.waitForSelector('#screen-chat.active', { timeout: 15000 });
  ok(true, '잠시 뒤 다시 누르면 정상으로 로그인된다');
  await w.evaluate(() => window.__reqs.length = 0);
  await w.reload(); await w.waitForSelector('#screen-chat.active', { timeout: 15000 });
  r = await reqs(w);
  ok(AUTH_STATE.calls.some(c => c.name === 'auth-session' && c.as === 'u1') && r.every(x => x.t !== 'chat_logs' && x.t !== 'users'), '새로고침하면 서버(/api/auth-session)로 확인하고 내 자료만 읽어 로그인이 이어진다 (회원 표는 읽지 않음)');
  ok([a, f, s, big, ad, w].every(p => p.errs.length === 0), '페이지 오류 없음' + [a, f, s, big, ad, w].map(p => p.errs.join('|')).filter(Boolean).join(' / '));
  await browser.close(); srv.close();
  console.log('\n통과 ' + pass + ' / 실패 ' + fail); process.exit(fail ? 1 : 0);
})().catch(e => { console.log('시험 중단:', e); process.exit(2); });
