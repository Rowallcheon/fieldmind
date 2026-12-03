// 테스트용 구글 드라이브 흉내: 서비스 계정 토큰 요청(JWT 서명을 공개키로 실제 검증), 폴더 목록(쪽 나누기 포함), 파일 내용, 구글 문서 PDF 변환
const http = require('http'), crypto = require('crypto'), fs = require('fs'), path = require('path');
const FOLDER = 'application/vnd.google-apps.folder', GDOC = 'application/vnd.google-apps.document';
const TOKEN = 'drive-test-token-123';
const PDF = fs.existsSync(path.join(__dirname, 'sample.pdf')) ? fs.readFileSync(path.join(__dirname, 'sample.pdf')) : Buffer.from('%PDF-1.4 fake');
const PNG = fs.existsSync(path.join(__dirname, 'sample.png')) ? fs.readFileSync(path.join(__dirname, 'sample.png')) : Buffer.from('fake png');
const nodes = new Map();
const add = (id, name, parent, mimeType, extra) => nodes.set(id, Object.assign({ id, name, parent, mimeType }, extra));
const ROOT = 'ROOT000000000';
add(ROOT, '챗봇 업데이트', null, FOLDER);
add('F_PURIFIER_001', '정수기', ROOT, FOLDER); add('F_AIRCLEAN_001', '공기청정기', ROOT, FOLDER); add('F_MAGAZINE_01', '매거진', ROOT, FOLDER);
add('F_MODEL_A_0001', '29. 모델 A', 'F_PURIFIER_001', FOLDER); add('F_MODEL_B_0001', '30. 모델 B', 'F_PURIFIER_001', FOLDER); add('F_MODEL_C_0001', '모델 C', 'F_AIRCLEAN_001', FOLDER);
add('P_A1_00000001', '1. 가이드 A.pdf', 'F_MODEL_A_0001', 'application/pdf', { body: PDF });
add('P_A2_00000001', '2. 설치 B.pdf', 'F_MODEL_A_0001', 'application/pdf', { body: PDF });
add('X_XLS_0000001', '목록.xlsx', 'F_MODEL_A_0001', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', { body: Buffer.from('x') });
add('S_SHORT_000001', '바로가기', 'F_MODEL_A_0001', 'application/vnd.google-apps.shortcut', {});
add('P_B1_00000001', '수리 C.pdf', 'F_MODEL_B_0001', 'application/pdf', { body: PDF });
add('G_DOC_00000001', '교육자료 (구글 문서)', 'F_MODEL_B_0001', GDOC, { body: PDF });
add('P_C1_00000001', '매뉴얼 D.pdf', 'F_MODEL_C_0001', 'application/pdf', { body: PDF });
add('BIG_PDF_000001', '너무 큰 파일.pdf', 'F_MODEL_C_0001', 'application/pdf', { body: PDF, size: 101 * 1024 * 1024 });
add('I_IMG_00000001', '사진.png', 'F_MAGAZINE_01', 'image/png', { body: PNG });
add('R_RESTRICT_001', '다운로드 제한.pdf', 'F_MAGAZINE_01', 'application/pdf', { body: PDF, deny: true });
const stats = { tokens: 0, tokenErrors: 0, lists: 0, downloads: 0 };
const PAGE = 3;   // 목록을 3개씩 나눠 돌려줘서 쪽 이어 받기를 시험한다

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const chunks = []; for await (const c of req) chunks.push(c);
  const send = (st, obj, headers) => { res.writeHead(st, Object.assign({ 'Content-Type': 'application/json' }, headers)); res.end(JSON.stringify(obj)); };
  if (u.pathname === '/token' && req.method === 'POST') {
    const a = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
    try {
      if (a.get('grant_type') !== 'urn:ietf:params:oauth:grant-type:jwt-bearer') throw new Error('grant');
      const [h, c, s] = a.get('assertion').split('.');
      const ok = crypto.createVerify('RSA-SHA256').update(h + '.' + c).verify(process.env.TEST_GOOGLE_PUBKEY, Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64'));
      const claim = JSON.parse(Buffer.from(c, 'base64').toString());
      if (!ok || claim.scope !== 'https://www.googleapis.com/auth/drive.readonly' || claim.iss !== 'importer@test.iam.gserviceaccount.com' || claim.exp - claim.iat > 3600) throw new Error('claim');
      stats.tokens++; return send(200, { access_token: TOKEN, expires_in: 3600, token_type: 'Bearer' });
    } catch (e) { stats.tokenErrors++; return send(400, { error: 'invalid_grant' }); }
  }
  if (req.headers.authorization !== 'Bearer ' + TOKEN) return send(401, { error: 'unauthorized' });
  let m = /^\/drive\/v3\/files$/.exec(u.pathname);
  if (m) {
    const q = /^'([^']+)' in parents and trashed = false$/.exec(u.searchParams.get('q') || '');
    if (!q) return send(400, { error: 'bad q' });
    stats.lists++;
    const all = [...nodes.values()].filter(n => n.parent === q[1]).sort((a, b) => a.id < b.id ? -1 : 1);
    const start = Number(u.searchParams.get('pageToken') || 0), slice = all.slice(start, start + PAGE);
    const out = { files: slice.map(n => { const f = { id: n.id, name: n.name, mimeType: n.mimeType }; const sz = n.size || (n.body && n.mimeType !== GDOC ? n.body.length : null); if (sz) f.size = String(sz); return f; }) };
    if (start + PAGE < all.length) out.nextPageToken = String(start + PAGE);
    return send(200, out);
  }
  m = /^\/drive\/v3\/files\/([^/]+)(\/export)?$/.exec(u.pathname);
  if (m) {
    const n = nodes.get(decodeURIComponent(m[1]));
    if (!n) return send(404, { error: 'not found' });
    if (m[2]) { if (n.mimeType !== GDOC) return send(400, { error: 'not exportable' }); stats.downloads++; res.writeHead(200, { 'Content-Type': 'application/pdf' }); return res.end(n.body); }
    if (u.searchParams.get('alt') === 'media') {
      if (n.deny) return send(403, { error: { errors: [{ reason: 'cannotDownloadFile' }] } });
      stats.downloads++; res.writeHead(200, { 'Content-Type': n.mimeType }); return res.end(n.body);
    }
    const sz = n.size || (n.body && n.mimeType !== GDOC ? n.body.length : null);
    return send(200, Object.assign({ id: n.id, name: n.name, mimeType: n.mimeType }, sz ? { size: String(sz) } : {}));
  }
  send(404, { error: 'nf' });
});
module.exports = { listen: port => new Promise(r => server.listen(port, '127.0.0.1', r)), close: () => new Promise(r => server.close(r)), stats, ROOT, nodes };
