import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  SCHOOL_INFO,
  CLASS_IDS,
  TEAM_SCOPES,
  GRADE_LABELS,
  DEFAULT_REGULAR_SCHEDULE,
  classIdToGrade,
  formatSeatKey,
  getActiveSeats,
  isAllowedSchoolPdfUrl,
  hasExternalLink,
  formatTargetsLabel,
  resolveScheduleForClass,
  validateNoticePayload,
  validateExceptionPayload,
  computeClassTally,
  computeSchoolMatrix,
  buildUnsignedChaseText,
  buildTallyCsv,
  formatHkTimestamp,
  formatHkClockTime,
  getHkTodayIsoDate,
  getNextSchoolDayIso,
} from '../dist/domain.js';

const FIXED_NOW_MS = Date.UTC(2026, 11, 16, 3, 30, 5);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

function makeTestClassesMap() {
  const map = {};
  for (const cid of CLASS_IDS) {
    map[cid] = {
      classId: cid,
      grade: classIdToGrade(cid),
      maxSeat: cid === '2B' ? 27 : 26,
      skipSeats: cid === '2B' ? [11] : [],
    };
  }
  return map;
}

test('core frozen constants match school info, 12 classes, team scopes, grade labels, and neutral schedule defaults', () => {
  assert.equal(SCHOOL_INFO.nameZh, '嶺南大學香港同學會小學');
  assert.equal(SCHOOL_INFO.phone, '2776 8453');
  assert.equal(SCHOOL_INFO.fax, '2776 8452');
  assert.equal(SCHOOL_INFO.website, 'https://www.luaaps.edu.hk');
  assert.equal(Object.isFrozen(SCHOOL_INFO), true);

  assert.deepEqual(CLASS_IDS, [
    '1A', '1B', '2A', '2B', '3A', '3B', '4A', '4B', '5A', '5B', '6A', '6B',
  ]);
  assert.equal(Object.isFrozen(CLASS_IDS), true);

  assert.deepEqual(TEAM_SCOPES, [
    { scopeId: 'CHOIR', label: '學校合唱團' },
    { scopeId: 'TRACK', label: '田徑校隊' },
  ]);
  assert.equal(GRADE_LABELS[1], '小一');
  assert.equal(GRADE_LABELS[6], '小六');

  assert.equal(DEFAULT_REGULAR_SCHEDULE.monToThuDismissal, '15:00');
  assert.equal(DEFAULT_REGULAR_SCHEDULE.fridayDismissal, '13:05');
  assert.equal(DEFAULT_REGULAR_SCHEDULE.uniformNote.includes('冬季'), false);
});

test('classIdToGrade, formatSeatKey, and getActiveSeats handle valid and invalid inputs strictly', () => {
  assert.equal(classIdToGrade('2B'), 2);
  assert.equal(classIdToGrade(' 6a '), 6);
  assert.equal(classIdToGrade('7A'), null);
  assert.equal(classIdToGrade('2C'), null);
  assert.equal(classIdToGrade(''), null);
  assert.equal(classIdToGrade(null), null);
  assert.equal(classIdToGrade(2), null);

  assert.equal(formatSeatKey('2B', 4), '2B-04');
  assert.equal(formatSeatKey('2b', 15), '2B-15');
  assert.equal(formatSeatKey(' 6a ', '7'), '6A-07');
  assert.throws(() => formatSeatKey('2B', 0), RangeError);
  assert.throws(() => formatSeatKey('2B', 3.5), RangeError);
  assert.throws(() => formatSeatKey('2B', true), RangeError);
  assert.throws(() => formatSeatKey('9Z', 1), RangeError);
  assert.throws(() => formatSeatKey('', 1), RangeError);

  const seats2B = getActiveSeats({ classId: '2B', maxSeat: 27, skipSeats: [11, 99, 11] });
  assert.equal(seats2B.length, 26);
  assert.equal(seats2B[0], 1);
  assert.equal(seats2B[seats2B.length - 1], 27);
  assert.equal(seats2B.includes(11), false);
  assert.deepEqual(getActiveSeats(null), []);
  assert.deepEqual(getActiveSeats({ maxSeat: 0, skipSeats: [] }), []);
});

test('isAllowedSchoolPdfUrl and hasExternalLink block phishing URLs and permit only official school HTTPS links', () => {
  assert.equal(isAllowedSchoolPdfUrl(''), true);
  assert.equal(isAllowedSchoolPdfUrl('https://luaaps.edu.hk'), true);
  assert.equal(isAllowedSchoolPdfUrl('https://luaaps.edu.hk/files/notice-2026.pdf'), true);
  assert.equal(isAllowedSchoolPdfUrl('https://www.luaaps.edu.hk/notice.pdf?id=1'), true);

  const badUrls = [
    null,
    123,
    ' ',
    'http://luaaps.edu.hk/notice.pdf',
    'http://www.luaaps.edu.hk/notice.pdf',
    'https://evil.example/pay.pdf',
    'https://luaaps.edu.hk.evil.com/notice.pdf',
    'https://www.luaaps.edu.hk@evil.com/pay.pdf',
    'https://luaaps.edu.hk:8443/notice.pdf',
    'https://www.luaaps.edu.hk/my file.pdf',
    'javascript:alert(1)',
  ];
  for (const url of badUrls) {
    assert.equal(isAllowedSchoolPdfUrl(url), false, `Expected rejected URL: ${String(url)}`);
  }

  assert.equal(hasExternalLink('請帶備中文默書簿及顏色筆。'), false);
  assert.equal(hasExternalLink(null), false);
  assert.equal(hasExternalLink('按此 https://evil.example/pay'), true);
  assert.equal(hasExternalLink('瀏覽 http://luaaps.edu.hk'), true);
  assert.equal(hasExternalLink('請到 WWW.FAKE.HK'), true);
  assert.equal(hasExternalLink('javascript:void(0)'), true);
});

test('formatTargetsLabel formats team scopes, whole school, complete grade pairs, single class, and mixed classes', () => {
  assert.equal(formatTargetsLabel(['3A', '3B'], 'CHOIR'), '學校合唱團');
  assert.equal(formatTargetsLabel(['5A', '5B'], 'TRACK'), '田徑校隊');
  assert.equal(formatTargetsLabel([...CLASS_IDS]), '全校（1A–6B）');
  assert.equal(formatTargetsLabel(['ALL']), '全校（1A–6B）');
  assert.equal(formatTargetsLabel(['2B', '2A']), '小二（2A、2B）');
  assert.equal(formatTargetsLabel(['1A', '1B', '2A', '2B']), '小一、小二（1A、1B、2A、2B）');
  assert.equal(formatTargetsLabel(['2B']), '2B 班');
  assert.equal(formatTargetsLabel(['2B', '1A']), '1A、2B');
  assert.equal(formatTargetsLabel([]), '');
});

test('resolveScheduleForClass supports editable seasonal uniform, class-targeted exceptions, and picks newest same-day override', () => {
  const summerSettings = {
    regularSchedule: {
      monToThuDismissal: '15:05',
      fridayDismissal: '12:55',
      uniformNote: '按該班時間表穿整齊夏季校服或運動服',
      defaultNote: '夏季上課安排',
    },
  };
  const exceptions = [
    {
      id: 'EX-OLD',
      dateStr: '2026-12-18',
      targetClasses: ['ALL'],
      dismissalTime: '11:30 提早放學',
      uniform: '穿運動服',
      note: '舊版時間',
      updatedAtMs: 1000,
    },
    {
      id: 'EX-NEW',
      dateStr: '2026-12-18',
      targetClasses: ['ALL'],
      dismissalTime: '10:45 提早放學',
      uniform: '穿便服',
      note: '聖誕聯歡會（最新修訂）',
      updatedAtMs: 2500,
    },
    {
      id: 'EX-STALE',
      dateStr: '2026-12-18',
      targetClasses: ['2B'],
      dismissalTime: '12:00',
      uniform: '穿校服',
      note: '較舊版本',
      updatedAtMs: 1500,
    },
    {
      id: 'EX-2B-ONLY',
      dateStr: '2026-12-22',
      targetClasses: ['2B'],
      dismissalTime: '12:30 提早放學',
      uniform: '穿運動服',
      note: '2B 參觀活動',
      updatedAtMs: 3000,
    },
  ];

  const thu = resolveScheduleForClass(summerSettings, exceptions, '2B', '2026-12-17');
  assert.equal(thu.weekdayLabel, '星期四');
  assert.equal(thu.dismissalTime, '15:05');
  assert.equal(thu.uniform, '按該班時間表穿整齊夏季校服或運動服');
  assert.equal(thu.note, '夏季上課安排');
  assert.equal(thu.isException, false);
  assert.equal(thu.isWeekend, false);

  const dec18 = resolveScheduleForClass(summerSettings, exceptions, '2B', '2026-12-18');
  assert.equal(dec18.isException, true);
  assert.equal(dec18.dismissalTime, '10:45 提早放學');
  assert.equal(dec18.uniform, '穿便服');
  assert.equal(dec18.note, '聖誕聯歡會（最新修訂）');

  const sat = resolveScheduleForClass(summerSettings, exceptions, '2B', '2026-12-19');
  assert.equal(sat.isWeekend, true);
  assert.equal(sat.dismissalTime, '假期免上課');

  const monRevert = resolveScheduleForClass(summerSettings, exceptions, '2B', '2026-12-21');
  assert.equal(monRevert.isException, false);
  assert.equal(monRevert.dismissalTime, '15:05');

  const tue2B = resolveScheduleForClass(summerSettings, exceptions, '2B', '2026-12-22');
  const tue2A = resolveScheduleForClass(summerSettings, exceptions, '2A', '2026-12-22');
  assert.equal(tue2B.isException, true);
  assert.equal(tue2B.dismissalTime, '12:30 提早放學');
  assert.equal(tue2A.isException, false);
  assert.equal(tue2A.dismissalTime, '15:05');

  const fri = resolveScheduleForClass(summerSettings, exceptions, '4A', '2026-12-25');
  assert.equal(fri.weekdayLabel, '星期五');
  assert.equal(fri.dismissalTime, '12:55');

  assert.throws(() => resolveScheduleForClass(summerSettings, exceptions, '2B', '2026-02-30'), RangeError);
});

test('validateNoticePayload enforces admin flexible targeting, single-class 2B targeting, and teacher cross-class block', () => {
  const adminSingle = validateNoticePayload(
    {
      title: '2B 班特別補課安排',
      targetClasses: ['2B'],
      bodyText: '請於下午三時半放學。',
      pdfUrl: 'https://www.luaaps.edu.hk/2b.pdf',
      hasReply: true,
      replyMode: 'mandatory',
      options: ['家長接回', '自行回家'],
      deadlineMs: FIXED_NOW_MS + 86_400_000,
    },
    { actorRole: 'admin', actorScope: 'ADMIN', actorLabel: '校務處 A', nowMs: FIXED_NOW_MS },
  );
  assert.equal(adminSingle.ok, true);
  assert.deepEqual(adminSingle.notice.targetClasses, ['2B']);
  assert.equal(adminSingle.notice.category, 'notice');
  assert.equal(adminSingle.notice.authorLabel, '校務處 A');

  const teacherHomework = validateNoticePayload(
    {
      category: 'homework',
      title: '2B 班明日默書範圍及帶備事項',
      targetClasses: ['2B'],
      bodyText: '中文默書第八課；請帶備膠水及剪刀。',
      pdfUrl: '',
      hasReply: false,
    },
    { actorRole: 'teacher', actorScope: '2B', actorLabel: '2B 班老師', nowMs: FIXED_NOW_MS },
  );
  assert.equal(teacherHomework.ok, true);
  assert.equal(teacherHomework.notice.category, 'homework');
  assert.deepEqual(teacherHomework.notice.targetClasses, ['2B']);
  assert.equal(teacherHomework.notice.teamScope, '');
  assert.equal(teacherHomework.notice.hasReply, false);
  assert.equal(teacherHomework.notice.replyMode, 'none');

  const crossClassBlock = validateNoticePayload(
    {
      title: '試圖發給 2A 班',
      targetClasses: ['2A'],
      bodyText: '不應通過',
      hasReply: false,
    },
    { actorRole: 'teacher', actorScope: '2B', actorLabel: '2B 班老師', nowMs: FIXED_NOW_MS },
  );
  assert.equal(crossClassBlock.ok, false);

  const multiClassBlock = validateNoticePayload(
    {
      title: '試圖跨班發給 2A 及 2B',
      targetClasses: ['2A', '2B'],
      bodyText: '不應通過',
      hasReply: false,
    },
    { actorRole: 'teacher', actorScope: '2B', actorLabel: '2B 班老師', nowMs: FIXED_NOW_MS },
  );
  assert.equal(multiClassBlock.ok, false);

  const teamTeacherNotice = validateNoticePayload(
    {
      title: '學校合唱團星期六加操',
      targetClasses: ['3A', '3B', '4A', '4B'],
      bodyText: '請團員準時到禮堂集合。',
      hasReply: true,
      replyMode: 'mandatory',
      options: ['出席', '請假'],
      deadlineMs: FIXED_NOW_MS + 86_400_000,
    },
    { actorRole: 'teacher', actorScope: 'CHOIR', actorLabel: '學校合唱團老師', nowMs: FIXED_NOW_MS },
  );
  assert.equal(teamTeacherNotice.ok, true);
  assert.equal(teamTeacherNotice.notice.teamScope, 'CHOIR');
  assert.equal(teamTeacherNotice.notice.replyMode, 'opt_in');
  assert.deepEqual(teamTeacherNotice.notice.targetClasses, ['3A', '3B', '4A', '4B']);

  const wrongTeamBlock = validateNoticePayload(
    {
      title: '跨隊測試',
      teamScope: 'TRACK',
      bodyText: '不應通過',
      hasReply: false,
    },
    { actorRole: 'teacher', actorScope: 'CHOIR', actorLabel: '學校合唱團老師', nowMs: FIXED_NOW_MS },
  );
  assert.equal(wrongTeamBlock.ok, false);
});

test('validateNoticePayload locks options when existingReplyCount > 0 while allowing title, body, pdfUrl, deadline, and archive edits', () => {
  const existing = {
    id: 'N-20261218',
    title: '聖誕聯歡會安排',
    targetClasses: [...CLASS_IDS],
    teamScope: '',
    authorLabel: '校務處 A',
    authorScope: 'ADMIN',
    category: 'notice',
    bodyText: '原版內容',
    pdfUrl: 'https://www.luaaps.edu.hk/',
    hasReply: true,
    replyMode: 'mandatory',
    options: ['家長接回', '照搭校車', '不參加'],
    deadlineMs: FIXED_NOW_MS + 48 * 3600_000,
    archived: false,
    createdAtMs: FIXED_NOW_MS - 3600_000,
    updatedAtMs: FIXED_NOW_MS - 3600_000,
  };

  const lockError = '已有家長提交回條，選項文字已鎖定以防錯配；您仍可修改標題、內文、官網連結、截止時間或封存通告。';

  const changeOptions = validateNoticePayload(
    { ...existing, options: ['家長接回', '改咗選項', '不參加'] },
    { actorRole: 'admin', actorScope: 'ADMIN', actorLabel: '校務處 B', existingNotice: existing, existingReplyCount: 5, nowMs: FIXED_NOW_MS + 1000 },
  );
  assert.equal(changeOptions.ok, false);
  assert.equal(changeOptions.error, lockError);

  const changeHasReply = validateNoticePayload(
    { ...existing, hasReply: false },
    { actorRole: 'admin', actorScope: 'ADMIN', actorLabel: '校務處 B', existingNotice: existing, existingReplyCount: 1, nowMs: FIXED_NOW_MS + 1000 },
  );
  assert.equal(changeHasReply.ok, false);
  assert.equal(changeHasReply.error, lockError);

  const changeReplyMode = validateNoticePayload(
    { ...existing, replyMode: 'opt_in' },
    { actorRole: 'admin', actorScope: 'ADMIN', actorLabel: '校務處 B', existingNotice: existing, existingReplyCount: 1, nowMs: FIXED_NOW_MS + 1000 },
  );
  assert.equal(changeReplyMode.ok, false);
  assert.equal(changeReplyMode.error, lockError);

  const allowedEdit = validateNoticePayload(
    {
      ...existing,
      title: '聖誕聯歡會安排（更新截止時間）',
      bodyText: '已延長截止時間至明天下午五時。',
      pdfUrl: 'https://luaaps.edu.hk/files/xmas-v2.pdf',
      deadlineMs: FIXED_NOW_MS + 96 * 3600_000,
      archived: true,
    },
    { actorRole: 'admin', actorScope: 'ADMIN', actorLabel: '校務處 B', existingNotice: existing, existingReplyCount: 12, nowMs: FIXED_NOW_MS + 5000 },
  );
  assert.equal(allowedEdit.ok, true);
  assert.equal(allowedEdit.notice.id, 'N-20261218');
  assert.equal(allowedEdit.notice.createdAtMs, existing.createdAtMs);
  assert.equal(allowedEdit.notice.authorLabel, '校務處 A');
  assert.equal(allowedEdit.notice.authorScope, 'ADMIN');
  assert.equal(allowedEdit.notice.updatedAtMs, FIXED_NOW_MS + 5000);
  assert.equal(allowedEdit.notice.archived, true);
  assert.equal(allowedEdit.notice.title, '聖誕聯歡會安排（更新截止時間）');
  assert.equal(allowedEdit.notice.deadlineMs, FIXED_NOW_MS + 96 * 3600_000);

  const zeroReplyEdit = validateNoticePayload(
    { ...existing, options: ['參加', '不參加'] },
    { actorRole: 'admin', actorScope: 'ADMIN', actorLabel: '校務處 B', existingNotice: existing, existingReplyCount: 0, nowMs: FIXED_NOW_MS + 6000 },
  );
  assert.equal(zeroReplyEdit.ok, true);
  assert.deepEqual(zeroReplyEdit.notice.options, ['參加', '不參加']);
});

test('validateNoticePayload and validateExceptionPayload reject links, invalid URLs, bad dates, and out-of-range fields', () => {
  const adminCtx = { actorRole: 'admin', actorScope: 'ADMIN', actorLabel: '校務處 A', nowMs: FIXED_NOW_MS };

  assert.equal(validateNoticePayload({ title: '見 https://evil.hk', targetClasses: ['2B'], hasReply: false }, adminCtx).ok, false);
  assert.equal(validateNoticePayload({ title: '正常標題', targetClasses: ['2B'], bodyText: '按 www.evil.hk', hasReply: false }, adminCtx).ok, false);
  assert.equal(validateNoticePayload({ title: '正常標題', targetClasses: ['2B'], pdfUrl: 'https://evil.hk/a.pdf', hasReply: false }, adminCtx).ok, false);
  assert.equal(validateNoticePayload({ title: '正常標題', targetClasses: ['2B'], hasReply: true, replyMode: 'mandatory', options: ['只得一個'], deadlineMs: FIXED_NOW_MS + 1000 }, adminCtx).ok, false);
  assert.equal(validateNoticePayload({ title: '正常標題', targetClasses: ['2B'], hasReply: true, replyMode: 'mandatory', options: ['重複', '重複'], deadlineMs: FIXED_NOW_MS + 1000 }, adminCtx).ok, false);
  assert.equal(validateNoticePayload({ title: '正常標題', targetClasses: ['2B'], hasReply: true, replyMode: 'mandatory', options: ['一', '二'], deadlineMs: 0 }, adminCtx).ok, false);

  const validEx = validateExceptionPayload({
    dateStr: '2026-12-18',
    targetClasses: ['2B', '2A', '2B'],
    dismissalTime: '10:45 提早放學',
    uniform: '穿便服',
    note: '聖誕聯歡會',
    updatedAtMs: FIXED_NOW_MS,
  });
  assert.equal(validEx.ok, true);
  assert.deepEqual(validEx.exception.targetClasses, ['2A', '2B']);
  assert.equal(validEx.exception.dateStr, '2026-12-18');

  assert.equal(validateExceptionPayload({ dateStr: '2026-02-30', targetClasses: ['2B'], dismissalTime: '12:00', uniform: '便服' }).ok, false);
  assert.equal(validateExceptionPayload({ dateStr: '2026-12-18', targetClasses: ['ALL'], dismissalTime: '12:00', uniform: '便服' }).ok, false);
  assert.equal(validateExceptionPayload({ dateStr: '2026-12-18', targetClasses: ['2B'], dismissalTime: '', uniform: '便服' }).ok, false);
  assert.equal(validateExceptionPayload({ dateStr: '2026-12-18', targetClasses: ['2B'], dismissalTime: '12:00', uniform: '便服', note: '見 https://evil.hk' }).ok, false);
});

test('computeClassTally and computeSchoolMatrix compute 12-class completion, skipSeats exclusion, opt_in hiding, and multi-edit flags', () => {
  const classesMap = makeTestClassesMap();
  const mandatoryNotice = {
    id: 'N-XMAS',
    title: '聖誕聯歡會回條',
    targetClasses: [...CLASS_IDS],
    hasReply: true,
    replyMode: 'mandatory',
    options: ['家長接回', '照搭校車', '不參加'],
  };

  const replies = [];
  for (let s = 1; s <= 26; s += 1) {
    replies.push({
      noticeId: 'N-XMAS',
      classId: '1A',
      seatNo: s,
      seatKey: formatSeatKey('1A', s),
      optionIndex: 0,
      editCount: 1,
      updatedAtMs: FIXED_NOW_MS,
    });
  }
  replies.push(
    { noticeId: 'N-XMAS', classId: '2B', seatNo: 1, seatKey: '2B-01', optionIndex: 0, editCount: 1, updatedAtMs: FIXED_NOW_MS },
    { noticeId: 'N-XMAS', classId: '2B', seatNo: 5, seatKey: '2B-05', optionIndex: 1, editCount: 2, updatedAtMs: FIXED_NOW_MS },
    { noticeId: 'N-XMAS', classId: '2B', seatNo: 11, seatKey: '2B-11', optionIndex: 0, editCount: 1, updatedAtMs: FIXED_NOW_MS },
    { noticeId: 'N-XMAS', classId: '2B', seatNo: 30, seatKey: '2B-30', optionIndex: 0, editCount: 1, updatedAtMs: FIXED_NOW_MS },
    { noticeId: 'N-OTHER', classId: '2B', seatNo: 2, seatKey: '2B-02', optionIndex: 0, editCount: 1, updatedAtMs: FIXED_NOW_MS },
  );

  const tally2B = computeClassTally(mandatoryNotice, classesMap['2B'], replies);
  assert.equal(tally2B.activeSeatCount, 26);
  assert.equal(tally2B.repliedCount, 2);
  assert.equal(tally2B.unsignedSeats.length, 24);
  assert.equal(tally2B.unsignedSeats.includes(11), false);
  assert.equal(tally2B.rows.some((r) => r.seatNo === 11 || r.seatNo === 30), false);
  assert.equal(tally2B.multiEditCount, 1);
  assert.equal(tally2B.rows.find((r) => r.seatKey === '2B-05').multiEditWarning, true);

  const matrix = computeSchoolMatrix(mandatoryNotice, classesMap, replies);
  assert.equal(Object.keys(matrix.byClass).length, 12);
  assert.equal(matrix.byClass['1A'].applicable, true);
  assert.equal(matrix.byClass['1A'].complete, true);
  assert.equal(matrix.byClass['1A'].unsignedCount, 0);
  assert.equal(matrix.byClass['2B'].complete, false);
  assert.equal(matrix.byClass['2B'].repliedCount, 2);
  assert.equal(matrix.byClass['2B'].unsignedCount, 24);
  assert.equal(matrix.byClass['2B'].multiEditCount, 1);
  assert.equal(matrix.totalActive, 12 * 26);
  assert.equal(matrix.totalReplied, 28);
  assert.equal(matrix.totalUnsigned, 12 * 26 - 28);
  assert.equal(matrix.totalMultiEdit, 1);

  const p2OptIn = {
    id: 'N-CHOIR',
    title: '合唱團練習',
    targetClasses: ['2A', '2B'],
    hasReply: true,
    replyMode: 'opt_in',
    options: ['出席', '請假'],
  };
  const choirReplies = [
    { noticeId: 'N-CHOIR', classId: '2B', seatNo: 4, seatKey: '2B-04', optionIndex: 0, editCount: 1, updatedAtMs: FIXED_NOW_MS },
  ];
  const optInTally = computeClassTally(p2OptIn, classesMap['2B'], choirReplies);
  assert.deepEqual(optInTally.unsignedSeats, []);
  assert.equal(optInTally.rows.length, 1);
  assert.equal(optInTally.rows[0].seatKey, '2B-04');

  const p2Matrix = computeSchoolMatrix(p2OptIn, Object.values(classesMap), choirReplies);
  assert.equal(p2Matrix.byClass['1A'].applicable, false);
  assert.equal(p2Matrix.byClass['1A'].complete, false);
  assert.equal(p2Matrix.byClass['2B'].applicable, true);
  assert.equal(p2Matrix.totalActive, 52);
  assert.equal(p2Matrix.totalReplied, 1);
  assert.equal(p2Matrix.totalUnsigned, 0);
});

test('buildUnsignedChaseText produces zero-name, zero-link Cantonese text for both empty and pending lists', () => {
  const doneText = buildUnsignedChaseText('聖誕聯歡會', '2B', []);
  assert.equal(doneText, '【2B 班回條提示】「聖誕聯歡會」本班有效學號均已有網上紀錄。');
  assert.equal(hasExternalLink(doneText), false);

  const chaseText = buildUnsignedChaseText('聖誕聯歡會', '2b', [15, 3, 7, 3]);
  assert.equal(
    chaseText,
    '【2B 班回條提示】「聖誕聯歡會」以下學號尚未見網上回條紀錄：3 號、7 號、15 號（如已交親簽紙本回條則無須理會；本訊息不附網址連結，請由學校官方入口進入）。',
  );
  assert.equal(hasExternalLink(chaseText), false);
});

test('buildTallyCsv outputs UTF-8 BOM, clean 7-column sorted rows, formula escaping, and zero VLOOKUP row', () => {
  const classesMap = makeTestClassesMap();
  const notice = {
    id: 'N-CSV',
    title: 'CSV 測試',
    targetClasses: ['1A', '2B'],
    hasReply: true,
    replyMode: 'mandatory',
    options: ['=SUM(A1), "特別"', '+確認'],
  };
  const replies = [
    { noticeId: 'N-CSV', classId: '2B', seatNo: 5, seatKey: '2B-05', optionIndex: 0, editCount: 2, updatedAtMs: FIXED_NOW_MS },
    { noticeId: 'N-CSV', classId: '1A', seatNo: 2, seatKey: '1A-02', optionIndex: 1, editCount: 1, updatedAtMs: FIXED_NOW_MS },
  ];

  const csvAll = buildTallyCsv(notice, classesMap, replies, 'ALL');
  assert.equal(csvAll.startsWith('\uFEFF'), true);
  assert.match(csvAll, /^\uFEFF標準配對編號,班別,學號,網上回覆結果,最後紀錄時間,改動次數提示,核對備註\r\n/);
  assert.equal(csvAll.includes('VLOOKUP'), false);
  assert.equal(csvAll.includes('2B-11'), false);
  assert.equal(csvAll.includes('"\'=SUM(A1), ""特別"""'), true);
  assert.equal(csvAll.includes("'+確認"), true);
  assert.match(csvAll, /\r\n2B-05,2B,5,.*,曾改動 2 次，請核對,請與家長或紙本回條核對/);

  const idx1A = csvAll.indexOf('\r\n1A-02,');
  const idx2B = csvAll.indexOf('\r\n2B-05,');
  assert.ok(idx1A > 0 && idx2B > idx1A);

  const csv2B = buildTallyCsv(notice, classesMap, replies, '2B');
  assert.equal(csv2B.includes('1A-02'), false);
  assert.equal(csv2B.includes('2B-05'), true);
  assert.equal(csv2B.includes('VLOOKUP'), false);
});

test('Hong Kong date/time helpers format timestamps, HH:MM:SS clocks, ISO dates, and next school day cleanly', () => {
  assert.equal(formatHkTimestamp(FIXED_NOW_MS), '12月16日 11:30');
  assert.equal(formatHkClockTime(FIXED_NOW_MS), '11:30:05');
  assert.equal(getHkTodayIsoDate(FIXED_NOW_MS), '2026-12-16');

  const utcMidnightRollover = Date.UTC(2026, 0, 5, 16, 5, 9);
  assert.equal(formatHkTimestamp(utcMidnightRollover), '01月06日 00:05');
  assert.equal(formatHkClockTime(utcMidnightRollover), '00:05:09');
  assert.equal(getHkTodayIsoDate(utcMidnightRollover), '2026-01-06');

  assert.equal(formatHkTimestamp(Number.NaN), '');
  assert.equal(formatHkClockTime(Number.NaN), '');
  assert.equal(getHkTodayIsoDate(Number.NaN), '');

  assert.equal(getNextSchoolDayIso('2026-12-17'), '2026-12-18');
  assert.equal(getNextSchoolDayIso('2026-12-18'), '2026-12-21');
  assert.equal(getNextSchoolDayIso('2026-12-19'), '2026-12-21');
  assert.equal(getNextSchoolDayIso('2026-12-20'), '2026-12-21');
  assert.equal(getNextSchoolDayIso('2026-12-21'), '2026-12-22');
  assert.equal(getNextSchoolDayIso('2028-02-28'), '2028-02-29');
  assert.throws(() => getNextSchoolDayIso('2026-02-30'), RangeError);
});

test('static hygiene gate: dist/domain.js has zero plaintext codes, zero Stage 1/2, zero VLOOKUP, zero comments, and zero PII', () => {
  const domainSource = fs.readFileSync(path.join(__dirname, '..', 'dist', 'domain.js'), 'utf8');
  assert.equal(/classCode|SEED_CLASS_SPECS|M7K4|H4P9|R8N3|W6T5|LUAAPS-VIEW|LUAAPS-ADMIN/i.test(domainSource), false);
  assert.equal(/VLOOKUP/i.test(domainSource), false);
  assert.equal(/state\.stage|stage\s*===?\s*[12]/i.test(domainSource), false);
  assert.equal(/sickLeave|schoolBus|passphrase/i.test(domainSource), false);
  assert.equal(/\b[5689]\d{3}\s?\d{4}\b/.test(domainSource), false);
  assert.equal(/陳大文|李小明|張小美|Wong|Chan Tai Man/i.test(domainSource), false);
  assert.equal(/^\s*\/\//m.test(domainSource), false);
  assert.equal(/\/\*/.test(domainSource), false);
});
