const assert = require('node:assert/strict');
const C = require('./e2e-common');
let pass = 0; const fails = [];
const step = async (name, fn) => { try { await fn(); pass++; console.log('  ok  ' + name); } catch (e) { fails.push(name); console.log('  FAIL ' + name + '\n       ' + String(e.message || e).split('\n').slice(0, 4).join('\n       ')); } };
(async () => {
  await C.start();
  const browser = await C.chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium' });
  // 시드 데이터: 관리자 API로 분류/자료 생성
  const A = (await C.api('library-login', { id: 'admin', pw: 'adminpw' })).json.token;
  const mk = async (name, parentId, visibility) => (await C.api('library-admin', { action: 'category.create', name, parentId, visibility }, A)).json.category;
  const c1 = await mk('교육과정'), c2 = await mk('신입 입문', c1.id), c3 = await mk('1주차', c2.id), c4 = await mk('제품 자료'), c5 = await mk('특별 과정', null, 'restricted');
  const pdf = C.fs.readFileSync(__dirname + '/sample.pdf'), png = C.fs.readFileSync(__dirname + '/sample.png');
  const dPdf = (await C.uploadFile(A, 'sample.pdf', pdf, { categoryId: c3.id, title: '입문 교재' })).doc;
  const dDirect = (await C.uploadFile(A, 'sample.pdf', pdf, { categoryId: c2.id, title: '입문 과정 안내' })).doc;
  const dImg = (await C.uploadFile(A, 'sample.png', png, { categoryId: c4.id, title: '제품 사진' })).doc;
  const haveVid = C.fs.existsSync(__dirname + '/sample.webm');
  if (haveVid) await C.uploadFile(A, 'sample.webm', C.fs.readFileSync(__dirname + '/sample.webm'), { categoryId: c4.id, title: '교육 영상' });
  const dSec = (await C.uploadFile(A, 'sample.pdf', pdf, { categoryId: c5.id, title: '비공개 교재' })).doc;
  await C.api('library-admin', { action: 'access.set', targetType: 'category', targetId: c5.id, visibility: 'restricted', subjects: [{ type: 'user', id: 'u2' }] }, A);

  console.log('[일반 사용자 u1: 모바일 화면]');
  const { ctx, page, errs } = await C.newPage(browser);
  await step('챗봇 로그인 후 하단 메뉴에 자료실이 있고 6칸이 한 줄에 들어간다', async () => {
    await C.chatLogin(page, 'u1', 'pw1');
    const r = await page.evaluate(() => { const b = [...document.querySelectorAll('#screen-chat .bnav button')]; return { n: b.length, labels: b.map(x => x.textContent.trim()), right: Math.max(...b.map(x => x.getBoundingClientRect().right)), w: innerWidth }; });
    assert.deepEqual(r.labels, ['챗봇', '대화이력', '공지', '자료실', '강의실', '마이페이지']);
    assert.ok(r.right <= r.w + 1);
  });
  await step('자료실 진입: 로그인 때 받은 토큰으로 대그룹 카드만 보인다(권한 없는 분류 숨김)', async () => {
    await page.click('#screen-chat .bnav button:has-text("자료실")');
    await page.waitForSelector('#lib-body .lib-card');
    const names = await page.$$eval('#lib-body .lib-card .nm', e => e.map(x => x.textContent));
    assert.deepEqual(names, ['교육과정', '제품 자료']);
    await page.screenshot({ path: C.OUT + '/e2e_lib_root.png' });
  });
  await step('중그룹/소그룹 이동, 위치 표시, 각 단계의 자료 함께 표시, 상위로', async () => {
    await page.click('.lib-card:has-text("교육과정")');
    assert.equal(await page.textContent('#lib-crumb'), '자료실›교육과정');
    await page.click('.lib-row:has-text("신입 입문")');
    const secs = await page.$$eval('#lib-body .lib-sec', e => e.map(x => x.textContent));
    assert.deepEqual(secs, ['분류', '자료']);
    assert.ok((await page.textContent('#lib-body')).includes('입문 과정 안내'));
    await page.click('.lib-row:has-text("1주차")');
    assert.equal(await page.textContent('#lib-crumb'), '자료실›교육과정›신입 입문›1주차');
    await page.screenshot({ path: C.OUT + '/e2e_lib_folder.png' });
    await page.click('#lib-crumb button:has-text("신입 입문")');
    assert.equal(await page.textContent('#lib-crumb'), '자료실›교육과정›신입 입문');
    await page.click('.lib-up'); await page.click('.lib-up');
    assert.equal(await page.textContent('#lib-crumb'), '자료실');
  });
  await step('제목 검색: 권한 있는 자료만, 경로 표시', async () => {
    await page.fill('#lib-q', '교재');
    const rows = await page.$$eval('#lib-body .lib-row .tt', e => e.map(x => x.textContent));
    assert.deepEqual(rows, ['입문 교재']);
    assert.ok((await page.textContent('#lib-body')).includes('교육과정 › 신입 입문 › 1주차'));
    await page.fill('#lib-q', '비공개'); assert.ok((await page.textContent('#lib-body')).includes('일치하는 자료가 없습니다'));
    await page.fill('#lib-q', '');
  });
  await step('PDF 열기: 캔버스에 실제 PDF가 그려진다(붉은 제목 픽셀)', async () => {
    await page.fill('#lib-q', '입문 교재'); await page.click('.lib-row:has-text("입문 교재")');
    await page.waitForFunction(() => { const c = document.querySelector('#lv-pagebox .lv-page canvas'); return c && c.width > 100 && document.getElementById('lv-msg').style.display === 'none'; }, null, { timeout: 15000 });
    await page.waitForTimeout(800);
    const red = await page.evaluate(() => { const c = document.querySelector('#lv-pagebox .lv-page canvas'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] > 150 && d[i + 1] < 60 && d[i + 2] < 60) n++; return n; });
    assert.ok(red > 200, '붉은 제목 픽셀 수: ' + red);
    assert.equal(await page.textContent('#lv-pageno'), '1 / 3');
    await page.screenshot({ path: C.OUT + '/e2e_lib_viewer.png' });
  });
  await step('파일 주소가 화면·링크·새 탭 어디에도 노출되지 않는다', async () => {
    const html = await page.evaluate(() => document.documentElement.outerHTML);
    assert.ok(!/X-Amz|54331|r2\.cloudflarestorage|blob:/.test(html));
    assert.equal(await page.evaluate(() => location.href), C.BASE + '/');
    assert.equal(ctx.pages().length, 1);
    assert.equal(await page.$$eval('#lib-viewer a, #lib-viewer img, #lib-viewer iframe, #lib-viewer embed, #lib-viewer object', e => e.length), 0);
  });
  await step('PDF는 모든 쪽이 아래로 이어지고, 스크롤하면 현재 쪽이 바뀐다', async () => {
    assert.equal(await page.$$eval('#lv-pagebox .lv-page', e => e.length), 3);
    const top = await page.$$eval('#lv-pagebox .lv-page', e => e.map(x => x.offsetTop));
    assert.ok(top[0] < top[1] && top[1] < top[2], '세로로 이어 붙어야 함: ' + top);
    await page.evaluate(t => { document.getElementById('lv-stage').scrollTop = t; }, top[1] - 10);
    await page.waitForFunction(() => document.getElementById('lv-pageno').textContent === '2 / 3', null, { timeout: 5000 });
    await page.evaluate(() => { const s = document.getElementById('lv-stage'); s.scrollTop = s.scrollHeight; });
    await page.waitForFunction(() => document.getElementById('lv-pageno').textContent === '3 / 3', null, { timeout: 5000 });
    await page.waitForFunction(() => !!document.querySelector('#lv-pagebox .lv-page:nth-child(3) canvas'), null, { timeout: 10000 });
  });
  await step('‹ › 버튼은 해당 쪽 위로 이동한다', async () => {
    await page.click('#lv-prev'); assert.equal(await page.textContent('#lv-pageno'), '2 / 3');
    const t2 = await page.$eval('#lv-pagebox .lv-page:nth-child(2)', e => e.offsetTop);
    assert.ok(Math.abs(await page.$eval('#lv-stage', e => e.scrollTop) - (t2 - 10)) < 3);
    await page.click('#lv-prev'); assert.equal(await page.textContent('#lv-pageno'), '1 / 3');
    assert.equal(await page.$eval('#lv-prev', e => e.disabled), true);
    await page.click('#lv-next'); await page.click('#lv-next'); assert.equal(await page.textContent('#lv-pageno'), '3 / 3');
    assert.equal(await page.$eval('#lv-next', e => e.disabled), true);
    await page.click('#lv-prev'); assert.equal(await page.textContent('#lv-pageno'), '2 / 3');
  });
  await step('멀리 떨어진 쪽은 그림을 비워 메모리를 아낀다', async () => {
    await page.click('#lv-prev'); await page.waitForTimeout(600);
    const r = await page.evaluate(() => [...document.querySelectorAll('#lv-pagebox .lv-page')].map(e => !!e.querySelector('canvas')));
    assert.equal(r[0], true, '지금 보는 쪽은 그려져 있어야 함');
    const n = await page.evaluate(() => LIBV.items.filter(i => i.key !== null).length);
    assert.ok(n >= 1 && n <= 3, '그려진 쪽 수: ' + n);
  });
  await step('확대/축소: 버튼', async () => {
    const w0 = await page.$eval('#lv-pagebox .lv-page', e => parseInt(e.style.width));
    await page.click('button[aria-label="확대"]'); await page.waitForTimeout(500);
    assert.equal(await page.textContent('#lv-zoom'), '125%');
    const w1 = await page.$eval('#lv-pagebox .lv-page', e => parseInt(e.style.width)); assert.ok(w1 > w0 * 1.2, w0 + ' → ' + w1);
    await page.click('button[aria-label="축소"]'); await page.click('button[aria-label="축소"]'); await page.waitForTimeout(500);
    assert.equal(await page.textContent('#lv-zoom'), '75%');
    await page.click('button[aria-label="확대"]'); await page.waitForTimeout(400);
    assert.equal(await page.textContent('#lv-zoom'), '100%');
  });
  await step('컴퓨터: Ctrl+휠은 확대/축소, 그냥 휠은 스크롤', async () => {
    await page.mouse.move(200, 400);
    const st0 = await page.$eval('#lv-stage', e => e.scrollTop), z0 = await page.evaluate(() => LIBV.zoom);
    await page.mouse.wheel(0, 300); await page.waitForTimeout(300);
    assert.ok(await page.$eval('#lv-stage', e => e.scrollTop) > st0, '그냥 휠은 아래로 스크롤');
    assert.equal(await page.evaluate(() => LIBV.zoom), z0, '그냥 휠은 배율을 바꾸지 않음');
    await page.keyboard.down('Control');
    for (let i = 0; i < 3; i++) { await page.mouse.wheel(0, -100); await page.waitForTimeout(30); }
    await page.keyboard.up('Control'); await page.waitForTimeout(600);
    const z1 = await page.evaluate(() => LIBV.zoom); assert.ok(z1 > z0 * 1.1, 'Ctrl+휠(위로) 확대: ' + z0 + ' → ' + z1);
    assert.equal(await page.textContent('#lv-zoom'), Math.round(z1 * 100) + '%');
    await page.keyboard.down('Control');
    for (let i = 0; i < 3; i++) { await page.mouse.wheel(0, 100); await page.waitForTimeout(30); }
    await page.keyboard.up('Control'); await page.waitForTimeout(600);
    const z2 = await page.evaluate(() => LIBV.zoom); assert.ok(z2 < z1 * 0.9, 'Ctrl+휠(아래로) 축소: ' + z1 + ' → ' + z2);
    assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('lv-pagebox')).transform), 'none');
    await page.evaluate(() => libZoomSet(1)); await page.waitForTimeout(400);
  });
  await step('두 손가락 핀치로 확대된다', async () => {
    const cdp = await ctx.newCDPSession(page);
    const z0 = await page.evaluate(() => LIBV.zoom);
    const pt = (x, y, id) => ({ x, y, id });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [pt(150, 400, 1), pt(240, 400, 2)] });
    for (let i = 1; i <= 6; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [pt(150 - i * 15, 400, 1), pt(240 + i * 15, 400, 2)] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(700);
    const z1 = await page.evaluate(() => LIBV.zoom); assert.ok(z1 > z0 * 1.5, z0 + ' → ' + z1);
  });
  await step('우클릭·드래그·선택·복사 차단, Ctrl+S / Ctrl+P 차단', async () => {
    const r = await page.evaluate(() => { const v = document.getElementById('lib-viewer'); return ['contextmenu', 'dragstart', 'selectstart', 'copy'].map(t => { const e = new Event(t, { bubbles: true, cancelable: true }); v.dispatchEvent(e); return e.defaultPrevented; }); });
    assert.deepEqual(r, [true, true, true, true]);
    for (const k of ['Control+s', 'Control+p', 'Meta+s']) {
      await page.keyboard.press(k);
      assert.ok((await page.textContent('#toast')).includes('저장하거나 인쇄할 수 없습니다'), k);
    }
    assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('lib-viewer')).userSelect), 'none');
  });
  await step('인쇄 화면에서는 내용이 숨겨지고 안내만 나온다', async () => {
    await page.emulateMedia({ media: 'print' });
    const r = await page.evaluate(() => ({ body: [...document.body.children].every(e => getComputedStyle(e).display === 'none' || e.tagName === 'SCRIPT'), after: getComputedStyle(document.body, '::after').content }));
    await page.emulateMedia({ media: 'screen' });
    assert.ok(r.body); assert.ok(r.after.includes('인쇄할 수 없습니다'));
  });
  await step('닫으면 메모리 정리 + 화면 복귀', async () => {
    await page.click('button[aria-label="닫기"]');
    const r = await page.evaluate(() => ({ hidden: document.getElementById('lib-viewer').hidden, pdf: LIBV.pdf, bm: LIBV.bitmap, cls: document.documentElement.classList.contains('lib-open'), ov: document.body.style.overflow }));
    assert.deepEqual(r, { hidden: true, pdf: null, bm: null, cls: false, ov: '' });
  });
  await step('이미지 열기: 캔버스에 그려지고 쪽 이동 버튼은 숨겨진다', async () => {
    await page.fill('#lib-q', '제품 사진'); await page.click('.lib-row:has-text("제품 사진")');
    await page.waitForFunction(() => document.getElementById('lv-msg').style.display === 'none' && (document.querySelector('#lv-pagebox .lv-page canvas')||{}).width > 100, null, { timeout: 10000 });
    const colored = await page.evaluate(() => { const c = document.querySelector('#lv-pagebox .lv-page canvas'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 0 && (d[i] > 150 || d[i + 2] > 150)) n++; return n; });
    assert.ok(colored > 1000);
    assert.equal(await page.$eval('#lv-pager', e => e.style.display), 'none');
    await page.screenshot({ path: C.OUT + '/e2e_lib_image.png' });
    await page.click('button[aria-label="닫기"]');
  });
  if (haveVid) {
    await step('영상 열기: 재생기에 다운로드·화면속화면·전체화면이 없고 열람자 이름이 겹쳐 표시된다', async () => {
      await page.fill('#lib-q', '교육 영상'); await page.click('.lib-row:has-text("교육 영상")');
      await page.waitForFunction(() => { const v = document.getElementById('lv-vplayer'); return v && v.readyState >= 1 && v.duration > 1; }, null, { timeout: 20000 });
      const r = await page.evaluate(() => { const v = document.getElementById('lv-vplayer'); return { cl: v.getAttribute('controlsList'), pip: v.disablePictureInPicture, controls: v.controls, pager: getComputedStyle(document.getElementById('lv-pager')).display, zoom: getComputedStyle(document.getElementById('lv-zoomgrp')).display, wm: [...document.querySelectorAll('#lv-wmbox span')].map(x => x.textContent), kind: LIBV.kind, msg: document.getElementById('lv-msg').style.display }; });
      assert.ok(r.cl.includes('nodownload') && r.cl.includes('nofullscreen'), r.cl); assert.equal(r.pip, true); assert.equal(r.controls, true);
      assert.equal(r.pager, 'none'); assert.equal(r.zoom, 'none'); assert.equal(r.kind, 'video'); assert.equal(r.msg, 'none');
      assert.equal(r.wm.length, 3); assert.ok(r.wm.every(t => t.includes('(u1)')), JSON.stringify(r.wm));
      await page.evaluate(() => { const v = document.getElementById('lv-vplayer'); v.muted = true; return v.play(); });
      await page.waitForFunction(() => document.getElementById('lv-vplayer').currentTime > 0.2, null, { timeout: 8000 });
      await page.screenshot({ path: C.OUT + '/e2e_lib_video.png' });
    });
    await step('영상: 휠·Ctrl+휠이 쪽 확대를 건드리지 않는다', async () => {
      await page.mouse.move(200, 400);
      const z0 = await page.evaluate(() => LIBV.zoom);
      await page.keyboard.down('Control'); await page.mouse.wheel(0, -100); await page.keyboard.up('Control'); await page.waitForTimeout(400);
      assert.equal(await page.evaluate(() => LIBV.zoom), z0);
    });
    await step('영상: 임시 주소가 만료돼도 새 주소를 받아 보던 자리부터 이어서 재생한다', async () => {
      await page.evaluate(() => { const v = document.getElementById('lv-vplayer'); v.pause(); v.currentTime = 1; });
      await page.waitForFunction(() => Math.abs(document.getElementById('lv-vplayer').currentTime - 1) < 0.2, null, { timeout: 5000 });
      await page.evaluate(() => { window.__old = document.getElementById('lv-vplayer').src; document.getElementById('lv-vplayer').src = window.__old + '&broken=1'; });   // 서명이 어긋난 주소 = 만료와 같은 실패
      await page.waitForFunction(() => { const v = document.getElementById('lv-vplayer'); return v.src && !v.src.includes('broken=1') && v.readyState >= 1; }, null, { timeout: 15000 });
      const t = await page.evaluate(() => document.getElementById('lv-vplayer').currentTime); assert.ok(t >= 0.8, '이어서 재생 위치: ' + t);
      assert.equal(await page.evaluate(() => document.getElementById('lv-msg').style.display), 'none');
    });
    await step('영상: 닫으면 받기가 중단되고 정리된다', async () => {
      await page.click('button[aria-label="닫기"]');
      const r = await page.evaluate(() => ({ src: document.getElementById('lv-vplayer').getAttribute('src'), disp: document.getElementById('lv-video').style.display, wm: document.getElementById('lv-wmbox').children.length, v: LIBV.video, hidden: document.getElementById('lib-viewer').hidden }));
      assert.deepEqual(r, { src: null, disp: 'none', wm: 0, v: null, hidden: true });
    });
  }
  await step('권한 없는 자료의 열람 주소 직접 요청은 서버가 거부', async () => {
    const r = await page.evaluate(async id => { try { await libApi('library-url', { docId: id }); return 'ok'; } catch (e) { return e.status; } }, dSec.id);
    assert.equal(r, 404);
  });
  await step('로그아웃하면 자료실 상태와 토큰이 지워진다', async () => {
    await page.evaluate(() => doLogout());
    const r = await page.evaluate(() => ({ t: libToken, d: libData, p: libPath.length }));
    assert.deepEqual(r, { t: null, d: null, p: 0 });
  });
  await step('콘솔/페이지 오류 없음', async () => assert.deepEqual(errs, []));
  await ctx.close();

  console.log('[일반 사용자 u2: 지정된 사람만 보이는 분류]');
  const u2 = await C.newPage(browser);
  await step('u2는 특별 과정(지정됨)을 보고 열 수 있다', async () => {
    await C.chatLogin(u2.page, 'u2', 'pw2');
    await u2.page.click('#screen-chat .bnav button:has-text("자료실")'); await u2.page.waitForSelector('#lib-body .lib-card');
    const names = await u2.page.$$eval('#lib-body .lib-card .nm', e => e.map(x => x.textContent));
    assert.deepEqual(names, ['교육과정', '제품 자료', '특별 과정']);
    await u2.page.click('.lib-card:has-text("특별 과정")'); await u2.page.click('.lib-row:has-text("비공개 교재")');
    await u2.page.waitForFunction(() => document.getElementById('lv-msg').style.display === 'none' && (document.querySelector('#lv-pagebox .lv-page canvas')||{}).width > 100, null, { timeout: 15000 });
  });
  await step('토큰이 없을 때(서버 미설정 등) 안내와 로그아웃 버튼', async () => {
    await u2.page.click('button[aria-label="닫기"]');
    await u2.page.evaluate(() => { libToken = null; libLoginP = null; libLoginMsg = '자료실 기능이 아직 설정되지 않았습니다.'; });
    await u2.page.evaluate(() => renderLibrary(true));
    assert.ok((await u2.page.textContent('#lib-body')).includes('자료실 기능이 아직 설정되지 않았습니다.'));
  });
  await step('u2 콘솔 오류 없음', async () => assert.deepEqual(u2.errs, []));
  await u2.ctx.close();

  console.log('\n통과 ' + pass + ' / 실패 ' + fails.length);
  if (fails.length) console.log('실패 목록:\n - ' + fails.join('\n - '));
  await browser.close(); await C.stop(); process.exit(fails.length ? 1 : 0);
})().catch(e => { console.error('테스트 중단:', e); process.exit(2); });
