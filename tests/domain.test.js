import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  SCHOOL_INFO,
  CLASS_IDS,
  formatSeatKey,
  getActiveSeats,
  createInitialSeedState,
  createCleanEmptyState,
  resolveScheduleForGrade,
  validateNoticeInput,
  verifyClassCode,
  applyReplySubmission,
  computeClassTally,
  buildTallyCsv,
  formatHkTimestamp,
} from '../dist/domain.js';

const FIXED_NOW_MS = Date.UTC(2026, 11, 16, 3, 30, 0);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

test('SCHOOL_INFO and 12-class seed structure use unambiguous 4-char class codes', () => {
  assert.equal(SCHOOL_INFO.nameZh, '嶺南大學香港同學會小學');
  assert.equal(SCHOOL_INFO.phone, '2776 8453');
  assert.equal(SCHOOL_INFO.website, 'https://www.luaaps.edu.hk');
  assert.deepEqual(CLASS_IDS, [
    '1A', '1B', '2A', '2B', '3A', '3B', '4A', '4B', '5A', '5B', '6A', '6B',
  ]);

  const state = createInitialSeedState(FIXED_NOW_MS);
  assert.equal(state.version, 1);
  assert.equal(state.stage, 2);
  assert.equal(state.showLogo, true);
  assert.equal(state.showDemoBadge, true);
  assert.equal(Object.keys(state.classes).length, 12);
  assert.equal(state.classes['1A'].classCode, 'H4P9');
  assert.equal(state.classes['1B'].classCode, 'R8N3');
  assert.equal(state.classes['2A'].classCode, 'W6T5');
  assert.equal(state.classes['2B'].classCode, 'M7K4');
  assert.equal(state.classes['2B'].maxSeat, 27);
  assert.deepEqual(state.classes['2B'].skipSeats, [11]);

  const seenCodes = new Set();
  for (const cid of CLASS_IDS) {
    const cfg = state.classes[cid];
    assert.ok(cfg, `Missing class ${cid}`);
    assert.equal(cfg.classId, cid);
    assert.equal(cfg.grade, Number(cid[0]));
    assert.ok(cfg.maxSeat >= 25 && cfg.maxSeat <= 29);
    assert.match(cfg.classCode, /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/);
    assert.equal(seenCodes.has(cfg.classCode), false, `Duplicate classCode ${cfg.classCode}`);
    seenCodes.add(cfg.classCode);
  }
});

test('formatSeatKey normalizes single and double digit seat numbers', () => {
  assert.equal(formatSeatKey('2B', 4), '2B-04');
  assert.equal(formatSeatKey('2b', 15), '2B-15');
  assert.equal(formatSeatKey(' 6a ', '7'), '6A-07');
  assert.throws(() => formatSeatKey('2B', 0), RangeError);
  assert.throws(() => formatSeatKey('2B', 3.5), RangeError);
  assert.throws(() => formatSeatKey('', 1), RangeError);
});

test('getActiveSeats skips retired seat 11 and caps at maxSeat 27', () => {
  const state = createInitialSeedState(FIXED_NOW_MS);
  const seats2B = getActiveSeats(state.classes['2B']);
  assert.equal(seats2B.length, 26);
  assert.equal(seats2B[0], 1);
  assert.equal(seats2B[seats2B.length - 1], 27);
  assert.equal(seats2B.includes(11), false);
  assert.equal(seats2B.includes(28), false);
  assert.deepEqual(
    seats2B,
    [...seats2B].sort((a, b) => a - b),
  );
  assert.deepEqual(getActiveSeats(null), []);
  assert.deepEqual(getActiveSeats({ maxSeat: 0, skipSeats: [] }), []);
});

test('resolveScheduleForGrade covers Mon-Thu, Fri, weekend, Dec 18 override, and Dec 21 auto-revert', () => {
  const state = createInitialSeedState(FIXED_NOW_MS);

  const thu = resolveScheduleForGrade(state, 2, '2026-12-17');
  assert.equal(thu.weekdayLabel, '星期四');
  assert.equal(thu.dismissalTime, '15:00');
  assert.equal(thu.isException, false);
  assert.equal(thu.isWeekend, false);

  const dec18 = resolveScheduleForGrade(state, 2, '2026-12-18');
  assert.equal(dec18.weekdayLabel, '星期五');
  assert.equal(dec18.dismissalTime, '10:45 提早放學');
  assert.equal(dec18.uniform, '穿便服');
  assert.equal(dec18.note, '聖誕聯歡會（模擬示範）');
  assert.equal(dec18.isException, true);
  assert.equal(dec18.isWeekend, false);

  const sat = resolveScheduleForGrade(state, 2, '2026-12-19');
  assert.equal(sat.weekdayLabel, '星期六');
  assert.equal(sat.dismissalTime, '假期免上課');
  assert.equal(sat.isException, false);
  assert.equal(sat.isWeekend, true);

  const sun = resolveScheduleForGrade(state, 5, '2026-12-20');
  assert.equal(sun.weekdayLabel, '星期日');
  assert.equal(sun.dismissalTime, '假期免上課');
  assert.equal(sun.isWeekend, true);

  const monRevert = resolveScheduleForGrade(state, 2, '2026-12-21');
  assert.equal(monRevert.weekdayLabel, '星期一');
  assert.equal(monRevert.dismissalTime, '15:00');
  assert.equal(monRevert.isException, false);
  assert.equal(monRevert.isWeekend, false);

  const regularFri = resolveScheduleForGrade(state, 4, '2026-12-25');
  assert.equal(regularFri.weekdayLabel, '星期五');
  assert.equal(regularFri.dismissalTime, '13:05');
  assert.equal(regularFri.isException, false);
  assert.equal(regularFri.isWeekend, false);

  const p2OnlyExceptionState = {
    ...state,
    scheduleExceptions: [
      {
        id: 'EX-P2',
        dateStr: '2026-12-22',
        grades: [2],
        dismissalTime: '12:30 提早放學',
        uniform: '穿運動服',
        note: '小二參觀日',
      },
    ],
  };
  assert.equal(resolveScheduleForGrade(p2OnlyExceptionState, 2, '2026-12-22').isException, true);
  assert.equal(resolveScheduleForGrade(p2OnlyExceptionState, 3, '2026-12-22').isException, false);
  assert.equal(resolveScheduleForGrade(p2OnlyExceptionState, 3, '2026-12-22').dismissalTime, '15:00');
});

test('validateNoticeInput accepts official luaaps.edu.hk HTTPS links and all seed notices', () => {
  const valid = validateNoticeInput({
    title: '冬季校服更換通知',
    grades: [6, 1, 2, 1],
    bodyText: '請學生於下星期一起穿整齊冬季校服回校。',
    pdfUrl: 'https://www.luaaps.edu.hk/notice.pdf',
    hasReply: true,
    replyMode: 'mandatory',
    options: ['已知悉', '需聯絡校務處'],
    deadlineMs: FIXED_NOW_MS + 3600_000,
  });
  assert.equal(valid.ok, true);
  assert.deepEqual(valid.notice.grades, [1, 2, 6]);
  assert.equal(valid.notice.pdfUrl, 'https://www.luaaps.edu.hk/notice.pdf');

  const apexValid = validateNoticeInput({
    title: '純通知測試',
    grades: [3],
    bodyText: '',
    pdfUrl: 'https://luaaps.edu.hk/files/2026-notice.pdf',
    hasReply: false,
  });
  assert.equal(apexValid.ok, true);
  assert.equal(apexValid.notice.replyMode, 'none');
  assert.deepEqual(apexValid.notice.options, []);
  assert.equal(apexValid.notice.deadlineMs, 0);

  const seed = createInitialSeedState(FIXED_NOW_MS);
  assert.equal(seed.notices.length, 4);
  for (const notice of seed.notices) {
    const check = validateNoticeInput(notice);
    assert.equal(check.ok, true, `Seed notice ${notice.id} failed validation: ${check.error}`);
  }
});

test('validateNoticeInput blocks non-school PDF URLs, HTTP URLs, and domain-spoofing URLs', () => {
  const badUrls = [
    'https://evil.example/pay.pdf',
    'http://luaaps.edu.hk/notice.pdf',
    'http://www.luaaps.edu.hk/notice.pdf',
    'https://luaaps.edu.hk.evil.com/notice.pdf',
    'https://www.luaaps.edu.hk@evil.com/pay.pdf',
    'https://luaaps.edu.hk:8443/notice.pdf',
    'javascript:alert(1)',
  ];
  for (const pdfUrl of badUrls) {
    const res = validateNoticeInput({
      title: '測試通告',
      grades: [1],
      bodyText: '測試內容',
      pdfUrl,
      hasReply: false,
    });
    assert.equal(res.ok, false, `Expected pdfUrl to be rejected: ${pdfUrl}`);
  }
});

test('validateNoticeInput blocks external links pasted inside bodyText', () => {
  const badBodies = [
    '請按此繳費 https://evil.example/pay',
    '詳情見 http://luaaps.edu.hk/x',
    '請瀏覽 www.fake-school.hk 填表',
    '請瀏覽 WWW.EXAMPLE.COM',
    '點擊 javascript:void(0)',
  ];
  for (const bodyText of badBodies) {
    const res = validateNoticeInput({
      title: '防騙連結測試',
      grades: [1, 2],
      bodyText,
      pdfUrl: '',
      hasReply: false,
    });
    assert.equal(res.ok, false, `Expected bodyText to be rejected: ${bodyText}`);
  }
});

test('validateNoticeInput rejects invalid options count (<2 or >4), long options, duplicates, and missing deadline', () => {
  const base = {
    title: '活動回條',
    grades: [2],
    bodyText: '請於截止前點選。',
    pdfUrl: '',
    hasReply: true,
    replyMode: 'mandatory',
    deadlineMs: FIXED_NOW_MS + 86_400_000,
  };

  assert.equal(validateNoticeInput({ ...base, options: ['只得一個'] }).ok, false);
  assert.equal(validateNoticeInput({ ...base, options: ['只得一個', '   '] }).ok, false);
  assert.equal(validateNoticeInput({ ...base, options: ['一', '二', '三', '四', '五'] }).ok, false);
  assert.equal(validateNoticeInput({ ...base, options: ['重複', '重複'] }).ok, false);
  assert.equal(validateNoticeInput({ ...base, options: ['甲'.repeat(41), '乙'] }).ok, false);
  assert.equal(validateNoticeInput({ ...base, options: ['參加', '不參加'], deadlineMs: 0 }).ok, false);
  assert.equal(validateNoticeInput({ ...base, options: ['參加', '不參加'], replyMode: 'invalid' }).ok, false);
  assert.equal(validateNoticeInput({ ...base, title: '短', options: ['參加', '不參加'] }).ok, false);
  assert.equal(validateNoticeInput({ ...base, grades: [], options: ['參加', '不參加'] }).ok, false);
  assert.equal(validateNoticeInput({ ...base, grades: [7], options: ['參加', '不參加'] }).ok, false);
});

test('verifyClassCode validates case-insensitively with whitespace trimmed', () => {
  const state = createInitialSeedState(FIXED_NOW_MS);
  assert.equal(verifyClassCode(state, '2B', 'M7K4'), true);
  assert.equal(verifyClassCode(state, '2b', '  m7k4  '), true);
  assert.equal(verifyClassCode(state, '2B', 'H4P9'), false);
  assert.equal(verifyClassCode(state, '2B', ''), false);
  assert.equal(verifyClassCode(state, '9Z', 'M7K4'), false);
});

test('applyReplySubmission blocks Stage 1 read-only mode and notices without reply', () => {
  const state = createInitialSeedState(FIXED_NOW_MS);
  const stage1State = { ...state, stage: 1 };

  const resStage1 = applyReplySubmission(stage1State, {
    noticeId: 'N-20261218',
    classId: '2B',
    seatNo: 3,
    optionIndex: 0,
    nowMs: FIXED_NOW_MS,
  });
  assert.equal(resStage1.ok, false);

  const resNoReply = applyReplySubmission(state, {
    noticeId: 'N-20261215',
    classId: '2B',
    seatNo: 3,
    optionIndex: 0,
    nowMs: FIXED_NOW_MS,
  });
  assert.equal(resNoReply.ok, false);
});

test('applyReplySubmission blocks wrong grade, retired skipSeat 2B-11, and ghost seat 2B-30', () => {
  const state = createInitialSeedState(FIXED_NOW_MS);

  const wrongGrade = applyReplySubmission(state, {
    noticeId: 'N-20261219-P2',
    classId: '1A',
    seatNo: 1,
    optionIndex: 0,
    nowMs: FIXED_NOW_MS,
  });
  assert.equal(wrongGrade.ok, false);

  const retiredSeat = applyReplySubmission(state, {
    noticeId: 'N-20261218',
    classId: '2B',
    seatNo: 11,
    optionIndex: 0,
    nowMs: FIXED_NOW_MS,
  });
  assert.equal(retiredSeat.ok, false);

  const ghostSeat = applyReplySubmission(state, {
    noticeId: 'N-20261218',
    classId: '2B',
    seatNo: 30,
    optionIndex: 0,
    nowMs: FIXED_NOW_MS,
  });
  assert.equal(ghostSeat.ok, false);

  const badOption = applyReplySubmission(state, {
    noticeId: 'N-20261218',
    classId: '2B',
    seatNo: 3,
    optionIndex: 9,
    nowMs: FIXED_NOW_MS,
  });
  assert.equal(badOption.ok, false);
});

test('applyReplySubmission enforces exact deadlineMs boundary and rejects 1ms past cutoff', () => {
  const state = createInitialSeedState(FIXED_NOW_MS);
  const notice = state.notices.find((n) => n.id === 'N-20261218');

  const atDeadline = applyReplySubmission(state, {
    noticeId: 'N-20261218',
    classId: '2B',
    seatNo: 3,
    optionIndex: 0,
    nowMs: notice.deadlineMs,
  });
  assert.equal(atDeadline.ok, true);

  const pastDeadline = applyReplySubmission(state, {
    noticeId: 'N-20261218',
    classId: '2B',
    seatNo: 3,
    optionIndex: 1,
    nowMs: notice.deadlineMs + 1,
  });
  assert.equal(pastDeadline.ok, false);
});

test('applyReplySubmission increments editCount immutably and stores zero PII keys', () => {
  const state = createInitialSeedState(FIXED_NOW_MS);

  const first = applyReplySubmission(state, {
    noticeId: 'N-20261218',
    classId: '2B',
    seatNo: 7,
    optionIndex: 0,
    nowMs: FIXED_NOW_MS + 1000,
    studentName: 'Should Be Stripped',
    parentPhone: '91234567',
    freeTextRemark: 'Peanut allergy',
  });
  assert.equal(first.ok, true);
  assert.equal(first.record.editCount, 1);
  assert.equal(first.record.seatKey, '2B-07');
  assert.equal(state.replies['N-20261218__2B-07'], undefined);
  assert.deepEqual(
    Object.keys(first.record).sort(),
    ['classId', 'editCount', 'noticeId', 'optionIndex', 'seatKey', 'seatNo', 'updatedAtMs'],
  );

  const second = applyReplySubmission(first.nextState, {
    noticeId: 'N-20261218',
    classId: '2B',
    seatNo: 7,
    optionIndex: 2,
    nowMs: FIXED_NOW_MS + 5000,
  });
  assert.equal(second.ok, true);
  assert.equal(second.record.editCount, 2);
  assert.equal(second.record.optionIndex, 2);
  assert.equal(first.nextState.replies['N-20261218__2B-07'].editCount, 1);
});

test('computeClassTally hides unsignedSeats completely for opt_in Choir notice', () => {
  const state = createInitialSeedState(FIXED_NOW_MS);

  const tally3A = computeClassTally(state, 'N-20261220-CHOIR', '3A');
  assert.equal(tally3A.replyMode, 'opt_in');
  assert.deepEqual(tally3A.unsignedSeats, []);
  assert.equal(tally3A.repliedCount, 1);
  assert.equal(tally3A.rows.length, 1);
  assert.equal(tally3A.rows[0].seatKey, '3A-04');
  assert.equal(tally3A.rows[0].optionLabel, '團員出席練習');

  const tally4A = computeClassTally(state, 'N-20261220-CHOIR', '4A');
  assert.deepEqual(tally4A.unsignedSeats, []);
  assert.equal(tally4A.rows.length, 0);

  const tally2B = computeClassTally(state, 'N-20261220-CHOIR', '2B');
  assert.deepEqual(tally2B.unsignedSeats, []);
  assert.equal(tally2B.rows.length, 0);
});

test('computeClassTally excludes skipSeats in mandatory mode and flags multi-edit rows', () => {
  const state = createInitialSeedState(FIXED_NOW_MS);
  const tally = computeClassTally(state, 'N-20261218', '2B');

  assert.equal(tally.replyMode, 'mandatory');
  assert.equal(tally.activeSeatCount, 26);
  assert.equal(tally.repliedCount, 8);
  assert.equal(tally.unsignedSeats.length, 18);
  assert.equal(tally.unsignedSeats.includes(11), false);
  assert.equal(tally.rows.length, 26);
  assert.equal(tally.rows.some((r) => r.seatNo === 11), false);

  const row05 = tally.rows.find((r) => r.seatKey === '2B-05');
  assert.ok(row05);
  assert.equal(row05.editCount, 2);
  assert.equal(row05.multiEditWarning, true);
  assert.equal(tally.multiEditCount, 1);

  const totalOptionSum = tally.optionCounts.reduce((acc, item) => acc + item.count, 0);
  assert.equal(totalOptionSum, tally.repliedCount);
});

test('buildTallyCsv starts with UTF-8 BOM, includes 2B-15 key and VLOOKUP guide, excludes 2B-11, and escapes formulas', () => {
  const state = createInitialSeedState(FIXED_NOW_MS);
  const csv = buildTallyCsv(state, 'N-20261218', '2B');

  assert.equal(csv.startsWith('\uFEFF'), true);
  assert.match(csv, /標準配對編號,班別,學號,網上回覆結果,最後紀錄時間,改動次數提示,對號提示/);
  assert.match(csv, /\r\n2B-15,2B,15,已知悉並參加（家長接回）,/);
  assert.match(csv, /\r\n2B-05,2B,5,.*,曾改動 2 次，請核對,/);
  assert.equal(csv.includes('2B-11'), false);
  assert.equal(
    csv.includes('=IFERROR(VLOOKUP(""2B-""&TEXT(A2,""00""),$A:$D,4,FALSE),""未見網上紀錄（請核對紙本）"")'),
    true,
  );

  const customState = {
    ...state,
    notices: [
      ...state.notices,
      {
        id: 'N-CSV-TEST',
        title: 'CSV 跳脫測試',
        grades: [2],
        bodyText: '',
        pdfUrl: '',
        hasReply: true,
        replyMode: 'opt_in',
        options: ['=SUM(A1), "特別"', '+確認'],
        deadlineMs: FIXED_NOW_MS + 3600_000,
        createdAtMs: FIXED_NOW_MS,
      },
    ],
    replies: {
      'N-CSV-TEST__2B-01': {
        noticeId: 'N-CSV-TEST',
        classId: '2B',
        seatNo: 1,
        seatKey: '2B-01',
        optionIndex: 0,
        editCount: 1,
        updatedAtMs: FIXED_NOW_MS,
      },
    },
  };
  const escapedCsv = buildTallyCsv(customState, 'N-CSV-TEST', '2B');
  assert.equal(escapedCsv.includes('"\'=SUM(A1), ""特別"""'), true);
});

test('createCleanEmptyState wipes notices, replies, and exceptions while preserving 12-class config', () => {
  const seed = createInitialSeedState(FIXED_NOW_MS);
  const cleaned = createCleanEmptyState(seed);

  assert.deepEqual(cleaned.notices, []);
  assert.deepEqual(cleaned.replies, {});
  assert.deepEqual(cleaned.scheduleExceptions, []);
  assert.equal(Object.keys(cleaned.classes).length, 12);
  assert.equal(cleaned.classes['2B'].maxSeat, 27);
  assert.deepEqual(cleaned.classes['2B'].skipSeats, [11]);
  assert.equal(cleaned.classes['2B'].classCode, 'M7K4');
  assert.equal(cleaned.regularSchedule.monToThuDismissal, '15:00');
  assert.equal(cleaned.regularSchedule.fridayDismissal, '13:05');
  assert.equal(cleaned.showLogo, seed.showLogo);
  assert.equal(cleaned.showDemoBadge, seed.showDemoBadge);

  cleaned.classes['2B'].skipSeats.push(99);
  assert.deepEqual(seed.classes['2B'].skipSeats, [11]);
});

test('formatHkTimestamp formats Asia/Hong_Kong UTC+8 and dist/domain.js passes zero-PII and anti-slop checks', () => {
  assert.equal(formatHkTimestamp(Date.UTC(2026, 11, 16, 3, 30, 0)), '12月16日 11:30');
  assert.equal(formatHkTimestamp(Date.UTC(2026, 0, 5, 16, 5, 0)), '01月06日 00:05');
  assert.equal(formatHkTimestamp(Number.NaN), '');

  const domainSource = fs.readFileSync(path.join(__dirname, '..', 'dist', 'domain.js'), 'utf8');
  assert.equal(/sickLeave|schoolBus|passphrase/i.test(domainSource), false);
  assert.equal(/\b[5689]\d{3}\s?\d{4}\b/.test(domainSource), false);
  assert.equal(/陳大文|李小明|張小美|Wong|Chan Tai Man/i.test(domainSource), false);
  assert.equal(/^\s*\/\//m.test(domainSource), false);
});
