export const SCHOOL_INFO = Object.freeze({
  nameZh: '嶺南大學香港同學會小學',
  nameEn: 'Lingnan University Alumni Association (HK) Primary School',
  phone: '2776 8453',
  fax: '2776 8452',
  address: '九龍深水埗白田街三十三號（石硤尾站 A 出口）',
  website: 'https://www.luaaps.edu.hk',
});

export const CLASS_IDS = Object.freeze([
  '1A', '1B', '2A', '2B', '3A', '3B', '4A', '4B', '5A', '5B', '6A', '6B',
]);

const WEEKDAY_LABELS = Object.freeze([
  '星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六',
]);

const SCHOOL_PDF_URL_RE = /^https:\/\/(www\.)?luaaps\.edu\.hk(\/[^\s]*)?$/;
const BODY_EXTERNAL_LINK_RE = /(?:https?:\/\/|www\.|javascript:)/i;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;
const VALID_REPLY_MODES = new Set(['mandatory', 'opt_in']);

const HK_PARTS_FORMATTER = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Hong_Kong',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const SEED_CLASS_SPECS = Object.freeze([
  { classId: '1A', grade: 1, maxSeat: 26, skipSeats: [], classCode: 'H4P9' },
  { classId: '1B', grade: 1, maxSeat: 26, skipSeats: [], classCode: 'R8N3' },
  { classId: '2A', grade: 2, maxSeat: 27, skipSeats: [], classCode: 'W6T5' },
  { classId: '2B', grade: 2, maxSeat: 27, skipSeats: [11], classCode: 'M7K4' },
  { classId: '3A', grade: 3, maxSeat: 28, skipSeats: [], classCode: 'C5V8' },
  { classId: '3B', grade: 3, maxSeat: 27, skipSeats: [9], classCode: 'D9X2' },
  { classId: '4A', grade: 4, maxSeat: 28, skipSeats: [], classCode: 'F3Y7' },
  { classId: '4B', grade: 4, maxSeat: 26, skipSeats: [], classCode: 'J6Z4' },
  { classId: '5A', grade: 5, maxSeat: 29, skipSeats: [14], classCode: 'K2Q8' },
  { classId: '5B', grade: 5, maxSeat: 28, skipSeats: [], classCode: 'L7E5' },
  { classId: '6A', grade: 6, maxSeat: 25, skipSeats: [], classCode: 'N4U9' },
  { classId: '6B', grade: 6, maxSeat: 26, skipSeats: [], classCode: 'P8B6' },
]);

function buildDefaultRegularSchedule() {
  return {
    monToThu: '08:00–15:00',
    friday: '08:00–13:05',
    monToThuDismissal: '15:00',
    fridayDismissal: '13:05',
    weekendLabel: '假期免上課',
    uniformByGrade: {
      1: '按該班時間表穿整齊冬季校服或運動服',
      2: '按該班時間表穿整齊冬季校服或運動服',
      3: '按該班時間表穿整齊冬季校服或運動服',
      4: '按該班時間表穿整齊冬季校服或運動服',
      5: '按該班時間表穿整齊冬季校服或運動服',
      6: '按該班時間表穿整齊冬季校服或運動服',
    },
    defaultNote: '常規上課時間（如有惡劣天氣，請按教育局及學校公布安排）',
  };
}

function buildDefaultClasses() {
  const classes = {};
  for (const spec of SEED_CLASS_SPECS) {
    classes[spec.classId] = {
      classId: spec.classId,
      grade: spec.grade,
      maxSeat: spec.maxSeat,
      skipSeats: [...spec.skipSeats],
      classCode: spec.classCode,
    };
  }
  return classes;
}

function cloneClasses(sourceClasses) {
  const fallback = buildDefaultClasses();
  const result = {};
  for (const classId of CLASS_IDS) {
    const src = sourceClasses?.[classId] ?? fallback[classId];
    const grade = Number.isInteger(src.grade) ? src.grade : fallback[classId].grade;
    const maxSeat = Number.isInteger(src.maxSeat) && src.maxSeat >= 1 ? src.maxSeat : fallback[classId].maxSeat;
    const skipSeats = Array.isArray(src.skipSeats)
      ? [...new Set(src.skipSeats.filter((n) => Number.isInteger(n) && n >= 1))].sort((a, b) => a - b)
      : [];
    const classCode = typeof src.classCode === 'string' && src.classCode.trim()
      ? src.classCode.trim().toUpperCase()
      : fallback[classId].classCode;
    result[classId] = { classId, grade, maxSeat, skipSeats, classCode };
  }
  return result;
}

function cloneRegularSchedule(sourceSchedule) {
  const fallback = buildDefaultRegularSchedule();
  if (!sourceSchedule || typeof sourceSchedule !== 'object') {
    return fallback;
  }
  return {
    monToThu: sourceSchedule.monToThu ?? fallback.monToThu,
    friday: sourceSchedule.friday ?? fallback.friday,
    monToThuDismissal: sourceSchedule.monToThuDismissal ?? fallback.monToThuDismissal,
    fridayDismissal: sourceSchedule.fridayDismissal ?? fallback.fridayDismissal,
    weekendLabel: sourceSchedule.weekendLabel ?? fallback.weekendLabel,
    uniformByGrade: {
      ...fallback.uniformByGrade,
      ...(sourceSchedule.uniformByGrade ?? {}),
    },
    defaultNote: sourceSchedule.defaultNote ?? fallback.defaultNote,
  };
}

function getHkDateParts(ms) {
  const numericMs = Number(ms);
  if (!Number.isFinite(numericMs)) {
    return null;
  }
  const parts = HK_PARTS_FORMATTER.formatToParts(new Date(numericMs));
  const map = {};
  for (const part of parts) {
    if (part.type !== 'literal') {
      map[part.type] = part.value;
    }
  }
  return map;
}

function formatHkCsvTimestamp(ms) {
  const parts = getHkDateParts(ms);
  if (!parts) {
    return '';
  }
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

function parseIsoDateUtc(dateStr) {
  const normalized = String(dateStr ?? '').trim();
  const match = ISO_DATE_RE.exec(normalized);
  if (!match) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return { normalized, dayOfWeek: date.getUTCDay() };
}

function isAllowedSchoolPdfUrl(url) {
  if (!SCHOOL_PDF_URL_RE.test(url)) {
    return false;
  }
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === 'https:' &&
      (parsed.hostname === 'luaaps.edu.hk' || parsed.hostname === 'www.luaaps.edu.hk') &&
      parsed.username === '' &&
      parsed.password === '' &&
      parsed.port === ''
    );
  } catch {
    return false;
  }
}

function sanitizeUserCsvText(value) {
  const str = String(value ?? '');
  return FORMULA_PREFIX_RE.test(str) ? `'${str}` : str;
}

function escapeCsvCell(value) {
  const str = String(value ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function encodeCsvRow(cells) {
  return cells.map(escapeCsvCell).join(',');
}

export function formatSeatKey(classId, seatNo) {
  const normalizedClass = String(classId ?? '').trim().toUpperCase();
  const num = Number(seatNo);
  if (!normalizedClass || !Number.isInteger(num) || num < 1) {
    throw new RangeError(`Invalid seat key input: ${classId}, ${seatNo}`);
  }
  return `${normalizedClass}-${String(num).padStart(2, '0')}`;
}

export function getActiveSeats(classConfig) {
  if (!classConfig || !Number.isInteger(classConfig.maxSeat) || classConfig.maxSeat < 1) {
    return [];
  }
  const skipSet = new Set(
    Array.isArray(classConfig.skipSeats)
      ? classConfig.skipSeats.filter((n) => Number.isInteger(n))
      : [],
  );
  const seats = [];
  for (let seatNo = 1; seatNo <= classConfig.maxSeat; seatNo += 1) {
    if (!skipSet.has(seatNo)) {
      seats.push(seatNo);
    }
  }
  return seats;
}

export function createInitialSeedState(nowMs = Date.now()) {
  const baseMs = Number.isFinite(Number(nowMs)) ? Math.trunc(Number(nowMs)) : Date.now();
  const hourMs = 60 * 60 * 1000;

  const notices = [
    {
      id: 'N-20261215',
      title: '有關 eClass 停機期間彈性校務安排及防騙提醒（模擬通告）',
      grades: [1, 2, 3, 4, 5, 6],
      bodyText: '因應 eClass 系統臨時故障，學校現提供此臨時校務頁供家長查閱放學時間及重要通告。停機期間校務及回條安排將彈性處理，絕不經本頁收取費用或索取個人資料。如有查詢請致電校務處 2776 8453。',
      pdfUrl: 'https://www.luaaps.edu.hk/',
      hasReply: false,
      replyMode: 'none',
      options: [],
      deadlineMs: 0,
      createdAtMs: baseMs - 24 * hourMs,
    },
    {
      id: 'N-20261218',
      title: '聖誕聯歡會及提早放學安排（模擬通告）',
      grades: [1, 2, 3, 4, 5, 6],
      bodyText: '12月18日（星期五）舉行聖誕聯歡會，全校穿便服，上午10時45分提早放學。請家長於截止前點選回條選項；如有食物敏感或特別接送叮囑，請寫於學生手冊或致電校務處 2776 8453。',
      pdfUrl: 'https://www.luaaps.edu.hk/',
      hasReply: true,
      replyMode: 'mandatory',
      options: ['已知悉並參加（家長接回）', '已知悉並參加（照搭校車）', '已知悉，不參加'],
      deadlineMs: baseMs + 48 * hourMs,
      createdAtMs: baseMs - 12 * hourMs,
    },
    {
      id: 'N-20261219-P2',
      title: '小二年級戶外學習日意向回條（模擬通告）',
      grades: [2],
      bodyText: '本通告僅適用於小二年級。請家長於截止前點選是否參加戶外學習日，以便校方預留旅遊巴座位。',
      pdfUrl: 'https://www.luaaps.edu.hk/',
      hasReply: true,
      replyMode: 'mandatory',
      options: ['參加活動', '不參加活動'],
      deadlineMs: baseMs + 72 * hourMs,
      createdAtMs: baseMs - 6 * hourMs,
    },
    {
      id: 'N-20261220-CHOIR',
      title: '學校合唱團假期練習回條（自由報名模擬）',
      grades: [3, 4, 5, 6],
      bodyText: '只限小三至小六合唱團成員填寫，非團員無須回覆。',
      pdfUrl: 'https://www.luaaps.edu.hk/',
      hasReply: true,
      replyMode: 'opt_in',
      options: ['團員出席練習', '團員請假'],
      deadlineMs: baseMs + 72 * hourMs,
      createdAtMs: baseMs - 3 * hourMs,
    },
  ];

  const seedReplies = [
    { noticeId: 'N-20261218', classId: '2B', seatNo: 1, optionIndex: 0, editCount: 1, offsetMin: 180 },
    { noticeId: 'N-20261218', classId: '2B', seatNo: 2, optionIndex: 1, editCount: 1, offsetMin: 165 },
    { noticeId: 'N-20261218', classId: '2B', seatNo: 4, optionIndex: 0, editCount: 1, offsetMin: 140 },
    { noticeId: 'N-20261218', classId: '2B', seatNo: 5, optionIndex: 0, editCount: 2, offsetMin: 95 },
    { noticeId: 'N-20261218', classId: '2B', seatNo: 8, optionIndex: 2, editCount: 1, offsetMin: 80 },
    { noticeId: 'N-20261218', classId: '2B', seatNo: 12, optionIndex: 1, editCount: 1, offsetMin: 60 },
    { noticeId: 'N-20261218', classId: '2B', seatNo: 15, optionIndex: 0, editCount: 1, offsetMin: 40 },
    { noticeId: 'N-20261218', classId: '2B', seatNo: 20, optionIndex: 0, editCount: 1, offsetMin: 20 },
    { noticeId: 'N-20261220-CHOIR', classId: '3A', seatNo: 4, optionIndex: 0, editCount: 1, offsetMin: 75 },
    { noticeId: 'N-20261220-CHOIR', classId: '5A', seatNo: 8, optionIndex: 1, editCount: 1, offsetMin: 35 },
  ];

  const replies = {};
  for (const item of seedReplies) {
    const seatKey = formatSeatKey(item.classId, item.seatNo);
    const key = `${item.noticeId}__${seatKey}`;
    replies[key] = {
      noticeId: item.noticeId,
      classId: item.classId,
      seatNo: item.seatNo,
      seatKey,
      optionIndex: item.optionIndex,
      editCount: item.editCount,
      updatedAtMs: baseMs - item.offsetMin * 60 * 1000,
    };
  }

  return {
    version: 1,
    stage: 2,
    showLogo: true,
    showDemoBadge: true,
    regularSchedule: buildDefaultRegularSchedule(),
    scheduleExceptions: [
      {
        id: 'EX-20261218',
        dateStr: '2026-12-18',
        grades: [1, 2, 3, 4, 5, 6],
        dismissalTime: '10:45 提早放學',
        uniform: '穿便服',
        note: '聖誕聯歡會（模擬示範）',
      },
    ],
    classes: buildDefaultClasses(),
    notices,
    replies,
  };
}

export function createCleanEmptyState(baseState) {
  return {
    version: baseState?.version ?? 1,
    stage: baseState?.stage === 1 ? 1 : 2,
    showLogo: typeof baseState?.showLogo === 'boolean' ? baseState.showLogo : true,
    showDemoBadge: typeof baseState?.showDemoBadge === 'boolean' ? baseState.showDemoBadge : true,
    regularSchedule: cloneRegularSchedule(baseState?.regularSchedule),
    scheduleExceptions: [],
    classes: cloneClasses(baseState?.classes),
    notices: [],
    replies: {},
  };
}

export function resolveScheduleForGrade(state, grade, dateStr) {
  const parsed = parseIsoDateUtc(dateStr);
  if (!parsed) {
    throw new RangeError(`Invalid YYYY-MM-DD dateStr: ${dateStr}`);
  }
  const gradeNum = Number(grade);
  const { normalized, dayOfWeek } = parsed;
  const weekdayLabel = WEEKDAY_LABELS[dayOfWeek];
  const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;
  const regular = cloneRegularSchedule(state?.regularSchedule);
  const regularUniform = regular.uniformByGrade[gradeNum] ?? regular.uniformByGrade[1];

  const exceptions = Array.isArray(state?.scheduleExceptions) ? state.scheduleExceptions : [];
  const matchedException = exceptions.find((item) => {
    if (!item || typeof item !== 'object') {
      return false;
    }
    const exDate = String(item.dateStr ?? item.date ?? '').trim();
    return exDate === normalized && Array.isArray(item.grades) && item.grades.includes(gradeNum);
  });

  if (matchedException) {
    return {
      dateStr: normalized,
      weekdayLabel,
      dismissalTime: String(matchedException.dismissalTime ?? '').trim() || regular.monToThuDismissal,
      uniform: String(matchedException.uniform ?? '').trim() || regularUniform,
      note: String(matchedException.note ?? '').trim(),
      isException: true,
      isWeekend,
    };
  }

  if (isWeekend) {
    return {
      dateStr: normalized,
      weekdayLabel,
      dismissalTime: regular.weekendLabel,
      uniform: '無須穿校服',
      note: '週末假期，無須上課',
      isException: false,
      isWeekend: true,
    };
  }

  const dismissalTime = dayOfWeek === 5 ? regular.fridayDismissal : regular.monToThuDismissal;
  return {
    dateStr: normalized,
    weekdayLabel,
    dismissalTime,
    uniform: regularUniform,
    note: regular.defaultNote,
    isException: false,
    isWeekend: false,
  };
}

export function validateNoticeInput(rawInput) {
  if (!rawInput || typeof rawInput !== 'object') {
    return { ok: false, error: '通告資料格式無效' };
  }

  const title = typeof rawInput.title === 'string' ? rawInput.title.trim() : '';
  if (title.length < 2 || title.length > 120) {
    return { ok: false, error: '通告標題須為 2 至 120 字' };
  }

  if (!Array.isArray(rawInput.grades) || rawInput.grades.length === 0) {
    return { ok: false, error: '請至少選擇一個適用年級（小一至小六）' };
  }
  const normalizedGrades = [];
  for (const g of rawInput.grades) {
    const num = Number(g);
    if (!Number.isInteger(num) || num < 1 || num > 6) {
      return { ok: false, error: '適用年級只限小一至小六（1 至 6）' };
    }
    if (!normalizedGrades.includes(num)) {
      normalizedGrades.push(num);
    }
  }
  normalizedGrades.sort((a, b) => a - b);

  const bodyText = rawInput.bodyText == null ? '' : String(rawInput.bodyText).trim();
  if (bodyText.length > 1200) {
    return { ok: false, error: '通告內文不可超過 1200 字' };
  }
  if (BODY_EXTERNAL_LINK_RE.test(bodyText)) {
    return { ok: false, error: '為防詐騙，通告內文不可貼上外部網址或連結' };
  }

  const pdfUrl = rawInput.pdfUrl == null ? '' : String(rawInput.pdfUrl).trim();
  if (pdfUrl && !isAllowedSchoolPdfUrl(pdfUrl)) {
    return { ok: false, error: '官方通告連結只限學校網站（https://www.luaaps.edu.hk/...）' };
  }

  const hasReply = Boolean(rawInput.hasReply);
  let replyMode = 'none';
  let options = [];
  let deadlineMs = 0;

  if (hasReply) {
    if (!VALID_REPLY_MODES.has(rawInput.replyMode)) {
      return { ok: false, error: '請選擇點算模式（全班必覆或自由報名）' };
    }
    replyMode = rawInput.replyMode;

    if (!Array.isArray(rawInput.options)) {
      return { ok: false, error: '回條選項須為 2 至 4 個非空白項目' };
    }
    const trimmedOptions = [];
    for (const rawOpt of rawInput.options) {
      if (typeof rawOpt !== 'string') {
        return { ok: false, error: '回條選項必須為文字' };
      }
      const trimmed = rawOpt.trim();
      if (!trimmed) {
        continue;
      }
      if (trimmed.length > 40) {
        return { ok: false, error: '每個回條選項不可超過 40 字' };
      }
      if (BODY_EXTERNAL_LINK_RE.test(trimmed)) {
        return { ok: false, error: '回條選項不可包含網址連結' };
      }
      trimmedOptions.push(trimmed);
    }
    if (trimmedOptions.length < 2 || trimmedOptions.length > 4) {
      return { ok: false, error: '回條選項須為 2 至 4 個非空白項目' };
    }
    if (new Set(trimmedOptions).size !== trimmedOptions.length) {
      return { ok: false, error: '回條選項不可重複' };
    }
    options = trimmedOptions;

    if (
      typeof rawInput.deadlineMs !== 'number' ||
      !Number.isFinite(rawInput.deadlineMs) ||
      rawInput.deadlineMs <= 0
    ) {
      return { ok: false, error: '請設定有效的回條截止時間' };
    }
    deadlineMs = Math.trunc(rawInput.deadlineMs);
  }

  const rawId = typeof rawInput.id === 'string' ? rawInput.id.trim() : '';
  const createdAtMs =
    typeof rawInput.createdAtMs === 'number' &&
    Number.isFinite(rawInput.createdAtMs) &&
    rawInput.createdAtMs > 0
      ? Math.trunc(rawInput.createdAtMs)
      : Date.now();
  const id = rawId || `N-${createdAtMs}`;

  return {
    ok: true,
    notice: {
      id,
      title,
      grades: normalizedGrades,
      bodyText,
      pdfUrl,
      hasReply,
      replyMode,
      options,
      deadlineMs,
      createdAtMs,
    },
  };
}

export function verifyClassCode(state, classId, codeInput) {
  if (!state || !state.classes || typeof classId !== 'string' || typeof codeInput !== 'string') {
    return false;
  }
  const normalizedClass = classId.trim().toUpperCase();
  const expected = state.classes[normalizedClass]?.classCode;
  if (typeof expected !== 'string' || !expected.trim()) {
    return false;
  }
  const actual = codeInput.trim().toUpperCase();
  return actual.length > 0 && actual === expected.trim().toUpperCase();
}

export function applyReplySubmission(state, { noticeId, classId, seatNo, optionIndex, nowMs = Date.now() } = {}) {
  if (!state || state.stage !== 2) {
    return { ok: false, error: '目前為第一階段純睇模式，暫未開放網上提交回條' };
  }

  const notice = Array.isArray(state.notices)
    ? state.notices.find((item) => item && item.id === noticeId)
    : null;
  if (!notice) {
    return { ok: false, error: '找不到相關通告' };
  }
  if (!notice.hasReply) {
    return { ok: false, error: '此通告為純通知，無須提交回條' };
  }

  const normalizedClass = String(classId ?? '').trim().toUpperCase();
  const classConfig = state.classes?.[normalizedClass];
  if (!classConfig) {
    return { ok: false, error: '班別資料無效' };
  }
  if (!Array.isArray(notice.grades) || !notice.grades.includes(classConfig.grade)) {
    return { ok: false, error: `此通告不適用於 ${normalizedClass} 班` };
  }

  const numericSeat = Number(seatNo);
  if (!Number.isInteger(numericSeat) || numericSeat < 1) {
    return { ok: false, error: '學號無效' };
  }
  const activeSeats = getActiveSeats(classConfig);
  if (!activeSeats.includes(numericSeat)) {
    return {
      ok: false,
      error: `學號 ${formatSeatKey(normalizedClass, numericSeat)} 不在有效名單內（或屬退學空號）`,
    };
  }

  const timestampMs = Number(nowMs);
  if (!Number.isFinite(timestampMs) || !Number.isFinite(notice.deadlineMs) || timestampMs > notice.deadlineMs) {
    return { ok: false, error: '此回條已過截止時間，系統已自動鎖定；如有需要請致電校務處 2776 8453' };
  }

  if (
    !Number.isInteger(optionIndex) ||
    !Array.isArray(notice.options) ||
    optionIndex < 0 ||
    optionIndex >= notice.options.length
  ) {
    return { ok: false, error: '請選擇有效的回條選項' };
  }

  const seatKey = formatSeatKey(normalizedClass, numericSeat);
  const replyKey = `${notice.id}__${seatKey}`;
  const existing = state.replies?.[replyKey];
  const editCount = existing && Number.isInteger(existing.editCount) && existing.editCount >= 1
    ? existing.editCount + 1
    : 1;

  const record = {
    noticeId: notice.id,
    classId: normalizedClass,
    seatNo: numericSeat,
    seatKey,
    optionIndex,
    editCount,
    updatedAtMs: Math.trunc(timestampMs),
  };

  const nextState = {
    ...state,
    replies: {
      ...(state.replies ?? {}),
      [replyKey]: record,
    },
  };

  return { ok: true, nextState, record };
}

export function computeClassTally(state, noticeId, classId) {
  const normalizedClass = String(classId ?? '').trim().toUpperCase();
  const classConfig = state?.classes?.[normalizedClass] ?? null;
  const notice = Array.isArray(state?.notices)
    ? state.notices.find((item) => item && item.id === noticeId)
    : null;

  const activeSeats = classConfig ? getActiveSeats(classConfig) : [];
  const options = Array.isArray(notice?.options) ? notice.options : [];
  const optionCounts = options.map((label, optionIndex) => ({
    optionIndex,
    label,
    count: 0,
  }));

  if (
    !classConfig ||
    !notice ||
    !notice.hasReply ||
    !Array.isArray(notice.grades) ||
    !notice.grades.includes(classConfig.grade)
  ) {
    return {
      classId: normalizedClass,
      noticeId: String(noticeId ?? ''),
      replyMode: notice?.replyMode ?? 'none',
      activeSeatCount: activeSeats.length,
      repliedCount: 0,
      unsignedSeats: [],
      optionCounts,
      multiEditCount: 0,
      rows: [],
    };
  }

  const replyMode = notice.replyMode === 'opt_in' ? 'opt_in' : 'mandatory';
  const replies = state?.replies ?? {};
  const unsignedSeats = [];
  const rows = [];
  let repliedCount = 0;
  let multiEditCount = 0;

  for (const seatNo of activeSeats) {
    const seatKey = formatSeatKey(normalizedClass, seatNo);
    const reply = replies[`${notice.id}__${seatKey}`] ?? null;
    const isValidReply = Boolean(
      reply &&
      Number.isInteger(reply.optionIndex) &&
      reply.optionIndex >= 0 &&
      reply.optionIndex < options.length,
    );

    if (isValidReply) {
      repliedCount += 1;
      optionCounts[reply.optionIndex].count += 1;
      const editCount = Number.isInteger(reply.editCount) && reply.editCount >= 1 ? reply.editCount : 1;
      const multiEditWarning = editCount >= 2;
      if (multiEditWarning) {
        multiEditCount += 1;
      }
      rows.push({
        classId: normalizedClass,
        seatNo,
        seatKey,
        replied: true,
        optionIndex: reply.optionIndex,
        optionLabel: options[reply.optionIndex],
        editCount,
        multiEditWarning,
        updatedAtMs: reply.updatedAtMs,
        updatedAtLabel: formatHkTimestamp(reply.updatedAtMs),
      });
    } else if (replyMode === 'mandatory') {
      unsignedSeats.push(seatNo);
      rows.push({
        classId: normalizedClass,
        seatNo,
        seatKey,
        replied: false,
        optionIndex: null,
        optionLabel: '',
        editCount: 0,
        multiEditWarning: false,
        updatedAtMs: null,
        updatedAtLabel: '',
      });
    }
  }

  return {
    classId: normalizedClass,
    noticeId: notice.id,
    replyMode,
    activeSeatCount: activeSeats.length,
    repliedCount,
    unsignedSeats: replyMode === 'opt_in' ? [] : unsignedSeats,
    optionCounts,
    multiEditCount,
    rows,
  };
}

export function buildTallyCsv(state, noticeId, classFilter = 'ALL') {
  const header = ['標準配對編號', '班別', '學號', '網上回覆結果', '最後紀錄時間', '改動次數提示', '對號提示'];
  const lines = [encodeCsvRow(header)];

  const notice = Array.isArray(state?.notices)
    ? state.notices.find((item) => item && item.id === noticeId)
    : null;
  const normalizedFilter = String(classFilter ?? 'ALL').trim().toUpperCase() || 'ALL';

  const targetClassIds = [];
  if (notice && notice.hasReply) {
    if (normalizedFilter === 'ALL') {
      for (const cid of CLASS_IDS) {
        const cfg = state?.classes?.[cid];
        if (cfg && Array.isArray(notice.grades) && notice.grades.includes(cfg.grade)) {
          targetClassIds.push(cid);
        }
      }
    } else if (state?.classes?.[normalizedFilter]) {
      const cfg = state.classes[normalizedFilter];
      if (Array.isArray(notice.grades) && notice.grades.includes(cfg.grade)) {
        targetClassIds.push(normalizedFilter);
      }
    }
  }

  for (const cid of targetClassIds) {
    const tally = computeClassTally(state, noticeId, cid);
    for (const row of tally.rows) {
      const replyText = row.replied
        ? sanitizeUserCsvText(row.optionLabel)
        : '未見網上紀錄（請核對紙本）';
      const timeText = row.replied ? formatHkCsvTimestamp(row.updatedAtMs) : '';
      const editHint = row.multiEditWarning
        ? `曾改動 ${row.editCount} 次，請核對`
        : row.replied
          ? '已提交 1 次'
          : '';
      const matchHint = row.replied
        ? row.multiEditWarning
          ? '請與家長或紙本回條核對'
          : '請以標準配對編號自動對號'
        : '紙本與網上紀錄如有出入，一律以親簽紙本為準';

      lines.push(
        encodeCsvRow([
          row.seatKey,
          row.classId,
          String(row.seatNo),
          replyText,
          timeText,
          editHint,
          matchHint,
        ]),
      );
    }
  }

  const exampleClass = normalizedFilter === 'ALL' ? '2B' : normalizedFilter;
  const vlookupGuide = `公式參考：=IFERROR(VLOOKUP("${exampleClass}-"&TEXT(A2,"00"),$A:$D,4,FALSE),"未見網上紀錄（請核對紙本）")`;
  lines.push(
    encodeCsvRow([
      '# 對號指引',
      '',
      '',
      'Excel 自動對號公式（貼於學校名冊旁空白欄，免受退學刪行錯位影響）',
      '',
      '',
      vlookupGuide,
    ]),
  );

  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export function formatHkTimestamp(ms) {
  const parts = getHkDateParts(ms);
  if (!parts) {
    return '';
  }
  return `${parts.month}月${parts.day}日 ${parts.hour}:${parts.minute}`;
}
