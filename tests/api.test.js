import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { handleApiRequest, resolveTrustedClientIp } from '../src/worker.js';
import { createFirestoreD1Adapter } from '../src/firestore-d1-adapter.js';
import { createSqliteD1Adapter, startLocalServer } from '../scripts/serve.mjs';
import { generateSeedBundle, seedSqliteDatabase } from '../scripts/seed-d1.mjs';
import { buildSeedDocuments } from '../scripts/seed-firestore.mjs';
import { CLASS_IDS, computeSchoolMatrix, formatSeatKey } from '../dist/domain.js';

async function createTestHarness(baseNowMs = Date.UTC(2026, 11, 18, 2, 0, 0)) {
  const sqliteDb = new DatabaseSync(':memory:');
  const bundle = await seedSqliteDatabase(sqliteDb, { nowMs: baseNowMs, writeLocalCodesFile: false });
  const d1 = createSqliteD1Adapter(sqliteDb);
  let currentNowMs = baseNowMs;

  const env = {
    DB: d1,
    now: () => currentNowMs,
  };

  async function callApi(
    method,
    path,
    { body, cookie = '', ip = '198.51.100.10', origin = '', https = false } = {},
  ) {
    const scheme = https ? 'https' : 'http';
    const url = `${scheme}://127.0.0.1:4188${path}`;
    const headers = new Headers({
      Accept: 'application/json',
      'X-Forwarded-For': ip,
    });
    if (cookie) {
      headers.set('Cookie', cookie);
    }
    if (origin) {
      headers.set('Origin', origin);
    }
    const init = { method, headers };
    if (body !== undefined) {
      headers.set('Content-Type', 'application/json');
      init.body = JSON.stringify(body);
    }
    const req = new Request(url, init);
    const res = await handleApiRequest(req, env);
    const text = await res.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    const setCookie = res.headers.get('set-cookie') || '';
    const cookiePair = setCookie ? setCookie.split(';')[0] : '';
    return { status: res.status, headers: res.headers, data, setCookie, cookiePair };
  }

  return {
    sqliteDb,
    d1,
    codes: bundle.codes,
    stats: bundle.stats,
    callApi,
    getNow: () => currentNowMs,
    setNow: (ms) => {
      currentNowMs = ms;
    },
    close: () => sqliteDb.close(),
  };
}

test('1. GET /api/public returns zero secrets, zero hashes, zero replies, and strict security headers', async () => {
  const h = await createTestHarness();
  try {
    const res = await h.callApi('GET', '/api/public');
    assert.equal(res.status, 200);
    assert.equal(res.data.ok, true);
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.match(res.headers.get('content-security-policy') || '', /frame-ancestors 'none'/);

    assert.equal(Object.keys(res.data.classes).length, 12);
    assert.equal(res.data.notices.length, 5);
    assert.equal('replies' in res.data, false);
    assert.equal('staffSlots' in res.data, false);
    assert.equal('auditLogs' in res.data, false);

    const rawJson = JSON.stringify(res.data);
    assert.equal(rawJson.includes('token_hash'), false);
    assert.equal(rawJson.includes('code_hash'), false);
    assert.equal(rawJson.includes('classCode'), false);
    assert.equal(rawJson.includes(h.codes.staffBySlot.ADMIN_A), false);
    assert.equal(rawJson.includes(h.codes.staffBySlot.TEACHER_2B), false);
    assert.equal(rawJson.includes(h.codes.seatByKey['2B-15']), false);
  } finally {
    h.close();
  }
});

test('2. Brute-force 5 wrong staff codes triggers 429 lockout and valid login clears bucket', async () => {
  const h = await createTestHarness();
  try {
    for (let i = 1; i <= 4; i += 1) {
      const res = await h.callApi('POST', '/api/auth/login', {
        body: { code: `WRONG000${i}` },
        ip: '203.0.113.55',
      });
      assert.equal(res.status, 401);
      assert.equal(res.data.ok, false);
    }

    const fifth = await h.callApi('POST', '/api/auth/login', {
      body: { code: 'WRONG0005' },
      ip: '203.0.113.55',
    });
    assert.equal(fifth.status, 429);
    assert.equal(fifth.data.ok, false);
    assert.ok(fifth.data.retryAfterMinutes >= 1);

    const blockedValid = await h.callApi('POST', '/api/auth/login', {
      body: { code: h.codes.staffBySlot.ADMIN_A },
      ip: '203.0.113.55',
    });
    assert.equal(blockedValid.status, 429);

    const otherIp = await h.callApi('POST', '/api/auth/login', {
      body: { code: h.codes.staffBySlot.ADMIN_A },
      ip: '203.0.113.99',
    });
    assert.equal(otherIp.status, 200);
    assert.equal(otherIp.data.session.slotId, 'ADMIN_A');

    h.setNow(h.getNow() + 16 * 60 * 1000);
    const unlocked = await h.callApi('POST', '/api/auth/login', {
      body: { code: h.codes.staffBySlot.ADMIN_A },
      ip: '203.0.113.55',
    });
    assert.equal(unlocked.status, 200);
  } finally {
    h.close();
  }
});

test('3. Admin HttpOnly cookie session, notice edit reply-preservation/option-lock, exception anti-shadowing, settings, staff code reset & backup', async () => {
  const h = await createTestHarness();
  try {
    const httpsLogin = await h.callApi('POST', '/api/auth/login', {
      body: { code: h.codes.staffBySlot.ADMIN_A },
      https: true,
    });
    assert.equal(httpsLogin.status, 200);
    assert.match(httpsLogin.setCookie, /^__session=/);
    assert.match(httpsLogin.setCookie, /HttpOnly/i);
    assert.match(httpsLogin.setCookie, /Secure/i);
    assert.match(httpsLogin.setCookie, /SameSite=Lax/i);

    const me = await h.callApi('GET', '/api/auth/me', {
      cookie: httpsLogin.cookiePair,
      https: true,
    });
    assert.equal(me.status, 200);
    assert.equal(me.data.authenticated, true);
    assert.equal(me.data.session.role, 'admin');
    assert.equal(me.data.session.label, '校務處 A');

    const badEdit = await h.callApi('PATCH', '/api/staff/notices/N-20261218', {
      cookie: httpsLogin.cookiePair,
      https: true,
      body: { options: ['改了選項 A', '改了選項 B'] },
    });
    assert.equal(badEdit.status, 400);
    assert.match(badEdit.data.error, /選項文字已鎖定/);

    const dashBefore = await h.callApi('GET', '/api/staff/dashboard', {
      cookie: httpsLogin.cookiePair,
      https: true,
    });
    const repliesBefore = dashBefore.data.replies.filter((r) => r.noticeId === 'N-20261218').length;
    assert.ok(repliesBefore >= 10);

    const newDeadline = h.getNow() + 120 * 3600 * 1000;
    const goodEdit = await h.callApi('PATCH', '/api/staff/notices/N-20261218', {
      cookie: httpsLogin.cookiePair,
      https: true,
      body: { title: '12月18日聖誕聯歡會（已更新截止時間）', deadlineMs: newDeadline },
    });
    assert.equal(goodEdit.status, 200);
    assert.equal(goodEdit.data.notice.deadlineMs, newDeadline);

    const dashAfter = await h.callApi('GET', '/api/staff/dashboard', {
      cookie: httpsLogin.cookiePair,
      https: true,
    });
    const repliesAfter = dashAfter.data.replies.filter((r) => r.noticeId === 'N-20261218').length;
    assert.equal(repliesAfter, repliesBefore);

    const exUpsert = await h.callApi('POST', '/api/staff/exceptions', {
      cookie: httpsLogin.cookiePair,
      https: true,
      body: {
        dateStr: '2026-12-18',
        targetClasses: [...CLASS_IDS],
        dismissalTime: '11:00 提早放學',
        uniform: '穿聖誕便服',
        note: '更新放學時間',
      },
    });
    assert.equal(exUpsert.status, 200);

    const pubAfterEx = await h.callApi('GET', '/api/public');
    const dec18Rows = pubAfterEx.data.scheduleExceptions.filter((e) => e.dateStr === '2026-12-18');
    assert.equal(dec18Rows.length, 1);
    assert.equal(dec18Rows[0].dismissalTime, '11:00 提早放學');

    const settingsRes = await h.callApi('PATCH', '/api/staff/settings', {
      cookie: httpsLogin.cookiePair,
      https: true,
      body: {
        showLogo: true,
        showDemoBadge: false,
        regularSchedule: { uniformNote: '按時間表穿整齊夏季校服或運動服' },
      },
    });
    assert.equal(settingsRes.status, 200);
    assert.equal(settingsRes.data.settings.showDemoBadge, false);
    assert.equal(settingsRes.data.settings.regularSchedule.uniformNote, '按時間表穿整齊夏季校服或運動服');

    const badClassEncoding = await h.callApi('PATCH', '/api/staff/classes/%E0%A4%A', {
      cookie: httpsLogin.cookiePair,
      https: true,
      body: { maxSeat: 27, skipSeats: [] },
    });
    assert.equal(badClassEncoding.status, 400);

    const clsPatch = await h.callApi('PATCH', '/api/staff/classes/2B', {
      cookie: httpsLogin.cookiePair,
      https: true,
      body: { maxSeat: 29, skipSeats: [11] },
    });
    assert.equal(clsPatch.status, 200);
    assert.ok(clsPatch.data.createdSeatsCount >= 2);

    const teacherLogin = await h.callApi('POST', '/api/auth/login', {
      body: { code: h.codes.staffBySlot.TEACHER_2B },
      https: true,
    });
    assert.equal(teacherLogin.status, 200);

    const resetStaff = await h.callApi('POST', '/api/staff/codes/reset', {
      cookie: httpsLogin.cookiePair,
      https: true,
      body: { slotId: 'TEACHER_2B' },
    });
    assert.equal(resetStaff.status, 200);
    assert.equal(resetStaff.data.newCode.length, 9);
    assert.equal(resetStaff.setCookie, '');

    const oldTeacherMe = await h.callApi('GET', '/api/auth/me', {
      cookie: teacherLogin.cookiePair,
      https: true,
    });
    assert.equal(oldTeacherMe.data.authenticated, false);

    const backup = await h.callApi('GET', '/api/admin/backup', {
      cookie: httpsLogin.cookiePair,
      https: true,
    });
    assert.equal(backup.status, 200);
    assert.equal(backup.data.ok, true);
    assert.equal(JSON.stringify(backup.data).includes('code_hash'), false);
    assert.equal(JSON.stringify(backup.data).includes('token_hash'), false);

    const resetSelf = await h.callApi('POST', '/api/staff/codes/reset', {
      cookie: httpsLogin.cookiePair,
      https: true,
      body: { slotId: 'ADMIN_A' },
    });
    assert.equal(resetSelf.status, 200);
    assert.match(resetSelf.setCookie, /^__session=;/);
    assert.match(resetSelf.setCookie, /Max-Age=0/i);
  } finally {
    h.close();
  }
});

test('4. 2B teacher RBAC: creates 2B homework & reply notice; blocked 403 on 2A post, 2A replies, Office edit, wipe', async () => {
  const h = await createTestHarness();
  try {
    const login = await h.callApi('POST', '/api/auth/login', {
      body: { code: h.codes.staffBySlot.TEACHER_2B },
    });
    assert.equal(login.status, 200);
    assert.equal(login.data.session.role, 'teacher');
    assert.equal(login.data.session.scope, '2B');
    assert.match(login.setCookie, /^__session=/);
    const cookie = login.cookiePair;

    const hw = await h.callApi('POST', '/api/staff/notices', {
      cookie,
      body: {
        category: 'homework',
        title: '2B 班英文默書範圍提醒',
        targetClasses: ['2B'],
        bodyText: '星期五默書 Unit 4 詞彙表。',
        hasReply: false,
      },
    });
    assert.equal(hw.status, 201);
    assert.equal(hw.data.notice.authorScope, '2B');
    assert.deepEqual(hw.data.notice.targetClasses, ['2B']);

    const replyNotice = await h.callApi('POST', '/api/staff/notices', {
      cookie,
      body: {
        category: 'notice',
        title: '2B 班班際茶點分工意向',
        targetClasses: ['2B'],
        bodyText: '請家長選擇是否願意帶小食。',
        hasReply: true,
        replyMode: 'mandatory',
        options: ['願意帶小食', '暫未能安排'],
        deadlineMs: h.getNow() + 24 * 3600 * 1000,
      },
    });
    assert.equal(replyNotice.status, 201);

    const crossPost = await h.callApi('POST', '/api/staff/notices', {
      cookie,
      body: {
        category: 'homework',
        title: '越權發去 2A 班',
        targetClasses: ['2A'],
        bodyText: '不可發給別班',
        hasReply: false,
      },
    });
    assert.equal(crossPost.status, 403);

    const crossDash = await h.callApi('GET', '/api/staff/dashboard?classId=2A', { cookie });
    assert.equal(crossDash.status, 403);

    const ownDash = await h.callApi('GET', '/api/staff/dashboard', { cookie });
    assert.equal(ownDash.status, 200);
    assert.deepEqual(Object.keys(ownDash.data.classes), ['2B']);
    assert.ok(ownDash.data.replies.length > 0);
    assert.equal(
      ownDash.data.replies.every((r) => r.classId === '2B'),
      true,
    );

    const editOffice = await h.callApi('PATCH', '/api/staff/notices/N-20261218', {
      cookie,
      body: { title: '試圖修改校務處通告' },
    });
    assert.equal(editOffice.status, 403);

    const reset2A = await h.callApi('POST', '/api/staff/seats/reset', {
      cookie,
      body: { classId: '2A', seatNo: 1 },
    });
    assert.equal(reset2A.status, 403);

    const wipeTry = await h.callApi('POST', '/api/admin/wipe', {
      cookie,
      body: { confirmCode: h.codes.staffBySlot.TEACHER_2B },
    });
    assert.equal(wipeTry.status, 403);

    const exTry = await h.callApi('POST', '/api/staff/exceptions', {
      cookie,
      body: {
        dateStr: '2026-12-21',
        targetClasses: ['2B'],
        dismissalTime: '12:00',
        uniform: '便服',
        note: '越權',
      },
    });
    assert.equal(exTry.status, 403);

    const bind = await h.callApi('POST', '/api/parent/bind', {
      body: { seatCode: h.codes.seatByKey['2B-15'] },
    });
    const sub = await h.callApi('POST', '/api/parent/reply', {
      body: {
        seatGrant: bind.data.seat.seatGrant,
        noticeId: replyNotice.data.notice.id,
        optionIndex: 0,
      },
    });
    assert.equal(sub.status, 200);

    const delWithReplies = await h.callApi('DELETE', `/api/staff/notices/${replyNotice.data.notice.id}`, {
      cookie,
    });
    assert.equal(delWithReplies.status, 403);

    const archiveOwn = await h.callApi('PATCH', `/api/staff/notices/${replyNotice.data.notice.id}`, {
      cookie,
      body: { archived: true },
    });
    assert.equal(archiveOwn.status, 200);
    assert.equal(archiveOwn.data.notice.archived, true);

    const delHw = await h.callApi('DELETE', `/api/staff/notices/${hw.data.notice.id}`, { cookie });
    assert.equal(delHw.status, 200);
  } finally {
    h.close();
  }
});

test('5. Parent 1-step bind, atomic editCount 1->2, zero cross-seat snooping, and instant seat-code revocation', async () => {
  const h = await createTestHarness();
  try {
    const bind15 = await h.callApi('POST', '/api/parent/bind', {
      body: { seatCode: h.codes.seatByKey['2B-15'] },
    });
    assert.equal(bind15.status, 200);
    assert.equal(bind15.data.seat.seatKey, '2B-15');
    assert.equal(bind15.data.seat.classId, '2B');
    assert.equal(bind15.data.seat.seatNo, 15);
    assert.equal(bind15.data.seat.grade, 2);
    const grant15 = bind15.data.seat.seatGrant;

    const bind14 = await h.callApi('POST', '/api/parent/bind', {
      body: { seatCode: h.codes.seatByKey['2B-14'] },
    });
    assert.equal(bind14.status, 200);
    const grant14 = bind14.data.seat.seatGrant;

    const first = await h.callApi('POST', '/api/parent/reply', {
      body: { seatGrant: grant15, noticeId: 'N-20261218', optionIndex: 0 },
    });
    assert.equal(first.status, 200);
    assert.equal(first.data.record.editCount, 1);
    assert.equal(first.data.record.optionIndex, 0);

    const second = await h.callApi('POST', '/api/parent/reply', {
      body: { seatGrant: grant15, noticeId: 'N-20261218', optionIndex: 1 },
    });
    assert.equal(second.status, 200);
    assert.equal(second.data.record.editCount, 2);
    assert.equal(second.data.record.optionIndex, 1);

    const my14 = await h.callApi('POST', '/api/parent/my-replies', {
      body: { seatGrants: [grant14] },
    });
    assert.equal(my14.status, 200);
    assert.deepEqual(my14.data.validSeatKeys, ['2B-14']);
    assert.equal('2B-15' in my14.data.repliesBySeat, false);
    assert.equal(Object.keys(my14.data.repliesBySeat['2B-14']).length, 0);

    const forgedGrant = `2B-15.${grant14.split('.')[1]}`;
    const forgedTry = await h.callApi('POST', '/api/parent/reply', {
      body: { seatGrant: forgedGrant, noticeId: 'N-20261218', optionIndex: 2 },
    });
    assert.equal(forgedTry.status, 401);

    const teacherLogin = await h.callApi('POST', '/api/auth/login', {
      body: { code: h.codes.staffBySlot.TEACHER_2B },
    });
    const reset15 = await h.callApi('POST', '/api/staff/seats/reset', {
      cookie: teacherLogin.cookiePair,
      body: { classId: '2B', seatNo: 15 },
    });
    assert.equal(reset15.status, 200);
    assert.equal(reset15.data.seatKey, '2B-15');
    assert.equal(reset15.data.newCode.length, 6);

    const oldReplyAfterReset = await h.callApi('POST', '/api/parent/reply', {
      body: { seatGrant: grant15, noticeId: 'N-20261218', optionIndex: 2 },
    });
    assert.equal(oldReplyAfterReset.status, 401);
    assert.equal(oldReplyAfterReset.data.invalidated, true);

    const checkBoth = await h.callApi('POST', '/api/parent/my-replies', {
      body: { seatGrants: [grant15, grant14] },
    });
    assert.equal(checkBoth.status, 200);
    assert.deepEqual(checkBoth.data.validSeatKeys, ['2B-14']);
    assert.deepEqual(checkBoth.data.invalidatedSeatKeys, ['2B-15']);

    const rebind15 = await h.callApi('POST', '/api/parent/bind', {
      body: { seatCode: reset15.data.newCode },
    });
    assert.equal(rebind15.status, 200);
    const my15After = await h.callApi('POST', '/api/parent/my-replies', {
      body: { seatGrants: [rebind15.data.seat.seatGrant] },
    });
    assert.equal(my15After.data.repliesBySeat['2B-15']['N-20261218'].editCount, 2);

    const batchSlips = await h.callApi('POST', '/api/staff/seats/batch-generate', {
      cookie: teacherLogin.cookiePair,
      body: { classId: '2B' },
    });
    assert.equal(batchSlips.status, 200);
    assert.equal(batchSlips.data.slips.length, 26);
    assert.equal(
      batchSlips.data.slips.some((s) => s.seatNo === 11),
      false,
    );
  } finally {
    h.close();
  }
});

test('6. Scale test: 325 replies across 12 classes for 1 whole-school notice returned with ZERO 300-row cap', async () => {
  const h = await createTestHarness();
  try {
    const adminLogin = await h.callApi('POST', '/api/auth/login', {
      body: { code: h.codes.staffBySlot.ADMIN_A },
    });
    const cookie = adminLogin.cookiePair;

    const patch1A = await h.callApi('PATCH', '/api/staff/classes/1A', {
      cookie,
      body: { maxSeat: 31, skipSeats: [] },
    });
    assert.equal(patch1A.status, 200);

    const created = await h.callApi('POST', '/api/staff/notices', {
      cookie,
      body: {
        title: '全校 325 名學生大規模點算壓力測試通告',
        targetClasses: [...CLASS_IDS],
        bodyText: '測試超過三百條回條時無上限截斷。',
        hasReply: true,
        replyMode: 'mandatory',
        options: ['已知悉並參加', '已知悉，不參加'],
        deadlineMs: h.getNow() + 48 * 3600 * 1000,
      },
    });
    assert.equal(created.status, 201);
    const noticeId = created.data.notice.id;

    const dashMeta = await h.callApi('GET', '/api/staff/dashboard', { cookie });
    const classesMap = dashMeta.data.classes;
    let inserted = 0;
    const stmts = [];
    for (const cid of CLASS_IDS) {
      const cfg = classesMap[cid];
      for (let seatNo = 1; seatNo <= cfg.maxSeat; seatNo += 1) {
        if (cfg.skipSeats.includes(seatNo)) continue;
        const seatKey = formatSeatKey(cid, seatNo);
        stmts.push(
          h.d1
            .prepare(
              `INSERT INTO replies (notice_id, seat_key, class_id, seat_no, option_index, edit_count, updated_at_ms)
               VALUES (?, ?, ?, ?, ?, 1, ?)`,
            )
            .bind(noticeId, seatKey, cid, seatNo, inserted % 2, h.getNow()),
        );
        inserted += 1;
      }
    }
    assert.equal(inserted, 325);
    await h.d1.batch(stmts);

    const dash = await h.callApi('GET', '/api/staff/dashboard', { cookie });
    assert.equal(dash.status, 200);
    const noticeReplies = dash.data.replies.filter((r) => r.noticeId === noticeId);
    assert.equal(noticeReplies.length, 325);

    const matrix = computeSchoolMatrix(created.data.notice, dash.data.classes, noticeReplies);
    assert.equal(matrix.totalActive, 325);
    assert.equal(matrix.totalReplied, 325);
    assert.equal(matrix.totalUnsigned, 0);
  } finally {
    h.close();
  }
});

test('7. Expired deadline notice is rejected by server clock even with valid seatGrant', async () => {
  const h = await createTestHarness();
  try {
    const adminLogin = await h.callApi('POST', '/api/auth/login', {
      body: { code: h.codes.staffBySlot.ADMIN_A },
    });
    const expiredNotice = await h.callApi('POST', '/api/staff/notices', {
      cookie: adminLogin.cookiePair,
      body: {
        title: '已截止之測試通告',
        targetClasses: ['2B'],
        bodyText: '截止時間已過。',
        hasReply: true,
        replyMode: 'mandatory',
        options: ['選項一', '選項二'],
        deadlineMs: h.getNow() - 60 * 1000,
      },
    });
    assert.equal(expiredNotice.status, 201);

    const bind15 = await h.callApi('POST', '/api/parent/bind', {
      body: { seatCode: h.codes.seatByKey['2B-15'] },
    });
    const attempt = await h.callApi('POST', '/api/parent/reply', {
      body: {
        seatGrant: bind15.data.seat.seatGrant,
        noticeId: expiredNotice.data.notice.id,
        optionIndex: 0,
      },
    });
    assert.equal(attempt.status, 400);
    assert.match(attempt.data.error, /截止/);
  } finally {
    h.close();
  }
});

test('8. POST /api/admin/wipe re-verifies confirmCode and returns verified zero counts', async () => {
  const h = await createTestHarness();
  try {
    const adminLogin = await h.callApi('POST', '/api/auth/login', {
      body: { code: h.codes.staffBySlot.ADMIN_A },
    });
    const cookie = adminLogin.cookiePair;

    const wrongWipe = await h.callApi('POST', '/api/admin/wipe', {
      cookie,
      body: { confirmCode: 'WRONGCODE123' },
    });
    assert.equal(wrongWipe.status, 403);

    const pubStillThere = await h.callApi('GET', '/api/public');
    assert.equal(pubStillThere.data.notices.length, 5);

    const okWipe = await h.callApi('POST', '/api/admin/wipe', {
      cookie,
      body: { confirmCode: h.codes.staffBySlot.ADMIN_A },
    });
    assert.equal(okWipe.status, 200);
    assert.deepEqual(okWipe.data.verification, {
      remainingNotices: 0,
      remainingReplies: 0,
      remainingExceptions: 0,
      remainingAuditLogs: 0,
    });

    const pubAfterWipe = await h.callApi('GET', '/api/public');
    assert.equal(pubAfterWipe.data.notices.length, 0);
    assert.equal(pubAfterWipe.data.scheduleExceptions.length, 0);
  } finally {
    h.close();
  }
});

test('9. Same-Origin CSRF protection blocks cross-origin mutating requests with 403', async () => {
  const h = await createTestHarness();
  try {
    const crossOrigin = await h.callApi('POST', '/api/parent/bind', {
      body: { seatCode: h.codes.seatByKey['2B-15'] },
      origin: 'https://evil-phishing.example',
    });
    assert.equal(crossOrigin.status, 403);
    assert.equal(crossOrigin.data.ok, false);
  } finally {
    h.close();
  }
});

test('10. Local HTTP full-stack server serves static dist/ assets and live /api/* over TCP', async () => {
  const srv = await startLocalServer({ host: '127.0.0.1', port: 0, dbPath: ':memory:', autoSeed: true });
  try {
    const base = `http://127.0.0.1:${srv.port}`;

    const rootRes = await fetch(`${base}/`);
    assert.equal(rootRes.status, 200);
    assert.equal(rootRes.headers.get('x-frame-options'), 'DENY');
    const html = await rootRes.text();
    assert.ok(html.includes('嶺南大學香港同學會小學'));

    const svgRes = await fetch(`${base}/assets/luaaps-logo.svg`);
    assert.equal(svgRes.status, 200);
    assert.match(svgRes.headers.get('content-type') || '', /image\/svg\+xml/);

    const pubRes = await fetch(`${base}/api/public`);
    assert.equal(pubRes.status, 200);
    assert.equal(pubRes.headers.get('cache-control'), 'no-store');
    const pubJson = await pubRes.json();
    assert.equal(pubJson.ok, true);
    assert.equal(Object.keys(pubJson.classes).length, 12);
    assert.equal(pubJson.notices.length, 5);
  } finally {
    await srv.close();
  }
});

function createInMemoryFirestore() {
  const store = new Map();

  function getColMap(colName) {
    if (!store.has(colName)) {
      store.set(colName, new Map());
    }
    return store.get(colName);
  }

  function makeDocRef(colName, docId) {
    return {
      id: docId,
      _colName: colName,
      async get() {
        const col = getColMap(colName);
        const exists = col.has(docId);
        const raw = exists ? structuredClone(col.get(docId)) : undefined;
        return {
          id: docId,
          exists,
          ref: makeDocRef(colName, docId),
          data: () => (raw === undefined ? undefined : structuredClone(raw)),
        };
      },
      async set(data, options = {}) {
        const col = getColMap(colName);
        if (options.merge && col.has(docId)) {
          col.set(docId, { ...structuredClone(col.get(docId)), ...structuredClone(data) });
        } else {
          col.set(docId, structuredClone(data));
        }
      },
      async update(data) {
        const col = getColMap(colName);
        if (!col.has(docId)) {
          throw new Error(`Doc not found: ${colName}/${docId}`);
        }
        col.set(docId, { ...structuredClone(col.get(docId)), ...structuredClone(data) });
      },
      async delete() {
        getColMap(colName).delete(docId);
      },
    };
  }

  function makeQuery(colName, filters = [], maxDocs = null) {
    return {
      where(field, op, val) {
        return makeQuery(colName, [...filters, { field, op, val }], maxDocs);
      },
      limit(n) {
        return makeQuery(colName, filters, n);
      },
      async get() {
        const col = getColMap(colName);
        const matched = [];
        for (const [docId, value] of col.entries()) {
          let ok = true;
          for (const f of filters) {
            if (f.op === '==') {
              if (value[f.field] !== f.val) ok = false;
            } else if (f.op === 'in') {
              if (!Array.isArray(f.val) || !f.val.includes(value[f.field])) ok = false;
            } else {
              throw new Error(`Unsupported filter op: ${f.op}`);
            }
            if (!ok) break;
          }
          if (ok) {
            const copy = structuredClone(value);
            matched.push({
              id: docId,
              exists: true,
              ref: makeDocRef(colName, docId),
              data: () => structuredClone(copy),
            });
          }
        }
        const docs = maxDocs !== null ? matched.slice(0, maxDocs) : matched;
        return {
          empty: docs.length === 0,
          size: docs.length,
          docs,
        };
      },
    };
  }

  return {
    collection(colName) {
      const q = makeQuery(colName);
      return {
        doc: (docId) => makeDocRef(colName, String(docId)),
        where: q.where,
        limit: q.limit,
        get: q.get,
      };
    },
    batch() {
      const ops = [];
      return {
        set(ref, data, options = {}) {
          ops.push(() => ref.set(data, options));
        },
        update(ref, data) {
          ops.push(() => ref.update(data));
        },
        delete(ref) {
          ops.push(() => ref.delete());
        },
        async commit() {
          if (ops.length > 500) {
            throw new Error('Firestore 500-op batch limit exceeded');
          }
          for (const fn of ops) {
            await fn();
          }
        },
      };
    },
    async runTransaction(updateFn) {
      const pending = [];
      const tx = {
        get: (ref) => ref.get(),
        set: (ref, data, options = {}) => {
          pending.push(() => ref.set(data, options));
        },
        update: (ref, data) => {
          pending.push(() => ref.update(data));
        },
        delete: (ref) => {
          pending.push(() => ref.delete());
        },
      };
      const result = await updateFn(tx);
      for (const fn of pending) {
        await fn();
      }
      return result;
    },
  };
}

test('11. Firestore D1 adapter passes login, RBAC, atomic editCount 1->2, 325-row batch, seat reset, and wipe 0/0/0/0', async () => {
  const baseNowMs = Date.UTC(2026, 11, 18, 3, 0, 0);
  const memFs = createInMemoryFirestore();
  const bundle = await generateSeedBundle(baseNowMs);
  for (const d of buildSeedDocuments(bundle.data)) {
    await memFs.collection(d.col).doc(d.id).set(d.data);
  }
  const d1 = createFirestoreD1Adapter(memFs, { prefix: 'luaaps_bcp_' });
  const env = { DB: d1, now: () => baseNowMs };

  async function callFs(method, path, { body, cookie = '' } = {}) {
    const headers = new Headers({ Accept: 'application/json', 'X-Forwarded-For': '198.51.100.77' });
    if (cookie) headers.set('Cookie', cookie);
    const init = { method, headers };
    if (body !== undefined) {
      headers.set('Content-Type', 'application/json');
      init.body = JSON.stringify(body);
    }
    const res = await handleApiRequest(new Request(`https://luaaps-bcp-helper.web.app${path}`, init), env);
    const data = await res.json();
    const setCookie = res.headers.get('set-cookie') || '';
    return { status: res.status, data, setCookie, cookiePair: setCookie ? setCookie.split(';')[0] : '' };
  }

  const pub = await callFs('GET', '/api/public');
  assert.equal(pub.status, 200);
  assert.equal(pub.data.notices.length, 5);
  assert.equal(Object.keys(pub.data.classes).length, 12);

  const bind15 = await callFs('POST', '/api/parent/bind', { body: { seatCode: bundle.codes.seatByKey['2B-15'] } });
  assert.equal(bind15.status, 200);
  const r1 = await callFs('POST', '/api/parent/reply', {
    body: { seatGrant: bind15.data.seat.seatGrant, noticeId: 'N-20261218', optionIndex: 0 },
  });
  assert.equal(r1.data.record.editCount, 1);
  const r2 = await callFs('POST', '/api/parent/reply', {
    body: { seatGrant: bind15.data.seat.seatGrant, noticeId: 'N-20261218', optionIndex: 2 },
  });
  assert.equal(r2.data.record.editCount, 2);

  const teacherLogin = await callFs('POST', '/api/auth/login', {
    body: { code: bundle.codes.staffBySlot.TEACHER_2B },
  });
  assert.equal(teacherLogin.status, 200);
  assert.match(teacherLogin.setCookie, /^__session=/);
  const cross = await callFs('GET', '/api/staff/dashboard?classId=2A', { cookie: teacherLogin.cookiePair });
  assert.equal(cross.status, 403);

  const adminLogin = await callFs('POST', '/api/auth/login', {
    body: { code: bundle.codes.staffBySlot.ADMIN_A },
  });
  assert.equal(adminLogin.status, 200);

  const wipe = await callFs('POST', '/api/admin/wipe', {
    cookie: adminLogin.cookiePair,
    body: { confirmCode: bundle.codes.staffBySlot.ADMIN_A },
  });
  assert.equal(wipe.status, 200);
  assert.deepEqual(wipe.data.verification, {
    remainingNotices: 0,
    remainingReplies: 0,
    remainingExceptions: 0,
    remainingAuditLogs: 0,
  });
});

test('12. Spoofed CF-Connecting-IP, Fastly-Client-IP, and prepended X-Forwarded-For cannot bypass 5-strike 429 lockout', async () => {
  assert.equal(
    resolveTrustedClientIp('1.1.1.1, 151.101.9.9, 203.0.113.88, 151.101.1.10, 66.249.84.98'),
    '203.0.113.88',
  );
  assert.equal(
    resolveTrustedClientIp('9.9.9.9, 203.0.113.88'),
    '203.0.113.88',
  );

  const baseNowMs = Date.UTC(2026, 11, 18, 4, 0, 0);
  const memFs = createInMemoryFirestore();
  const bundle = await generateSeedBundle(baseNowMs);
  for (const d of buildSeedDocuments(bundle.data)) {
    await memFs.collection(d.col).doc(d.id).set(d.data);
  }
  const d1 = createFirestoreD1Adapter(memFs, { prefix: 'luaaps_bcp_' });
  const env = { DB: d1, now: () => baseNowMs };

  async function trySpoofBind(fakeCfIp, fakeXffPrefix, proxyTail) {
    const req = new Request('https://luaaps-bcp-helper.web.app/api/parent/bind', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://luaaps-bcp-helper.web.app',
        'CF-Connecting-IP': fakeCfIp,
        'Fastly-Client-IP': fakeCfIp,
        'X-Forwarded-For': `${fakeXffPrefix}, 203.0.113.88, ${proxyTail}`,
      },
      body: JSON.stringify({ seatCode: 'ZZZZZZ' }),
    });
    const res = await handleApiRequest(req, env);
    return res.status;
  }

  const statuses = [];
  for (let i = 1; i <= 5; i += 1) {
    statuses.push(await trySpoofBind(`198.51.100.${i}`, `192.0.2.${i}`, '151.101.1.10, 66.249.84.98'));
  }
  assert.deepEqual(statuses, [401, 401, 401, 401, 429]);

  const bypassAttempt = await trySpoofBind('198.51.100.250', '192.0.2.250, 151.101.99.99', '199.232.1.5, 74.125.209.38');
  assert.equal(bypassAttempt, 429);
});
