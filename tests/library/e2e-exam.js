// 교육과정 2단계(시험·수료증) 브라우저 시험: 관리자가 시험 필수 과정과 문제를 만들고 → 수강자가 학습·시험(불합격→재응시→합격)·수료증 → 관리자가 현황·수료증 확인
// 실행: ./reset-db.sh && node e2e-exam.js
const assert = require('node:assert/strict');
const C = require('./e2e-common');
let pass = 0; const fails = [];
const step = async (name, fn) => { try { await fn(); pass++; console.log('  ok  ' + name); } catch (e) { fails.push(name); console.log('  FAIL ' + name + '\n       ' + String(e.message || e).split('\n').slice(0, 5).join('\n       ')); } };
(async () => {
  await C.start();
  const browser = await C.chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium' });

  console.log('[관리자: 시험 필수 과정 만들기]');
  const adminP = await C.newPage(browser, { viewport: { width: 1200, height: 900 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 });
  const ap = adminP.page; ap.on('dialog', d => d.accept());
  await step('과정 만들기: 시험 필수·합격 점수·응시 횟수·발급 기관을 정한다', async () => {
    await C.chatLogin(ap, 'admin', 'adminpw'); await ap.click('#sb-course'); await ap.waitForSelector('#ca-body .la-empty');
    await ap.click('#ca-body button:has-text("새 교육과정")');
    await ap.fill('#cae-name', '직장 내 괴롭힘 예방'); await ap.selectOption('#cae-kind', 'law'); await ap.fill('#cae-hours', '2');
    assert.equal(await ap.isVisible('#cae-pass'), false, '시험 필수를 켜기 전에는 합격 점수 칸이 숨겨져 있다');
    await ap.check('#cae-exam'); await ap.fill('#cae-pass', '60'); await ap.fill('#cae-tries', '2'); await ap.fill('#cae-issuer', '쿠쿠 교육팀');
    await ap.click('#modal-ca-course .btn-primary'); await ap.waitForSelector('#ca-tabs');
    assert.ok((await ap.textContent('#ca-body')).includes('시험 필수(합격 60점, 최대 2회)'));
  });
  await step('PDF 올리고 최소 열람 시간을 3초로', async () => {
    await ap.setInputFiles('#ca-file', [C.__dirname + '/sample.pdf']); await ap.click('#ca-upbtn');
    await ap.waitForFunction(() => document.querySelectorAll('#ca-tabbody .la-doc').length === 1, null, { timeout: 15000 });
    await ap.locator('#ca-tabbody .la-doc button:has-text("최소시간")').click();
    await ap.fill('#lat-input', '3'); await ap.click('#modal-la-text .btn-primary');
    await ap.waitForFunction(() => document.querySelector('#ca-tabbody').textContent.includes('최소 3초'));
  });
  await step('문제가 없으면 공개할 수 없다(오류 안내)', async () => {
    await ap.click('#ca-body button:has-text("공개하기")');
    await ap.waitForFunction(() => document.querySelector('#toast') && document.querySelector('#toast').textContent.includes('문제가 1개 이상'));
  });
  await step('시험 탭: 문제 2개 추가(보기 4개·정답 A / 참·거짓·정답 거짓), 순서·표시 확인', async () => {
    await ap.click('#ca-tabs button:has-text("시험")');
    await ap.click('#ca-tabbody button:has-text("문제 추가")');
    await ap.fill('#caq-text', '다음 중 직장 내 괴롭힘에 해당하는 것은?');
    const ch = ap.locator('#caq-choices .caq-ch'); await ch.nth(0).fill('A 업무와 무관한 폭언'); await ch.nth(1).fill('B 정당한 업무 지시'); await ch.nth(2).fill('C 정기 면담'); await ch.nth(3).fill('D 교육 참석 안내');
    await ap.click('#modal-ca-q .btn-primary'); await ap.waitForFunction(() => document.querySelectorAll('#ca-tabbody .la-doc').length === 1);
    await ap.click('#ca-tabbody button:has-text("문제 추가")');
    await ap.fill('#caq-text', '괴롭힘 피해 신고자에게 불이익을 줄 수 있다.');
    await ap.locator('#caq-choices .caq-ch').nth(0).fill('참'); await ap.locator('#caq-choices .caq-ch').nth(1).fill('거짓');
    await ap.locator('#caq-choices input[type=radio][value="1"]').check(); await ap.fill('#caq-points', '1');
    await ap.click('#modal-ca-q .btn-primary'); await ap.waitForFunction(() => document.querySelectorAll('#ca-tabbody .la-doc').length === 2);
    const t = await ap.textContent('#ca-tabbody'); assert.ok(t.includes('✔ 1) A 업무와 무관한 폭언') && t.includes('✔ 2) 거짓') && t.includes('총 배점 2점'), t.slice(0, 400));
    await ap.screenshot({ path: C.OUT + '/e2e_exam_admin_questions.png' });
  });
  await step('공개 → 그룹(설치법인) 배정', async () => {
    await ap.click('#ca-body button:has-text("공개하기")'); await ap.waitForFunction(() => document.querySelector('#ca-body').textContent.includes('공개(수강 가능)'));
    await ap.click('#ca-tabs button:has-text("배정")'); await ap.check('.ca-pick label:has-text("설치법인") input'); await ap.click('#ca-tabbody button:has-text("배정하기")');
    await ap.waitForSelector('.ca-tbl');
    const t = await ap.textContent('.ca-tbl'); assert.ok(t.includes('김현장') && t.includes('시험') && t.includes('수료번호'), '시험 필수 과정은 현황 표에 시험·수료번호 열이 있다');
  });

  console.log('\n[수강자 u1: 학습 → 시험 → 수료증]');
  const { ctx, page, errs } = await C.newPage(browser);
  page.on('dialog', d => d.accept());
  const examResponses = [];
  page.on('response', async r => { if (r.url().endsWith('/api/course') && r.request().postData() && /course\.(exam|submit)/.test(r.request().postData())) { try { examResponses.push(await r.text()); } catch (e) {} } });
  await step('학습 전: 시험 행이 잠겨 있다 ("모든 학습 항목을 마치면…")', async () => {
    await C.chatLogin(page, 'u1', 'pw1'); await page.click('#screen-chat .bnav button:has-text("강의실")'); await page.waitForSelector('.crs-card');
    await page.click('.crs-card'); await page.waitForSelector('.crs-item');
    const t = await page.textContent('#crs-body');
    assert.ok(t.includes('시험 보기') && t.includes('모든 학습 항목을 마치면 볼 수 있어요') && t.includes('합격 60점 이상'));
    assert.equal(await page.locator('.crs-item:has-text("시험 보기")').isDisabled(), true);
  });
  await step('PDF를 끝까지 넘기고 3초 이상 열었다 닫으면 "시험 대기"', async () => {
    await page.click('.crs-item:has-text("sample")'); await page.waitForSelector('#lv-pagebox canvas', { timeout: 15000 });
    await page.evaluate(() => { const st = document.getElementById('lv-stage'); st.scrollTop = st.scrollHeight; st.dispatchEvent(new Event('scroll')); });
    await page.waitForTimeout(4500);
    await page.click('#lib-viewer button[aria-label="닫기"]');
    await page.waitForFunction(() => document.querySelector('#crs-body').textContent.includes('학습을 모두 마쳤습니다'), null, { timeout: 15000 });
    assert.ok(!(await page.textContent('#crs-body')).includes('수료했습니다'));
    assert.equal(await page.locator('.crs-item:has-text("시험 보기")').isEnabled(), true);
    await page.screenshot({ path: C.OUT + '/e2e_exam_pending.png' });
  });
  await step('시험 화면: 문제와 보기만 보이고, 서버 응답에 정답 정보가 없다', async () => {
    await page.click('.crs-item:has-text("시험 보기")'); await page.waitForSelector('#crs-exam-body .ex-q');
    assert.equal((await page.$$('#crs-exam-body .ex-q')).length, 2);
    const raw = examResponses.join('');
    assert.ok(raw.includes('직장 내 괴롭힘에 해당하는') && !/answer/i.test(raw), '응답에 answer 관련 값이 없다');
    await page.screenshot({ path: C.OUT + '/e2e_exam_questions.png' });
    const ov = await page.evaluate(() => document.getElementById('crs-exam-body').scrollWidth <= document.getElementById('crs-exam-body').clientWidth + 1);
    assert.ok(ov, '가로로 넘치지 않는다');
  });
  await step('틀린 답으로 제출 → 불합격(점수·횟수만 안내) → 다시 응시', async () => {
    const pick = async (q, text) => { await page.locator('#crs-exam-body .ex-q', { hasText: q }).locator('label', { hasText: text }).locator('input').check(); };
    await pick('직장 내 괴롭힘에 해당하는', 'B 정당한 업무 지시'); await pick('불이익', '참');
    await page.click('#crs-exam-body button:has-text("제출하기")');
    await page.waitForSelector('.ex-res.fail');
    const t = await page.textContent('#crs-exam-body');
    assert.ok(t.includes('0점') && t.includes('불합격') && t.includes('2문제 중 0문제 정답') && t.includes('응시 1/2회') && t.includes('남은 응시 횟수는 1회'), t);
    assert.ok(!t.includes('A 업무와 무관한 폭언'), '결과 화면에 정답이 나오지 않는다');
    await page.screenshot({ path: C.OUT + '/e2e_exam_fail.png' });
    await page.click('#crs-exam-body button:has-text("다시 응시")'); await page.waitForSelector('#crs-exam-body .ex-q');
    assert.ok((await page.textContent('#crs-exam-body')).includes('이번이 2번째 응시'));
  });
  await step('맞는 답으로 제출 → 합격·수료 처리·수료번호', async () => {
    const pick = async (q, text) => { await page.locator('#crs-exam-body .ex-q', { hasText: q }).locator('label', { hasText: text }).locator('input').check(); };
    await pick('직장 내 괴롭힘에 해당하는', 'A 업무와 무관한 폭언'); await pick('불이익', '거짓');
    await page.click('#crs-exam-body button:has-text("제출하기")'); await page.waitForSelector('.ex-res.pass');
    const t = await page.textContent('#crs-exam-body');
    assert.ok(t.includes('100점') && t.includes('합격') && /수료번호 CK-\d{4}-\d{6}/.test(t), t);
    await page.screenshot({ path: C.OUT + '/e2e_exam_pass.png' });
  });
  await step('"수료증 보기" → 이름·소속·과정·시간·발급 기관·수료번호, 가로로 넘치지 않는다', async () => {
    await page.click('#crs-exam-body button:has-text("수료증 보기")'); await page.waitForSelector('#crs-cert:not([hidden]) .cert-page');
    const t = await page.textContent('#crs-cert-body');
    assert.ok(t.includes('수 료 증') && t.includes('김현장') && t.includes('설치') && t.includes('직장 내 괴롭힘 예방') && t.includes('2시간') && t.includes('쿠쿠 교육팀') && /제 CK-\d{4}-\d{6} 호/.test(t), t);
    assert.equal(await page.isVisible('#crs-cert-re'), false, '수강자에게는 재발급 버튼이 없다');
    const ok = await page.evaluate(() => { const b = document.querySelector('#crs-cert .crs-ov-body'); return b.scrollWidth <= b.clientWidth + 1; });
    assert.ok(ok, '모바일에서 가로로 넘치지 않는다');
    await page.screenshot({ path: C.OUT + '/e2e_cert_mobile.png' });
  });
  await step('인쇄 미리보기: 수료증만 나오고 나머지 화면은 숨겨진다', async () => {
    await page.emulateMedia({ media: 'print' });
    await page.evaluate(() => document.documentElement.classList.add('cert-print'));
    const r = await page.evaluate(() => ({ screen: getComputedStyle(document.getElementById('screen-course')).display, cert: getComputedStyle(document.querySelector('.cert-page')).display, bar: getComputedStyle(document.querySelector('#crs-cert .crs-ov-bar')).display }));
    assert.equal(r.screen, 'none'); assert.notEqual(r.cert, 'none'); assert.equal(r.bar, 'none', '인쇄에는 버튼 줄이 빠진다');
    await page.evaluate(() => document.documentElement.classList.remove('cert-print')); await page.emulateMedia({ media: 'screen' });
  });
  await step('닫고 과정 화면에서도 "수료 · 시험 합격 · 수료증 보기"가 보인다', async () => {
    await page.click('#crs-cert button:has-text("닫기")');
    await page.waitForSelector('.crs-ok:has-text("수료했습니다")');
    const t = await page.textContent('#crs-body'); assert.ok(t.includes('시험 합격') && t.includes('100점') && t.includes('수료증 보기') && t.includes('수료번호 CK-'));
    await page.click('.lib-up:has-text("내 강의실")'); await page.waitForSelector('.crs-card');
    assert.ok((await page.textContent('#crs-body')).includes('수료'));
  });

  console.log('\n[관리자: 현황·수료증]');
  await step('이수 현황에 시험 점수·응시 횟수·수료번호가 나오고, 수료증을 열어 재발급할 수 있다', async () => {
    await C.shim.pool.query("update users set dept='본사' where id='u1'");
    await ap.click('#sb-course'); await ap.waitForSelector('#ca-body .la-cat'); await ap.click('#ca-body .la-cat'); await ap.click('#ca-tabs button:has-text("이수 현황")'); await ap.waitForSelector('.ca-tbl');
    const row = (await ap.$$eval('.ca-tbl tbody tr', r => r.map(x => x.textContent))).find(x => x.includes('김현장'));
    assert.ok(row.includes('수료') && row.includes('100점') && row.includes('2회') && /CK-\d{4}-\d{6}/.test(row), row);
    await ap.locator('.ca-tbl tr:has-text("김현장") button:has-text("수료증")').click(); await ap.waitForSelector('#crs-cert:not([hidden]) .cert-page');
    assert.ok((await ap.textContent('#crs-cert-body')).includes('설치'));
    assert.equal(await ap.isVisible('#crs-cert-re'), true);
    await ap.click('#crs-cert-re'); await ap.waitForFunction(() => document.getElementById('crs-cert-body').textContent.includes('본사'));
    await ap.screenshot({ path: C.OUT + '/e2e_cert_admin.png' });
    await ap.click('#crs-cert button:has-text("닫기")');
  });
  await step('CSV에 시험 최고점·응시 횟수·수료번호가 들어간다', async () => {
    const [dl] = await Promise.all([ap.waitForEvent('download'), ap.click('button:has-text("엑셀(CSV)")')]);
    const text = C.fs.readFileSync(await dl.path(), 'utf8');
    assert.ok(text.includes('시험 최고점') && text.includes('수료번호') && /김현장.*수료.*100.*2.*CK-\d{4}-\d{6}/s.test(text), text);
  });
  await C.shim.pool.query("update users set dept='설치' where id='u1'");   // 시험 중 바꾼 소속을 되돌린다
  await step('화면 오류 없음', async () => { assert.deepEqual([...errs, ...adminP.errs], []); });

  console.log('\n통과 ' + pass + ' / 실패 ' + fails.length);
  if (fails.length) console.log('실패 목록:\n - ' + fails.join('\n - '));
  await browser.close(); await C.stop();
  process.exit(fails.length ? 1 : 0);
})().catch(e => { console.error('테스트 중단:', e); process.exit(2); });
