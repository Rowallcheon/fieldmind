'use strict';
// POST /api/library-drive  (관리자 전용)
//   { action:'folder',   folder }                     → { id, name, children }     폴더 이름과 바로 아래 항목
//   { action:'children', folderId }                   → { children }               하위 폴더 한 단계 읽기
//   { action:'copy',     fileId }                     → { r2Key, size, fileType }  드라이브 → R2로 서버가 직접 복사
// 복사한 파일은 화면이 기존 "자료 등록"(library-admin doc.register)으로 등록한다. 100MB 이하 PDF·이미지(+구글 문서는 PDF로 변환)만.
const crypto = require('crypto');
const { handler, HttpError } = require('./_lib/http');
const { makeDrive, parseFolderId, GOOGLE_DOC_TYPES, FOLDER } = require('./_lib/gdrive');

const MAX_BYTES = 100 * 1024 * 1024;
const IMAGE = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };

async function run({ body, r2 }) {
  const drive = makeDrive();
  const action = body && body.action;
  if (action === 'folder') {
    const id = parseFolderId(body.folder);
    if (!id) throw new HttpError(400, '구글 드라이브 폴더 링크를 입력해 주세요.');
    const info = await drive.folderInfo(id);
    return { id: info.id, name: info.name, children: await drive.children(info.id) };
  }
  if (action === 'children') {
    const id = parseFolderId(body.folderId);
    if (!id) throw new HttpError(400, '폴더를 알 수 없습니다.');
    return { children: await drive.children(id) };
  }
  if (action === 'copy') {
    const id = parseFolderId(body.fileId);
    if (!id) throw new HttpError(400, '파일을 알 수 없습니다.');
    const info = await drive.fileInfo(id);
    if (info.mimeType === FOLDER) throw new HttpError(400, '폴더는 가져올 수 없습니다.');
    const isDoc = GOOGLE_DOC_TYPES.has(info.mimeType);
    const ext = isDoc || info.mimeType === 'application/pdf' ? 'pdf' : IMAGE[info.mimeType];
    if (!ext) throw new HttpError(400, 'PDF와 이미지(PNG, JPG, WEBP, GIF)만 가져올 수 있습니다.');
    if (info.size !== null && info.size > MAX_BYTES) throw new HttpError(413, '파일이 너무 큽니다. (100MB 이하만 가져올 수 있습니다)');
    const buf = await drive.download(info);
    if (!buf.length) throw new HttpError(400, '빈 파일입니다.');
    if (buf.length > MAX_BYTES) throw new HttpError(413, '파일이 너무 큽니다. (100MB 이하만 가져올 수 있습니다)');
    const contentType = ext === 'pdf' ? 'application/pdf' : info.mimeType;
    const r2Key = 'library/' + new Date().getUTCFullYear() + '/' + crypto.randomUUID() + '.' + ext;
    await r2.put(r2Key, buf, contentType);
    return { r2Key, size: buf.length, fileType: ext === 'pdf' ? 'pdf' : 'image' };
  }
  throw new HttpError(400, '알 수 없는 요청입니다.');
}

module.exports = handler(run, { auth: 'admin', needsR2: true });
module.exports.run = run;
module.exports.MAX_BYTES = MAX_BYTES;
