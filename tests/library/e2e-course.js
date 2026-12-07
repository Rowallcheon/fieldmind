// 교육과정(나의 강의실) 브라우저 시험: 관리자가 화면에서 과정을 만들고 영상·PDF를 올려 배정 → 수강자가 모바일에서 학습·수료
// 실행: ./reset-db.sh && node e2e-course.js   (영상 샘플을 만들려면 ffmpeg 필요)
const assert = require('node:assert/strict');
const { execFileSync } = require('child_process');
const C = require('./e2e-common');
let pass = 0; const fails = [];
const step = async (name, fn) => { try { await fn(); pass++; console.log('  ok  ' + name); } catch (e) { fails.push(name); console.log('  FAIL ' + name + '\n       ' + String(e.message || e).split('\n').slice(0, 5).join('\n       ')); } };
const VID = C.OUT + '/course12.webm', AUDIO = C.OUT + '/audio-only.webm';
(async () => {
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=12:size=320x240:rate=15', '-c:v', 'libvpx', '-b:v', '100k', VID]);
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-c:a', 'libopus', AUDIO]);   // 화면 없이 소리만 있는 영상
  await C.start();
  const browser = await C.chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium', args: ['--autoplay-policy=no-user-gesture-required'] });

  console.log('[관리자: 교육과정 관리 화면]');
  const adminP = await C.newPage(browser, { viewport: { width: 1200, height: 900 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 });
  const ap = adminP.page;
  await step('관리자 사이드바에 "교육과정 관리"가 있고, 처음에는 비어 있다', async () => {
    await C.chatLogin(ap, 'admin', 'adminpw');
    await ap.click('#sb-course');
    await ap.waitForSelector('#ca-body .la-empty');
    assert.ok((await ap.textContent('#ca-body')).includes('아직 만든 교육과정이 없습니다'));
  });
  await step('새 교육과정 만들기 → 상세(구성 탭)로 이동', async () => {
    await ap.click('#ca-body button:has-text("새 교육과정")');
    await ap.fill('#cae-name', '개인정보보호 교육'); await ap.fill('#cae-desc', '법정교육 연 1회'); await ap.selectOption('#cae-kind', 'law');
    await ap.click('#modal-ca-course .btn-primary');
    await ap.waitForSelector('#ca-tabs');
    assert.ok((await ap.textContent('#ca-body')).includes('개인정보보호 교육'));
    assert.ok((await ap.textContent('#ca-body')).includes('아직 영상·자료가 없습니다'));
  });
  await step('영상(길이 자동 읽기)과 PDF를 함께 올리면 구성에 나타난다', async () => {
    await ap.setInputFiles('#ca-file', [VID, C.__dirname + '/sample.pdf']);
    await ap.click('#ca-upbtn');
    await ap.waitForFunction(() => document.querySelectorAll('#ca-tabbody .la-doc').length === 2, null, { timeout: 20000 });
    const txt = await ap.textContent('#ca-tabbody');
    assert.ok(txt.includes('course12') && txt.includes('영상 12초'), txt.slice(0, 300));
    assert.ok(txt.includes('sample') && txt.includes('PDF'));
    const q = await C.shim.pool.query("select file_type, duration_sec, r2_key from course_items order by sort_order");
    assert.deepEqual(q.rows.map(r => r.file_type), ['video', 'pdf']); assert.equal(q.rows[0].duration_sec, 12);
    assert.ok(q.rows.every(r => r.r2_key.startsWith('course/')), '교육 파일은 course/ 아래에 저장');
  });
  await step('PDF 최소 열람 시간을 3초로 바꾸고 제목을 정리한다', async () => {
    const row = ap.locator('#ca-tabbody .la-doc', { hasText: 'PDF' });
    await row.locator('button:has-text("최소시간")').click();
    await ap.fill('#lat-input', '3'); await ap.click('#modal-la-text .btn-primary');
    await ap.waitForFunction(() => document.querySelector('#ca-tabbody').textContent.includes('최소 3초'));
    await ap.locator('#ca-tabbody .la-doc', { hasText: '영상' }).locator('button:has-text("제목")').click();
    await ap.fill('#lat-input', '1강 개인정보 개요'); await ap.click('#modal-la-text .btn-primary');
    await ap.waitForFunction(() => document.querySelector('#ca-tabbody').textContent.includes('1강 개인정보 개요'));
  });
  await step('H.265(HEVC) 영상은 올릴 때 막히고 안내가 나온다 (소리만 나오는 영상 방지)', async () => {
    const fake = Buffer.concat([Buffer.from('\0\0\0\x18ftypisom\0\0\2\0isomiso2'), Buffer.from('\0\0\1\0moov\0\0\0\x90stsd\0\0\0\0\0\0\0\1\0\0\0\x80hvc1\0\0\0\0\0\0\0\1'), Buffer.alloc(2048)]);
    await ap.setInputFiles('#ca-file', { name: 'hevc.mp4', mimeType: 'video/mp4', buffer: fake }); await ap.click('#ca-upbtn');
    await ap.waitForFunction(() => document.querySelector('#toast') && document.querySelector('#toast').textContent.includes('H.265'), null, { timeout: 8000 });
    assert.equal((await ap.$$('#ca-tabbody .la-doc')).length, 2, '목록에 추가되지 않는다');
    assert.ok((await ap.textContent('#ca-tabbody')).includes('H.264(MP4)'), '업로드 안내 문구');
  });
  await step('화면 없이 소리만 있는 영상도 올릴 때 막힌다', async () => {
    await ap.waitForTimeout(3500);   // 이전 알림이 사라질 때까지
    await ap.setInputFiles('#ca-file', [AUDIO]); await ap.click('#ca-upbtn');
    await ap.waitForFunction(() => document.querySelector('#toast') && /화면\(영상\)이 없거나/.test(document.querySelector('#toast').textContent), null, { timeout: 10000 });
    assert.equal((await ap.$$('#ca-tabbody .la-doc')).length, 2);
  });
  await step('공개 전에는 배정 탭에 경고가 보이고, 공개하면 상태가 바뀐다', async () => {
    await ap.click('#ca-tabs button:has-text("배정")');
    assert.ok((await ap.textContent('#ca-tabbody')).includes('아직 공개 전'));
    ap.once('dialog', d => d.accept());
    await ap.click('#ca-body button:has-text("공개하기")');
    await ap.waitForFunction(() => document.querySelector('#ca-body').textContent.includes('공개(수강 가능)'));
  });
  await step('배정: 그룹(설치법인)과 개인 검색으로 선택 → 이수 현황으로 이동', async () => {
    await ap.click('#ca-tabs button:has-text("배정")');
    await ap.waitForSelector('.ca-urow.head');
    const head = await ap.$$eval('.ca-urow.head span', e => e.map(x => x.textContent)); assert.deepEqual(head, ['', '이름', '아이디', '소속'], '개인 목록은 이름·아이디·소속 열이 있는 목록이다');
    const urows = await ap.$$eval('.ca-urow:not(.head)', r => r.map(x => x.textContent));
    assert.ok(urows.length >= 3 && urows.some(x => x.includes('김현장') && x.includes('u1') && x.includes('설치')), urows.join('|'));
    await ap.check('.ca-pick label:has-text("설치법인") input');
    await ap.fill('#ca-uq', '이현장');
    assert.equal((await ap.$$('.ca-urow:not(.head)')).length, 1, '검색하면 목록이 좁혀진다');
    await ap.check('#ca-ulist label:has-text("이현장") input');
    assert.ok((await ap.textContent('#ca-ucount')).includes('선택 1명'));
    await ap.click('#ca-tabbody button:has-text("배정하기")');
    await ap.waitForSelector('.ca-tbl');
    const rows = await ap.$$eval('.ca-tbl tbody tr', r => r.map(x => x.textContent));
    assert.equal(rows.length, 2);
    assert.ok(rows.some(x => x.includes('김현장') && x.includes('수강 전')) && rows.some(x => x.includes('이현장')));
    await ap.screenshot({ path: C.OUT + '/e2e_course_admin_report.png' });
  });

  const AT = (await C.api('library-login', { id: 'admin', pw: 'adminpw' })).json.token;
  const audioBytes = C.fs.readFileSync(AUDIO);
  const au = await C.api('library-upload-url', { fileName: 'audio-only.webm', size: audioBytes.length, area: 'course' }, AT);
  await fetch(au.json.uploadUrl, { method: 'PUT', body: audioBytes, headers: { 'Content-Type': au.json.contentType } });
  const courseId = (await C.shim.pool.query("select id from courses limit 1")).rows[0].id;
  await C.api('library-admin', { action: 'item.add', courseId, title: '소리만 있는 영상', r2Key: au.json.r2Key, durationSec: 3, required: false }, AT);   // 선택 항목: 수료 조건에는 영향이 없다

  console.log('\n[수강자 u1: 모바일 나의 강의실]');
  const { ctx, page, errs } = await C.newPage(browser);
  await step('하단 메뉴 "강의실"로 들어가면 배정된 과정이 보이고 진도는 0%', async () => {
    await C.chatLogin(page, 'u1', 'pw1');
    await page.click('#screen-chat .bnav button:has-text("강의실")');
    await page.waitForSelector('#crs-body .crs-card');
    const t = await page.textContent('#crs-body');
    assert.ok(t.includes('개인정보보호 교육') && t.includes('진도 0%') && t.includes('수강 전') && t.includes('법정교육'));
    await page.screenshot({ path: C.OUT + '/e2e_course_list.png' });
  });
  await step('과정을 열면 항목 목록과 안내가 보인다', async () => {
    await page.click('.crs-card');
    await page.waitForSelector('.crs-item');
    const t = await page.textContent('#crs-body');
    assert.ok(t.includes('1강 개인정보 개요') && t.includes('영상 12초') && t.includes('실제로 재생한 시간'));
    assert.equal((await page.$$('.crs-item')).length, 3);
    await page.screenshot({ path: C.OUT + '/e2e_course_detail.png' });
  });
  await step('화면이 안 나오는 영상은 안내가 나오고 시청 시간으로 세지 않는다', async () => {
    await page.click('.crs-item:has-text("소리만 있는 영상")');
    await page.waitForFunction(() => { const m = document.getElementById('lv-msg'); return m && m.style.display !== 'none' && m.textContent.includes('화면을 재생할 수 없습니다'); }, null, { timeout: 10000 });
    const v = await page.evaluate(() => { const e = document.getElementById('lv-vplayer'); e.muted = true; e.play().catch(() => {}); return new Promise(r => setTimeout(() => r({ paused: e.paused }), 800)); });
    assert.equal(v.paused, true, '재생이 시작되어도 바로 멈춘다');
    await page.screenshot({ path: C.OUT + '/e2e_course_nopicture.png' });
    await page.click('#lib-viewer button[aria-label="닫기"]');
    await page.waitForSelector('.crs-item');
    const n = (await C.shim.pool.query("select coalesce(sum(watched_sec),0)::float w from course_progress p join course_items i on i.id=p.item_id where i.title='소리만 있는 영상'")).rows[0];
    assert.equal(n.w, 0, '시청 시간이 쌓이지 않는다');
  });
  await step('영상 열기: 다운로드/배속 메뉴 없이 재생되고, 배속·앞으로 건너뛰기는 되돌려진다', async () => {
    await page.click('.crs-item:has-text("1강")');
    await page.waitForSelector('#lv-video', { state: 'visible' });
    await page.waitForFunction(() => { const v = document.getElementById('lv-vplayer'); return v && v.readyState >= 2; });
    const attr = await page.getAttribute('#lv-vplayer', 'controlsList');
    assert.ok(attr.includes('nodownload') && attr.includes('noplaybackrate'), attr);
    await page.evaluate(() => { const v = document.getElementById('lv-vplayer'); v.muted = true; return v.play(); });
    await page.waitForFunction(() => document.getElementById('lv-vplayer').currentTime > 0.5);
    await page.evaluate(() => { document.getElementById('lv-vplayer').playbackRate = 2; });
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => document.getElementById('lv-vplayer').playbackRate), 1, '배속은 1로 되돌려진다');
    await page.evaluate(() => { document.getElementById('lv-vplayer').currentTime = 11; });
    await page.waitForTimeout(400);
    const t = await page.evaluate(() => document.getElementById('lv-vplayer').currentTime);
    assert.ok(t < 6, '앞으로 건너뛰기는 막혀 되돌아옴: ' + t);
    await page.screenshot({ path: C.OUT + '/e2e_course_video.png' });
  });
  await step('영상을 끝까지 재생하면 완료되고, 서버 기록은 실제 재생 시간만큼이다', async () => {
    await page.waitForFunction(() => document.getElementById('lv-vplayer').ended, null, { timeout: 30000 });
    await page.waitForTimeout(800);
    const q = (await C.shim.pool.query("select p.done, p.watched_sec, p.max_pos from course_progress p join course_items i on i.id=p.item_id where i.file_type='video' and p.enrollment_id=(select id from course_enrollments where user_id='u1')")).rows[0];
    assert.equal(q.done, true, JSON.stringify(q));
    assert.ok(Number(q.watched_sec) >= 9 && Number(q.watched_sec) <= 16, '시청 시간 ' + q.watched_sec);
  });
  await step('뷰어를 닫으면 목록에 ✅와 진도가 갱신된다 (수료 전)', async () => {
    await page.click('#lib-viewer button[aria-label="닫기"]');
    await page.waitForFunction(() => document.querySelector('.crs-item.done'));
    const t = await page.textContent('#crs-body');
    assert.ok(t.includes('완료')); assert.ok(!t.includes('수료했습니다'));
  });
  await step('PDF: 끝까지 넘기고 잠시 열어 두면 완료 → 모든 필수 항목 완료로 수료', async () => {
    await page.click('.crs-item:has-text("sample")');
    await page.waitForSelector('#lv-pagebox', { state: 'visible' });
    await page.waitForSelector('#lv-pagebox canvas', { timeout: 15000 });
    await page.evaluate(() => { const st = document.getElementById('lv-stage'); st.scrollTop = st.scrollHeight; st.dispatchEvent(new Event('scroll')); });
    await page.waitForFunction(() => document.getElementById('lv-pageno').textContent.split(' / ')[0] === document.getElementById('lv-pageno').textContent.split(' / ')[1]);
    await page.waitForTimeout(4500);                     // 최소 열람 시간(3초) 이상 열어 둔 뒤 닫는다 — 닫을 때 마지막 신호가 전달된다(정기 신호는 30초 간격)
    await page.click('#lib-viewer button[aria-label="닫기"]');
    let st = null;                                       // 서버 기록으로 수료될 때까지 최대 10초 기다린다
    for (let i = 0; i < 10 && st !== 'completed'; i++) {
      await page.waitForTimeout(1000);
      st = await page.evaluate(async () => { const r = await fetch('/api/course', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + libToken }, body: JSON.stringify({ action: 'course.my' }) }); return (await r.json()).courses[0].status; });
    }
    assert.equal(st, 'completed');
    await page.waitForSelector('.crs-ok');
    assert.ok((await page.textContent('#crs-body')).includes('수료했습니다'));
    await page.screenshot({ path: C.OUT + '/e2e_course_done.png' });
  });
  await step('목록으로 돌아가면 수료 100%, 다시 들어와도 유지', async () => {
    await page.click('.lib-up:has-text("내 강의실")');
    await page.waitForSelector('.crs-card');
    const t = await page.textContent('#crs-body');
    assert.ok(t.includes('진도 100%') && t.includes('수료'));
  });
  await step('배정받지 않은 사용자(u2 제외 목록)·다른 계정에는 u1의 기록이 보이지 않는다', async () => {
    const p2 = await C.newPage(browser);
    await C.chatLogin(p2.page, 'u2', 'pw2');
    await p2.page.click('#screen-chat .bnav button:has-text("강의실")');
    await p2.page.waitForSelector('#crs-body .crs-card');
    const t = await p2.page.textContent('#crs-body');
    assert.ok(t.includes('진도 0%') && t.includes('수강 전'));
    await p2.ctx.close();
  });
  await step('로그아웃 뒤 다시 로그인해도 이전 사용자의 강의실 내용이 남지 않는다', async () => {
    await page.evaluate(() => doLogout());
    await page.waitForSelector('#login-id');
    await C.chatLogin(page, 'u2', 'pw2');
    await page.click('#screen-chat .bnav button:has-text("강의실")');
    await page.waitForSelector('#crs-body .crs-card');
    assert.ok((await page.textContent('#crs-body')).includes('수강 전'));
  });
  await step('관리자 이수 현황에 u1 수료가 반영된다 + CSV 내려받기', async () => {
    await ap.click('#sb-course'); await ap.waitForSelector('#ca-body');
    await ap.click('#ca-body .la-cat'); await ap.click('#ca-tabs button:has-text("이수 현황")');
    await ap.waitForSelector('.ca-tbl');
    const rows = await ap.$$eval('.ca-tbl tbody tr', r => r.map(x => x.textContent));
    assert.ok(rows.some(x => x.includes('김현장') && x.includes('수료') && x.includes('100%')), rows.join(' | '));
    const [dl] = await Promise.all([ap.waitForEvent('download'), ap.click('button:has-text("엑셀(CSV)")')]);
    const text = C.fs.readFileSync(await dl.path(), 'utf8');
    assert.ok(text.includes('김현장') && text.includes('수료'));
  });
  await step('화면 오류 없음', async () => { assert.deepEqual([...errs, ...adminP.errs], []); });

  console.log('\n통과 ' + pass + ' / 실패 ' + fails.length);
  if (fails.length) console.log('실패 목록:\n - ' + fails.join('\n - '));
  await browser.close(); await C.stop();
  process.exit(fails.length ? 1 : 0);
})().catch(e => { console.error('테스트 중단:', e); process.exit(2); });
