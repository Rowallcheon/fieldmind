'use strict';
// 수료증 발급·조회. 수료(completed)가 되는 순간 호출되고, 이름·소속·과정명 등은 그때 값으로 저장한다.
const { formatCertNo } = require('./course-core');

const kstYear = ms => new Date(ms + 9 * 3600 * 1000).getUTCFullYear();
const pub = c => c && ({
  certNo: c.cert_no, name: c.user_name || '', dept: c.dept || '', courseTitle: c.course_title, hours: Number(c.hours) || 0,
  issuer: c.issuer || '', completedAt: c.completed_at, issuedAt: c.issued_at,
});

async function findCert(db, enrollmentId) {
  return (await db.select('course_certs', { select: '*', filters: [['enrollment_id', 'eq', enrollmentId]], limit: 1 }))[0] || null;
}

/** 수료증을 발급한다(이미 있으면 그대로 돌려줌). 과정에서 수료증 발급을 껐으면 null */
async function issueCert(db, enrollment, course, now = Date.now()) {
  if (!course.cert_enabled) return null;
  const have = await findCert(db, enrollment.id);
  if (have) return have;
  const u = (await db.select('users', { select: 'id,name,dept', filters: [['id', 'eq', enrollment.user_id]], limit: 1 }))[0] || {};
  const base = await db.selectCount('course_certs', { select: 'cert_no' });
  for (let i = 0; i < 8; i++) {
    const row = {
      cert_no: formatCertNo(kstYear(now), base + 1 + i), enrollment_id: enrollment.id, user_id: enrollment.user_id,
      user_name: u.name || '', dept: u.dept || '', course_title: course.title, hours: Number(course.cert_hours) || 0,
      issuer: course.cert_issuer || null, completed_at: enrollment.completed_at || new Date(now).toISOString(), issued_at: new Date(now).toISOString(),
    };
    try { return (await db.insert('course_certs', [row]))[0]; }
    catch (e) {
      if (e.status !== 409) throw e;
      const again = await findCert(db, enrollment.id);      // 같은 수강으로 동시에 발급됐거나, 번호가 겹친 경우
      if (again) return again;
    }
  }
  throw new Error('수료번호를 발급하지 못했습니다.');
}

/** 재발급: 번호와 발급일은 그대로, 이름·소속·과정명·시간을 지금 값으로 다시 저장 */
async function reissueCert(db, enrollment, course) {
  const have = await findCert(db, enrollment.id);
  if (!have) return issueCert(db, enrollment, course);
  const u = (await db.select('users', { select: 'id,name,dept', filters: [['id', 'eq', enrollment.user_id]], limit: 1 }))[0] || {};
  return (await db.update('course_certs', [['cert_no', 'eq', have.cert_no]], {
    user_name: u.name || have.user_name, dept: u.dept || '', course_title: course.title, hours: Number(course.cert_hours) || 0, issuer: course.cert_issuer || null,
  }))[0];
}

module.exports = { issueCert, reissueCert, findCert, pub };
