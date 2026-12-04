'use strict';
// POST /api/library-upload-url  { fileName, contentType, size }  →  { uploadUrl, r2Key, fileType, contentType, expiresIn }
// 관리자 확인 후 R2 임시 업로드 주소(10분)를 발급합니다. 브라우저가 R2로 직접 올립니다.
const crypto = require('crypto');
const { handler, HttpError } = require('./_lib/http');

const MAX_BYTES = 100 * 1024 * 1024;        // PDF·이미지: 파일당 최대 100MB
const MAX_VIDEO_BYTES = 2 * 1024 * 1024 * 1024;  // 영상: 파일당 최대 2GB (서버가 변환하지 않으므로 올리기 전에 720p 정도로 줄여 올린다. R2 한 번 올리기 한도 약 5GB 이내)
const UPLOAD_TTL_SEC = 600, VIDEO_UPLOAD_TTL_SEC = 7200;   // 큰 영상은 올리는 데 오래 걸리므로 2시간
const EXT = { pdf: 'pdf', png: 'image', jpg: 'image', jpeg: 'image', webp: 'image', gif: 'image', mp4: 'video', webm: 'video', mov: 'video' };
const MIME = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime' };
const maxBytesOf = fileType => (fileType === 'video' ? MAX_VIDEO_BYTES : MAX_BYTES);

async function run({ body, r2 }) {
  const fileName = typeof body.fileName === 'string' ? body.fileName : '';
  const ext = (fileName.split('.').pop() || '').toLowerCase();
  const fileType = EXT[ext];
  if (!fileType) throw new HttpError(400, 'PDF, 이미지(PNG, JPG, WEBP, GIF), 영상(MP4, WEBM, MOV) 파일만 올릴 수 있습니다.');
  const size = Number(body.size);
  if (!Number.isFinite(size) || size <= 0) throw new HttpError(400, '파일 크기를 확인할 수 없습니다.');
  const max = maxBytesOf(fileType);
  if (size > max) {
    throw new HttpError(413, fileType === 'video'
      ? '영상은 ' + Math.round(max / 1048576) + 'MB 이하만 올릴 수 있습니다. 720p·H.264 정도로 줄여서 올려 주세요.'
      : '파일은 ' + Math.round(max / 1048576) + 'MB 이하만 올릴 수 있습니다.');
  }

  const year = new Date().getUTCFullYear();
  const r2Key = (body.area === 'course' ? 'course/' : 'library/') + year + '/' + crypto.randomUUID() + '.' + ext;
  return {
    uploadUrl: r2.presign('PUT', r2Key, fileType === 'video' ? VIDEO_UPLOAD_TTL_SEC : UPLOAD_TTL_SEC),
    r2Key, fileType, contentType: MIME[ext], expiresIn: fileType === 'video' ? VIDEO_UPLOAD_TTL_SEC : UPLOAD_TTL_SEC, maxBytes: max,
  };
}

module.exports = handler(run, { auth: 'admin', needsR2: true });
module.exports.run = run;
module.exports.MAX_BYTES = MAX_BYTES;
module.exports.MAX_VIDEO_BYTES = MAX_VIDEO_BYTES;
module.exports.EXT = EXT;
module.exports.maxBytesOf = maxBytesOf;
