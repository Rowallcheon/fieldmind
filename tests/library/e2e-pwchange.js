// 첫 비밀번호(이름) 강제 변경 브라우저 시험: 로그인 직후 창, 새로고침 복원, 이름 금지, 로그아웃, 기존 회원 무영향
const assert = require('node:assert/strict');
const C = require('./e2e-common');
let pass = 0; const fails = [];
const step = async (name, fn) => { try { await fn(); pass++; console.log('  ok  ' + name); } catch (e) { fails.push(name); console.log('  FAIL ' + name + '\n       ' + String(e.message || e).split('\n').slice(0, 4).join('\n       ')); } };
const vis = (page, sel) => page.evaluate(s => { const e = document.querySelector(s); return !!e && !e.hidden && getComputedStyle(e).display !== 'none'; }, sel);
(async () => {
  await C.start();
  const browser = await C.chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium' });
  const A = (await C.api('library-login', { id: 'admin', pw: 'adminpw' })).json.token;
  const made = await C.api('user-admin', { op: 'create', users: [{ id: 'inst1', pw: '박설치', name: '박설치', dept: '설치법인' }, { id: 'inst2', pw: '최설치', name: '최설치', dept: '설치법인' }] }, A);
  assert.equal(made.status, 200, JSON.stringify(made.json));

  console.log('[처음 비밀번호로 로그인]');
  const { page, errs } = await C.newPage(browser);
  const fill = async (cur, n1, n2) => { await page.evaluate(() => { document.getElementById('pwf-err').style.display = 'none'; }); if (cur != null) await page.fill('#pwf-cur', cur); await page.fill('#pwf-new', n1); await page.fill('#pwf-new2', n2); await page.click('#pwf-ok'); };
  const err = async () => { await page.waitForFunction(() => document.getElementById('pwf-err').style.display === 'block' && document.getElementById('pwf-err').textContent, null, { timeout: 5000 }); return page.textContent('#pwf-err'); };
  await step('이름과 같은 비밀번호로 로그인하면 닫을 수 없는 변경 창이 뜨고, 챗봇 화면으로 넘어가지 못한다', async () => {
    await page.goto(C.BASE + '/'); await page.waitForTimeout(700);
    await page.fill('#login-id', 'inst1'); await page.fill('#login-pw', '박설치'); await page.click('.login-btn');
    await page.waitForSelector('#pwf:not([hidden])', { timeout: 8000 });
    assert.ok(!(await vis(page, '#pwf-cur-row')), '방금 입력한 비밀번호를 알고 있으므로 현재 비밀번호 칸은 숨김');
    assert.ok(!(await page.evaluate(() => document.getElementById('screen-chat').classList.contains('active'))));
    await page.keyboard.press('Escape'); await page.mouse.click(5, 5);
    assert.ok(await vis(page, '#pwf'), '바깥을 눌러도 닫히지 않음');
    await page.screenshot({ path: C.OUT + '/e2e_pwchange.png' });
  });
  await step('4자 미만 · 이름과 같은 값 · 확인 불일치는 각각 안내 문구로 막는다', async () => {
    await fill(null, 'abc', 'abc'); assert.match(await err(), /4자 이상/);
    await fill(null, '박설치', '박설치'); assert.match(await err(), /이름과 같게/);
    await fill(null, ' 박 설치 ', ' 박 설치 '); assert.match(await err(), /이름과 같게/);
    await fill(null, 'Newpass#1', 'Newpass#2'); assert.match(await err(), /일치하지/);
    assert.ok(await vis(page, '#pwf'));
  });
  await step('새 비밀번호로 바꾸면 창이 닫히고 챗봇 화면으로 들어간다', async () => {
    await fill(null, 'Newpass#1', 'Newpass#1');
    await page.waitForSelector('#screen-chat.active', { timeout: 8000 });
    assert.ok(!(await vis(page, '#pwf')));
    const q = await C.shim.pool.query("select must_change_pw from users where id='inst1'");
    assert.equal(q.rows[0].must_change_pw, false);
  });
  await step('다시 로그인: 예전 비밀번호는 실패, 새 비밀번호는 창 없이 바로 입장', async () => {
    await page.evaluate(() => doLogout());
    await page.waitForSelector('#screen-login.active');
    await page.fill('#login-id', 'inst1'); await page.fill('#login-pw', '박설치'); await page.click('.login-btn');
    await page.waitForSelector('#login-error', { state: 'visible' });
    assert.ok(!(await vis(page, '#pwf')));
    await page.fill('#login-pw', 'Newpass#1'); await page.click('.login-btn');
    await page.waitForSelector('#screen-chat.active', { timeout: 8000 });
    assert.ok(!(await vis(page, '#pwf')));
  });

  console.log('[새로고침·로그아웃·기존 회원]');
  await step('로그인해 둔 회원이 사용 중 "이름으로 되돌려진" 경우: 다음 요청에서 같은 창이 뜬다', async () => {
    await page.evaluate(() => doLogout());
    await page.waitForSelector('#screen-login.active');
    await page.fill('#login-id', 'inst2'); await page.fill('#login-pw', '최설치'); await page.click('.login-btn');
    await page.waitForSelector('#pwf:not([hidden])');
    await page.reload(); await page.waitForTimeout(800);   // 바꾸기 전에는 로그인 정보를 보관하지 않으므로 로그인 화면으로 돌아간다
    assert.ok(!(await vis(page, '#pwf')) && await vis(page, '#screen-login'));
    await page.fill('#login-id', 'inst2'); await page.fill('#login-pw', '최설치'); await page.click('.login-btn');
    await page.waitForSelector('#pwf:not([hidden])');
    await fill(null, 'Another#55', 'Another#55');
    await page.waitForSelector('#screen-chat.active', { timeout: 8000 });
    await C.shim.pool.query("update users set must_change_pw=true where id='inst2'");   // 관리자가 되돌려 놓음
    await page.click('#screen-chat .bnav button:has-text("자료실")');
    await page.waitForSelector('#pwf:not([hidden])', { timeout: 8000 });
    assert.ok(await vis(page, '#pwf-cur-row'), '이때는 현재 비밀번호를 다시 받는다');
    await fill('wrong-pw', 'Third#7777', 'Third#7777'); assert.match(await err(), /현재 비밀번호가 올바르지/);
  });
  await step('새로고침(로그인 복원)해도 바꾸기 전에는 넘어가지 못하고, 바꾸면 입장', async () => {
    await page.reload(); await page.waitForTimeout(800);
    await page.waitForSelector('#pwf:not([hidden])', { timeout: 8000 });
    assert.ok(await vis(page, '#pwf-cur-row'));
    assert.ok(!(await page.evaluate(() => document.getElementById('screen-chat').classList.contains('active'))));
    await fill('Another#55', 'Third#7777', 'Third#7777');
    await page.waitForSelector('#screen-chat.active', { timeout: 8000 });
    assert.equal((await C.shim.pool.query("select must_change_pw from users where id='inst2'")).rows[0].must_change_pw, false);
  });
  await step('"로그아웃" 버튼을 누르면 로그인 화면으로 돌아가고 로그인 정보가 남지 않는다', async () => {
    await C.shim.pool.query("update users set must_change_pw=true where id='inst2'");
    await page.reload(); await page.waitForTimeout(800);
    await page.waitForSelector('#pwf:not([hidden])', { timeout: 8000 });
    await page.click('#pwf-out');
    await page.waitForSelector('#pwf', { state: 'hidden' });
    assert.ok(await vis(page, '#screen-login'));
    assert.ok(!(await page.evaluate(() => document.getElementById('screen-chat').classList.contains('active'))));
    assert.equal(await page.evaluate(() => sessionStorage.getItem('pg_session')), null);
    await page.reload(); await page.waitForTimeout(800);
    assert.ok(await vis(page, '#screen-login') && !(await vis(page, '#pwf')), '다시 열어도 로그인 화면');
  });
  await step('기존 회원 u1 은 창 없이 바로 입장한다', async () => {
    await page.fill('#login-id', 'u1'); await page.fill('#login-pw', 'pw1'); await page.click('.login-btn');
    await page.waitForSelector('#screen-chat.active', { timeout: 8000 });
    assert.ok(!(await vis(page, '#pwf')));
  });
  await step('화면 오류 없음', async () => assert.deepEqual(errs, []));

  console.log('\n통과 ' + pass + ' / 실패 ' + fails.length);
  if (fails.length) console.log('실패 목록:\n - ' + fails.join('\n - '));
  await browser.close(); await C.stop();
  process.exit(fails.length ? 1 : 0);
})().catch(e => { console.error('테스트 중단:', e); process.exit(2); });
