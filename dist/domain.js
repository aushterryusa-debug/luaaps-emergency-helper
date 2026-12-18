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

export const TEAM_SCOPES = Object.freeze([
  Object.freeze({ scopeId: 'CHOIR', label: '學校合唱團' }),
  Object.freeze({ scopeId: 'TRACK', label: '田徑校隊' }),
]);

export const GRADE_LABELS = Object.freeze({
  1: '小一',
  2: '小二',
  3: '小三',
  4: '小四',
  5: '小五',
  6: '小六',
});

export const DEFAULT_REGULAR_SCHEDULE = Object.freeze({
  monToThu: '08:00–15:00',
  friday: '08:00–13:05',
  monToThuDismissal: '15:00',
  fridayDismissal: '13:05',
  weekendLabel: '假期免上課',
  uniformNote: '按該班時間表穿整齊校服或運動服',
  defaultNote: '常規上課時間（如有惡劣天氣，請按教育局及學校公布安排）',
});

const CLASS_ID_SET = new Set(CLASS_IDS);
const TEAM_SCOPE_MAP = new Map(TEAM_SCOPES.map((item) => [item.scopeId, item.label]));
const WEEKDAY_LABELS = Object.freeze([
  '星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六',
]);

const SCHOOL_PDF_URL_RE = /^https:\/\/(www\.)?luaaps\.edu\.hk(\/[^\s]*)?$/;
const EXTERNAL_LINK_RE = /(?:https?:\/\/|www\.|javascript:)/i;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;
const VALID_CATEGORIES = new Set(['notice', 'homework']);
const VALID_REPLY_MODES = new Set(['mandatory', 'opt_in']);
const LOCKED_OPTIONS_ERROR = '已有家長提交回條，選項文字已鎖定以防錯配；您仍可修改標題、內文、官網連結、截止時間或封存通告。';

const HK_PARTS_FORMATTER = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Hong_Kong',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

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
  return { normalized, date, dayOfWeek: date.getUTCDay() };
}

function normalizeClassSubset(rawList) {
  if (!Array.isArray(rawList) || rawList.length === 0) {
    return null;
  }
  const set = new Set();
  for (const item of rawList) {
    const cid = typeof item === 'string' ? item.trim().toUpperCase() : '';
    if (!CLASS_ID_SET.has(cid)) {
      return null;
    }
    set.add(cid);
  }
  return CLASS_IDS.filter((cid) => set.has(cid));
}

function resolveClassesLookup(classesMap) {
  if (Array.isArray(classesMap)) {
    const lookup = {};
    for (const item of classesMap) {
      if (item && typeof item === 'object') {
        const cid = String(item.classId ?? '').trim().toUpperCase();
        if (CLASS_ID_SET.has(cid)) {
          lookup[cid] = { ...item, classId: cid };
        }
      }
    }
    return lookup;
  }
  if (classesMap && typeof classesMap === 'object') {
    const lookup = {};
    for (const cid of CLASS_IDS) {
      if (classesMap[cid] && typeof classesMap[cid] === 'object') {
        lookup[cid] = { ...classesMap[cid], classId: cid };
      }
    }
    return lookup;
  }
  return {};
}

function resolveRegularSchedule(settings) {
  const src = settings?.regularSchedule && typeof settings.regularSchedule === 'object'
    ? settings.regularSchedule
    : settings && typeof settings === 'object' && ('monToThuDismissal' in settings || 'uniformNote' in settings)
      ? settings
      : {};
  return {
    monToThu: String(src.monToThu ?? '').trim() || DEFAULT_REGULAR_SCHEDULE.monToThu,
    friday: String(src.friday ?? '').trim() || DEFAULT_REGULAR_SCHEDULE.friday,
    monToThuDismissal: String(src.monToThuDismissal ?? '').trim() || DEFAULT_REGULAR_SCHEDULE.monToThuDismissal,
    fridayDismissal: String(src.fridayDismissal ?? '').trim() || DEFAULT_REGULAR_SCHEDULE.fridayDismissal,
    weekendLabel: String(src.weekendLabel ?? '').trim() || DEFAULT_REGULAR_SCHEDULE.weekendLabel,
    uniformNote: String(src.uniformNote ?? '').trim() || DEFAULT_REGULAR_SCHEDULE.uniformNote,
    defaultNote: String(src.defaultNote ?? '').trim() || DEFAULT_REGULAR_SCHEDULE.defaultNote,
  };
}

function arraysEqual(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

function sanitizeCsvText(value) {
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

export function classIdToGrade(classId) {
  if (typeof classId !== 'string') {
    return null;
  }
  const normalized = classId.trim().toUpperCase();
  if (!CLASS_ID_SET.has(normalized)) {
    return null;
  }
  return Number(normalized[0]);
}

export function formatSeatKey(classId, seatNo) {
  const normalizedClass = typeof classId === 'string' ? classId.trim().toUpperCase() : '';
  const validSeatInput = typeof seatNo === 'number' || (typeof seatNo === 'string' && seatNo.trim() !== '');
  const num = validSeatInput ? Number(seatNo) : Number.NaN;
  if (!CLASS_ID_SET.has(normalizedClass) || !Number.isInteger(num) || num < 1) {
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

export function isAllowedSchoolPdfUrl(url) {
  if (typeof url !== 'string') {
    return false;
  }
  if (url === '') {
    return true;
  }
  if (/\s/.test(url) || !SCHOOL_PDF_URL_RE.test(url)) {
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

export function hasExternalLink(text) {
  return EXTERNAL_LINK_RE.test(String(text ?? ''));
}

export function formatTargetsLabel(targetClasses, teamScope = '') {
  const normalizedTeam = typeof teamScope === 'string' ? teamScope.trim().toUpperCase() : '';
  if (normalizedTeam) {
    return TEAM_SCOPE_MAP.get(normalizedTeam) ?? normalizedTeam;
  }
  if (!Array.isArray(targetClasses) || targetClasses.length === 0) {
    return '';
  }
  const rawUpper = targetClasses.map((c) => String(c ?? '').trim().toUpperCase());
  if (rawUpper.includes('ALL')) {
    return '全校（1A–6B）';
  }
  const set = new Set(rawUpper.filter((c) => CLASS_ID_SET.has(c)));
  const ordered = CLASS_IDS.filter((cid) => set.has(cid));
  if (ordered.length === 0) {
    return '';
  }
  if (ordered.length === CLASS_IDS.length) {
    return '全校（1A–6B）';
  }
  const completeGrades = [];
  let allCompletePairs = true;
  for (let grade = 1; grade <= 6; grade += 1) {
    const hasA = set.has(`${grade}A`);
    const hasB = set.has(`${grade}B`);
    if (hasA && hasB) {
      completeGrades.push(grade);
    } else if (hasA || hasB) {
      allCompletePairs = false;
      break;
    }
  }
  if (allCompletePairs && completeGrades.length > 0) {
    const gradeText = completeGrades.map((g) => GRADE_LABELS[g]).join('、');
    return `${gradeText}（${ordered.join('、')}）`;
  }
  if (ordered.length === 1) {
    return `${ordered[0]} 班`;
  }
  return ordered.join('、');
}

export function resolveScheduleForClass(settings, exceptions, classId, dateStr) {
  const parsed = parseIsoDateUtc(dateStr);
  if (!parsed) {
    throw new RangeError(`Invalid YYYY-MM-DD dateStr: ${dateStr}`);
  }
  const normalizedClass = String(classId ?? '').trim().toUpperCase();
  const { normalized, dayOfWeek } = parsed;
  const weekdayLabel = WEEKDAY_LABELS[dayOfWeek];
  const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;
  const regular = resolveRegularSchedule(settings);

  const list = Array.isArray(exceptions) ? exceptions : [];
  let bestException = null;
  let bestUpdated = -Infinity;

  for (const item of list) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    const exDate = String(item.dateStr ?? '').trim();
    if (exDate !== normalized) {
      continue;
    }
    const targets = Array.isArray(item.targetClasses)
      ? item.targetClasses.map((c) => String(c ?? '').trim().toUpperCase())
      : [];
    const matches = !normalizedClass || normalizedClass === 'ALL'
      ? targets.includes('ALL') || CLASS_IDS.every((cid) => targets.includes(cid))
      : targets.includes('ALL') || targets.includes(normalizedClass);
    if (!matches) {
      continue;
    }
    const updated = Number.isFinite(Number(item.updatedAtMs)) ? Number(item.updatedAtMs) : 0;
    if (updated >= bestUpdated) {
      bestUpdated = updated;
      bestException = item;
    }
  }

  if (bestException) {
    const fallbackDismissal = dayOfWeek === 5 ? regular.fridayDismissal : regular.monToThuDismissal;
    return {
      dateStr: normalized,
      weekdayLabel,
      dismissalTime: String(bestException.dismissalTime ?? '').trim() || fallbackDismissal,
      uniform: String(bestException.uniform ?? '').trim() || regular.uniformNote,
      note: String(bestException.note ?? '').trim(),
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

  return {
    dateStr: normalized,
    weekdayLabel,
    dismissalTime: dayOfWeek === 5 ? regular.fridayDismissal : regular.monToThuDismissal,
    uniform: regular.uniformNote,
    note: regular.defaultNote,
    isException: false,
    isWeekend: false,
  };
}

export function validateNoticePayload(
  rawInput,
  {
    actorRole,
    actorScope,
    actorLabel,
    existingNotice = null,
    existingReplyCount = 0,
    nowMs = Date.now(),
  } = {},
) {
  if (!rawInput || typeof rawInput !== 'object') {
    return { ok: false, error: '通告資料格式無效' };
  }
  if (actorRole !== 'admin' && actorRole !== 'teacher') {
    return { ok: false, error: '操作身份無效' };
  }

  const scope = typeof actorScope === 'string' ? actorScope.trim().toUpperCase() : '';
  const label = typeof actorLabel === 'string' ? actorLabel.trim() : '';
  const timestampMs = Number.isFinite(Number(nowMs)) && Number(nowMs) > 0 ? Math.trunc(Number(nowMs)) : Date.now();

  const rawCategory = rawInput.category === undefined
    ? (existingNotice?.category ?? 'notice')
    : (rawInput.category === null || rawInput.category === '' ? 'notice' : String(rawInput.category).trim());
  if (!VALID_CATEGORIES.has(rawCategory)) {
    return { ok: false, error: '分類只限「校務通告」或「功課／提醒」' };
  }

  const titleSrc = rawInput.title === undefined ? existingNotice?.title : rawInput.title;
  const title = typeof titleSrc === 'string' ? titleSrc.trim() : '';
  if (title.length < 2 || title.length > 120) {
    return { ok: false, error: '標題須為 2 至 120 字' };
  }
  if (hasExternalLink(title)) {
    return { ok: false, error: '為防詐騙，標題不可包含外部網址或連結' };
  }

  const bodySrc = rawInput.bodyText === undefined ? (existingNotice?.bodyText ?? '') : rawInput.bodyText;
  const bodyText = bodySrc == null ? '' : String(bodySrc).trim();
  if (bodyText.length > 1200) {
    return { ok: false, error: '內文不可超過 1200 字' };
  }
  if (hasExternalLink(bodyText)) {
    return { ok: false, error: '為防詐騙，內文不可貼上外部網址或連結' };
  }

  const pdfSrc = rawInput.pdfUrl === undefined ? (existingNotice?.pdfUrl ?? '') : rawInput.pdfUrl;
  const pdfUrl = pdfSrc == null ? '' : String(pdfSrc).trim();
  if (!isAllowedSchoolPdfUrl(pdfUrl)) {
    return { ok: false, error: '官方通告連結只限學校網站（https://www.luaaps.edu.hk/...）' };
  }

  let targetClasses = [];
  let teamScope = '';
  const isClassTeacher = actorRole === 'teacher' && CLASS_ID_SET.has(scope);
  const isTeamTeacher = actorRole === 'teacher' && TEAM_SCOPE_MAP.has(scope);

  if (actorRole === 'teacher') {
    if (!isClassTeacher && !isTeamTeacher) {
      return { ok: false, error: '老師權限範圍無效' };
    }
    if (isClassTeacher) {
      const requestedTeam = rawInput.teamScope === undefined
        ? String(existingNotice?.teamScope ?? '').trim().toUpperCase()
        : String(rawInput.teamScope ?? '').trim().toUpperCase();
      if (requestedTeam !== '') {
        return { ok: false, error: '班主任只可發佈本班事項，不可指定校隊組別' };
      }
      if (rawInput.targetClasses === undefined || rawInput.targetClasses === null) {
        targetClasses = [scope];
      } else {
        const normalizedTargets = normalizeClassSubset(rawInput.targetClasses);
        if (!normalizedTargets || normalizedTargets.length !== 1 || normalizedTargets[0] !== scope) {
          return { ok: false, error: `班主任只可發佈給 ${scope} 班，不可跨班發佈` };
        }
        targetClasses = [scope];
      }
      teamScope = '';
    } else {
      const requestedTeam = rawInput.teamScope === undefined
        ? String(existingNotice?.teamScope ?? scope).trim().toUpperCase()
        : String(rawInput.teamScope ?? '').trim().toUpperCase();
      if (requestedTeam !== '' && requestedTeam !== scope) {
        return { ok: false, error: '校隊老師只可發佈所屬校隊事項' };
      }
      teamScope = scope;
      const targetsSrc = rawInput.targetClasses === undefined
        ? existingNotice?.targetClasses
        : rawInput.targetClasses;
      if (targetsSrc === undefined || targetsSrc === null || (Array.isArray(targetsSrc) && targetsSrc.length === 0)) {
        targetClasses = [...CLASS_IDS];
      } else {
        const normalizedTargets = normalizeClassSubset(targetsSrc);
        if (!normalizedTargets) {
          return { ok: false, error: '適用班別無效，請選擇有效班別（1A 至 6B）' };
        }
        targetClasses = normalizedTargets;
      }
    }
  } else {
    const requestedTeam = rawInput.teamScope === undefined
      ? String(existingNotice?.teamScope ?? '').trim().toUpperCase()
      : String(rawInput.teamScope ?? '').trim().toUpperCase();
    if (requestedTeam !== '' && !TEAM_SCOPE_MAP.has(requestedTeam)) {
      return { ok: false, error: '校隊組別無效' };
    }
    teamScope = requestedTeam;
    const targetsSrc = rawInput.targetClasses === undefined
      ? existingNotice?.targetClasses
      : rawInput.targetClasses;
    const normalizedTargets = normalizeClassSubset(targetsSrc);
    if (!normalizedTargets) {
      return { ok: false, error: '請至少選擇一個有效適用班別（1A 至 6B）' };
    }
    targetClasses = normalizedTargets;
  }

  const hasReply = rawInput.hasReply === undefined
    ? Boolean(existingNotice?.hasReply)
    : Boolean(rawInput.hasReply);
  const lockedByReplies = Boolean(existingNotice) && Number(existingReplyCount) > 0;

  if (lockedByReplies && hasReply !== Boolean(existingNotice.hasReply)) {
    return { ok: false, error: LOCKED_OPTIONS_ERROR };
  }

  let replyMode = 'none';
  let options = [];
  let deadlineMs = 0;

  if (hasReply) {
    const modeSrc = rawInput.replyMode === undefined ? existingNotice?.replyMode : rawInput.replyMode;
    replyMode = isTeamTeacher ? 'opt_in' : modeSrc;
    if (!VALID_REPLY_MODES.has(replyMode)) {
      return { ok: false, error: '請選擇點算模式（全班必覆或自由報名）' };
    }
    if (lockedByReplies && replyMode !== (existingNotice.replyMode ?? 'none')) {
      return { ok: false, error: LOCKED_OPTIONS_ERROR };
    }

    const optionsSrc = rawInput.options === undefined ? existingNotice?.options : rawInput.options;
    if (!Array.isArray(optionsSrc)) {
      if (lockedByReplies) {
        return { ok: false, error: LOCKED_OPTIONS_ERROR };
      }
      return { ok: false, error: '回條選項須為 2 至 4 個非空白項目' };
    }
    const trimmedOptions = [];
    for (const rawOpt of optionsSrc) {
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
      if (hasExternalLink(trimmed)) {
        return { ok: false, error: '回條選項不可包含網址連結' };
      }
      trimmedOptions.push(trimmed);
    }

    if (lockedByReplies) {
      const existingOptions = Array.isArray(existingNotice.options)
        ? existingNotice.options.map((opt) => String(opt ?? '').trim())
        : [];
      if (!arraysEqual(trimmedOptions, existingOptions)) {
        return { ok: false, error: LOCKED_OPTIONS_ERROR };
      }
    }

    if (trimmedOptions.length < 2 || trimmedOptions.length > 4) {
      return { ok: false, error: '回條選項須為 2 至 4 個非空白項目' };
    }
    if (new Set(trimmedOptions).size !== trimmedOptions.length) {
      return { ok: false, error: '回條選項不可重複' };
    }
    options = trimmedOptions;

    const deadlineSrc = rawInput.deadlineMs === undefined ? existingNotice?.deadlineMs : rawInput.deadlineMs;
    if (typeof deadlineSrc !== 'number' || !Number.isFinite(deadlineSrc) || deadlineSrc <= 0) {
      return { ok: false, error: '請設定有效的回條截止時間' };
    }
    deadlineMs = Math.trunc(deadlineSrc);
  }

  const archived = Boolean(rawInput.archived ?? existingNotice?.archived ?? false);

  if (existingNotice) {
    return {
      ok: true,
      notice: {
        id: existingNotice.id,
        title,
        targetClasses,
        teamScope,
        authorLabel: existingNotice.authorLabel,
        authorScope: existingNotice.authorScope,
        category: rawCategory,
        bodyText,
        pdfUrl,
        hasReply,
        replyMode,
        options,
        deadlineMs,
        archived,
        createdAtMs: existingNotice.createdAtMs,
        updatedAtMs: timestampMs,
      },
    };
  }

  const rawId = typeof rawInput.id === 'string' ? rawInput.id.trim() : '';
  const createdAtMs = typeof rawInput.createdAtMs === 'number' &&
    Number.isFinite(rawInput.createdAtMs) &&
    rawInput.createdAtMs > 0
    ? Math.trunc(rawInput.createdAtMs)
    : timestampMs;
  const id = rawId || `N-${createdAtMs}`;

  return {
    ok: true,
    notice: {
      id,
      title,
      targetClasses,
      teamScope,
      authorLabel: label || (actorRole === 'admin' ? '校務處' : scope),
      authorScope: scope || (actorRole === 'admin' ? 'ADMIN' : ''),
      category: rawCategory,
      bodyText,
      pdfUrl,
      hasReply,
      replyMode,
      options,
      deadlineMs,
      archived,
      createdAtMs,
      updatedAtMs: timestampMs,
    },
  };
}

export function validateExceptionPayload(rawInput) {
  if (!rawInput || typeof rawInput !== 'object') {
    return { ok: false, error: '特別安排資料格式無效' };
  }

  const parsed = parseIsoDateUtc(rawInput.dateStr);
  if (!parsed) {
    return { ok: false, error: '請輸入有效日期（YYYY-MM-DD）' };
  }

  const targetClasses = normalizeClassSubset(rawInput.targetClasses);
  if (!targetClasses) {
    return { ok: false, error: '請至少選擇一個有效適用班別（1A 至 6B）' };
  }

  const dismissalTime = typeof rawInput.dismissalTime === 'string' ? rawInput.dismissalTime.trim() : '';
  if (dismissalTime.length < 1 || dismissalTime.length > 40) {
    return { ok: false, error: '放學時間須為 1 至 40 字' };
  }
  if (hasExternalLink(dismissalTime)) {
    return { ok: false, error: '放學時間不可包含網址連結' };
  }

  const uniform = typeof rawInput.uniform === 'string' ? rawInput.uniform.trim() : '';
  if (uniform.length < 1 || uniform.length > 60) {
    return { ok: false, error: '衣著安排須為 1 至 60 字' };
  }
  if (hasExternalLink(uniform)) {
    return { ok: false, error: '衣著安排不可包含網址連結' };
  }

  const note = rawInput.note == null ? '' : String(rawInput.note).trim();
  if (note.length > 120) {
    return { ok: false, error: '備註不可超過 120 字' };
  }
  if (hasExternalLink(note)) {
    return { ok: false, error: '備註不可包含網址連結' };
  }

  const updatedAtMs = typeof rawInput.updatedAtMs === 'number' &&
    Number.isFinite(rawInput.updatedAtMs) &&
    rawInput.updatedAtMs > 0
    ? Math.trunc(rawInput.updatedAtMs)
    : Date.now();

  const rawId = typeof rawInput.id === 'string' ? rawInput.id.trim() : '';
  const scopeSuffix = targetClasses.length === CLASS_IDS.length ? 'ALL' : targetClasses.join('_');
  const id = rawId || `EX-${parsed.normalized.replace(/-/g, '')}-${scopeSuffix}`;

  return {
    ok: true,
    exception: {
      id,
      dateStr: parsed.normalized,
      targetClasses,
      dismissalTime,
      uniform,
      note,
      updatedAtMs,
    },
  };
}

export function computeClassTally(notice, classConfig, repliesArray) {
  const normalizedClass = String(classConfig?.classId ?? '').trim().toUpperCase();
  const activeSeats = getActiveSeats(classConfig);
  const options = Array.isArray(notice?.options) ? notice.options : [];
  const optionCounts = options.map((label, optionIndex) => ({
    optionIndex,
    label,
    count: 0,
  }));

  if (
    !classConfig ||
    !CLASS_ID_SET.has(normalizedClass) ||
    !notice ||
    !notice.hasReply ||
    !Array.isArray(notice.targetClasses) ||
    !notice.targetClasses.includes(normalizedClass)
  ) {
    return {
      classId: normalizedClass,
      noticeId: String(notice?.id ?? ''),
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
  const repliesBySeat = new Map();
  if (Array.isArray(repliesArray)) {
    for (const r of repliesArray) {
      if (!r || typeof r !== 'object') {
        continue;
      }
      if (r.noticeId !== notice.id) {
        continue;
      }
      const rClass = String(r.classId ?? '').trim().toUpperCase();
      if (rClass !== normalizedClass) {
        continue;
      }
      const seatNo = Number(r.seatNo);
      if (!Number.isInteger(seatNo) || seatNo < 1) {
        continue;
      }
      const prev = repliesBySeat.get(seatNo);
      if (!prev || Number(r.updatedAtMs ?? 0) >= Number(prev.updatedAtMs ?? 0)) {
        repliesBySeat.set(seatNo, r);
      }
    }
  }

  const unsignedSeats = [];
  const rows = [];
  let repliedCount = 0;
  let multiEditCount = 0;

  for (const seatNo of activeSeats) {
    const seatKey = formatSeatKey(normalizedClass, seatNo);
    const reply = repliesBySeat.get(seatNo) ?? null;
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

export function computeSchoolMatrix(notice, classesMap, allNoticeReplies) {
  const lookup = resolveClassesLookup(classesMap);
  const replies = Array.isArray(allNoticeReplies) ? allNoticeReplies : [];
  const byClass = {};
  const rows = [];
  let totalActive = 0;
  let totalReplied = 0;
  let totalUnsigned = 0;
  let totalMultiEdit = 0;

  for (const cid of CLASS_IDS) {
    const classConfig = lookup[cid] ?? { classId: cid, grade: classIdToGrade(cid), maxSeat: 0, skipSeats: [] };
    const applicable = Boolean(notice && Array.isArray(notice.targetClasses) && notice.targetClasses.includes(cid));
    if (applicable) {
      const tally = computeClassTally(notice, classConfig, replies);
      const activeSeatCount = tally.activeSeatCount;
      const repliedCount = tally.repliedCount;
      const unsignedCount = tally.unsignedSeats.length;
      const multiEditCount = tally.multiEditCount;
      const complete = applicable && activeSeatCount > 0 && unsignedCount === 0;
      const entry = {
        classId: cid,
        applicable: true,
        activeSeatCount,
        repliedCount,
        unsignedCount,
        unsignedSeats: tally.unsignedSeats,
        optionCounts: tally.optionCounts,
        multiEditCount,
        complete,
      };
      byClass[cid] = entry;
      rows.push(entry);
      totalActive += activeSeatCount;
      totalReplied += repliedCount;
      totalUnsigned += unsignedCount;
      totalMultiEdit += multiEditCount;
    } else {
      const entry = {
        classId: cid,
        applicable: false,
        activeSeatCount: 0,
        repliedCount: 0,
        unsignedCount: 0,
        unsignedSeats: [],
        optionCounts: [],
        multiEditCount: 0,
        complete: false,
      };
      byClass[cid] = entry;
      rows.push(entry);
    }
  }

  return {
    noticeId: String(notice?.id ?? ''),
    replyMode: notice?.replyMode ?? 'none',
    totalActive,
    totalReplied,
    totalUnsigned,
    totalMultiEdit,
    byClass,
    rows,
  };
}

export function buildUnsignedChaseText(noticeTitle, classId, unsignedSeats) {
  const normalizedClass = String(classId ?? '').trim().toUpperCase();
  const title = String(noticeTitle ?? '').trim();
  const seats = Array.isArray(unsignedSeats)
    ? [...new Set(unsignedSeats.map(Number).filter((n) => Number.isInteger(n) && n >= 1))].sort((a, b) => a - b)
    : [];

  if (seats.length === 0) {
    return `【${normalizedClass} 班回條提示】「${title}」本班有效學號均已有網上紀錄。`;
  }
  const seatList = seats.map((n) => `${n} 號`).join('、');
  return `【${normalizedClass} 班回條提示】「${title}」以下學號尚未見網上回條紀錄：${seatList}（如已交親簽紙本回條則無須理會；本訊息不附網址連結，請由學校官方入口進入）。`;
}

export function buildTallyCsv(notice, classesMap, repliesArray, classFilter = 'ALL') {
  const header = ['標準配對編號', '班別', '學號', '網上回覆結果', '最後紀錄時間', '改動次數提示', '核對備註'];
  const lines = [encodeCsvRow(header)];

  const lookup = resolveClassesLookup(classesMap);
  const normalizedFilter = String(classFilter ?? 'ALL').trim().toUpperCase() || 'ALL';
  const targetClassIds = [];

  if (notice && notice.hasReply && Array.isArray(notice.targetClasses)) {
    if (normalizedFilter === 'ALL') {
      for (const cid of CLASS_IDS) {
        if (notice.targetClasses.includes(cid) && lookup[cid]) {
          targetClassIds.push(cid);
        }
      }
    } else if (CLASS_ID_SET.has(normalizedFilter) && notice.targetClasses.includes(normalizedFilter) && lookup[normalizedFilter]) {
      targetClassIds.push(normalizedFilter);
    }
  }

  for (const cid of targetClassIds) {
    const tally = computeClassTally(notice, lookup[cid], repliesArray);
    for (const row of tally.rows) {
      const replyText = row.replied
        ? sanitizeCsvText(row.optionLabel)
        : '未見網上紀錄（請核對紙本）';
      const timeText = row.replied ? formatHkCsvTimestamp(row.updatedAtMs) : '';
      const editHint = row.multiEditWarning
        ? `曾改動 ${row.editCount} 次，請核對`
        : row.replied
          ? '已提交 1 次'
          : '';
      const verifyNote = row.replied
        ? row.multiEditWarning
          ? '請與家長或紙本回條核對'
          : '已核對標準學號紀錄'
        : '紙本與網上紀錄如有出入，一律以親簽紙本為準';

      lines.push(
        encodeCsvRow([
          row.seatKey,
          row.classId,
          String(row.seatNo),
          replyText,
          timeText,
          editHint,
          verifyNote,
        ]),
      );
    }
  }

  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export function formatHkTimestamp(ms) {
  const parts = getHkDateParts(ms);
  if (!parts) {
    return '';
  }
  return `${parts.month}月${parts.day}日 ${parts.hour}:${parts.minute}`;
}

export function formatHkClockTime(ms) {
  const parts = getHkDateParts(ms);
  if (!parts) {
    return '';
  }
  return `${parts.hour}:${parts.minute}:${parts.second}`;
}

export function getHkTodayIsoDate(ms = Date.now()) {
  const parts = getHkDateParts(ms);
  if (!parts) {
    return '';
  }
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function getNextSchoolDayIso(todayIso) {
  const source = todayIso == null || String(todayIso).trim() === ''
    ? getHkTodayIsoDate()
    : String(todayIso).trim();
  const parsed = parseIsoDateUtc(source);
  if (!parsed) {
    throw new RangeError(`Invalid YYYY-MM-DD todayIso: ${todayIso}`);
  }
  const cursor = new Date(parsed.date.getTime());
  do {
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  } while (cursor.getUTCDay() === 0 || cursor.getUTCDay() === 6);
  const year = String(cursor.getUTCFullYear()).padStart(4, '0');
  const month = String(cursor.getUTCMonth() + 1).padStart(2, '0');
  const day = String(cursor.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}
