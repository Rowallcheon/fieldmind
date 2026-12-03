'use strict';
// 구글 드라이브 읽기 전용 접근(서비스 계정). 외부 패키지 없이 JWT(RS256) 서명으로 접근 토큰을 받는다.
// 비밀 키(GOOGLE_SERVICE_ACCOUNT_JSON)는 Vercel 환경변수에만 있고, 브라우저로는 나가지 않는다.
const crypto = require('crypto');
const { HttpError } = require('./http');

const SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
const GOOGLE_DOC_TYPES = new Set([
  'application/vnd.google-apps.document', 'application/vnd.google-apps.presentation', 'application/vnd.google-apps.spreadsheet',
]);
const FOLDER = 'application/vnd.google-apps.folder';
const tokenCache = new Map();   // 같은 서버 인스턴스에서 접근 토큰을 다시 받지 않도록 (키: 서비스 계정 이메일)
const b64url = buf => Buffer.from(buf).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');

/** 폴더 링크(또는 아이디)에서 폴더 아이디만 뽑는다. 알 수 없으면 null */
function parseFolderId(input) {
  const s = String(input || '').trim();
  const m = /\/folders\/([A-Za-z0-9_-]{10,})/.exec(s) || /[?&]id=([A-Za-z0-9_-]{10,})/.exec(s);
  if (m) return m[1];
  return /^[A-Za-z0-9_-]{10,}$/.test(s) ? s : null;
}

function signJwt(sa, tokenUrl, nowSec) {
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64url(JSON.stringify({ iss: sa.client_email, scope: SCOPE, aud: tokenUrl, iat: nowSec, exp: nowSec + 3600 }));
  const sig = crypto.createSign('RSA-SHA256').update(head + '.' + claim).sign(sa.private_key);
  return head + '.' + claim + '.' + b64url(sig);
}

function makeDrive(env = process.env, fetchImpl = (...a) => fetch(...a)) {
  const raw = env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!raw) throw new HttpError(500, '구글 드라이브 연결이 아직 설정되지 않았습니다.', { missing: 'GOOGLE_SERVICE_ACCOUNT_JSON' });
  let sa;
  try { sa = JSON.parse(raw); } catch (e) { throw new HttpError(500, '구글 드라이브 연결 설정(서비스 계정 키)이 올바르지 않습니다.'); }
  if (!sa.client_email || !sa.private_key) throw new HttpError(500, '구글 드라이브 연결 설정(서비스 계정 키)이 올바르지 않습니다.');
  const tokenUrl = env.GOOGLE_TOKEN_URL || sa.token_uri || 'https://oauth2.googleapis.com/token';
  const api = (env.GOOGLE_DRIVE_API || 'https://www.googleapis.com/drive/v3').replace(/\/$/, '');

  async function token() {
    const now = Math.floor(Date.now() / 1000);
    const cached = tokenCache.get(sa.client_email);
    if (cached && cached.exp - 60 > now) return cached.value;
    const res = await fetchImpl(tokenUrl, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=' + encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer') + '&assertion=' + encodeURIComponent(signJwt(sa, tokenUrl, now)),
    });
    if (!res.ok) throw new HttpError(502, '구글 드라이브 접속에 실패했습니다. 서비스 계정 키를 확인해 주세요.', { status: res.status });
    const j = await res.json();
    tokenCache.set(sa.client_email, { value: j.access_token, exp: now + Number(j.expires_in || 3600) });
    return j.access_token;
  }
  async function get(path, query) {
    const url = api + path + (query ? '?' + new URLSearchParams(query).toString() : '');
    return fetchImpl(url, { headers: { Authorization: 'Bearer ' + (await token()) } });
  }
  const fail = (res, what) => {
    if (res.status === 404) return new HttpError(404, what + '을(를) 찾을 수 없습니다. 서비스 계정에 폴더를 공유했는지 확인해 주세요.');
    if (res.status === 403) return new HttpError(403, what + '에 접근할 수 없거나 다운로드가 제한된 파일입니다. 서비스 계정을 "편집자"로 공유했는지 확인해 주세요.');
    if (res.status === 429) return new HttpError(429, '구글 드라이브 요청이 많아 잠시 후 다시 시도해야 합니다.');
    return new HttpError(502, '구글 드라이브에서 ' + what + '을(를) 읽지 못했습니다.', { status: res.status });
  };

  return {
    /** 폴더의 이름 (폴더가 맞는지도 확인) */
    async folderInfo(id) {
      const res = await get('/files/' + encodeURIComponent(id), { fields: 'id,name,mimeType', supportsAllDrives: 'true' });
      if (!res.ok) throw fail(res, '폴더');
      const f = await res.json();
      if (f.mimeType !== FOLDER) throw new HttpError(400, '폴더 링크가 아닙니다. 폴더의 링크를 붙여넣어 주세요.');
      return { id: f.id, name: f.name };
    },
    /** 폴더 바로 아래의 항목 전체(여러 쪽이면 모두 합쳐서) */
    async children(folderId) {
      const out = []; let pageToken;
      do {
        const q = { q: "'" + folderId + "' in parents and trashed = false", fields: 'nextPageToken,files(id,name,mimeType,size)', pageSize: '1000', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true' };
        if (pageToken) q.pageToken = pageToken;
        const res = await get('/files', q);
        if (!res.ok) throw fail(res, '폴더 목록');
        const j = await res.json();
        for (const f of j.files || []) out.push({ id: f.id, name: f.name, mimeType: f.mimeType, size: f.size === undefined ? null : Number(f.size) });
        pageToken = j.nextPageToken;
      } while (pageToken);
      return out;
    },
    /** 파일 하나의 정보 */
    async fileInfo(id) {
      const res = await get('/files/' + encodeURIComponent(id), { fields: 'id,name,mimeType,size', supportsAllDrives: 'true' });
      if (!res.ok) throw fail(res, '파일');
      const f = await res.json();
      return { id: f.id, name: f.name, mimeType: f.mimeType, size: f.size === undefined ? null : Number(f.size) };
    },
    /** 파일 내용. 구글 문서·슬라이드·시트는 PDF로 변환해서 받는다 */
    async download(file) {
      const res = GOOGLE_DOC_TYPES.has(file.mimeType)
        ? await get('/files/' + encodeURIComponent(file.id) + '/export', { mimeType: 'application/pdf' })
        : await get('/files/' + encodeURIComponent(file.id), { alt: 'media', supportsAllDrives: 'true' });
      if (!res.ok) throw fail(res, '파일 내용');
      return Buffer.from(await res.arrayBuffer());
    },
  };
}

module.exports = { tokenCache, makeDrive, parseFolderId, signJwt, GOOGLE_DOC_TYPES, FOLDER, SCOPE };
