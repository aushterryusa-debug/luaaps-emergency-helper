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
} from './domain.js';

import {
  DEMO_PASSCODES,
  CLOUD_META,
  createAppStore,
} from './cloud-config.js';

const BOUND_STORAGE_KEY = 'lingsiu_bcp_bound_students_v1';
const SAFE_SCHOOL_URL_RE = /^https:\/\/(www\.)?luaaps\.edu\.hk(\/[^\s]*)?$/;
const EXTERNAL_LINK_RE = /(?:https?:\/\/|www\.|javascript:)/i;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const GRADE_LABELS = {
  1: '小一',
  2: '小二',
  3: '小三',
  4: '小四',
  5: '小五',
  6: '小六',
};

const REPLY_PRESETS = {
  yesno: ['參加活動', '不參加活動'],
  dismissal: ['已知悉並參加（家長接回）', '已知悉並參加（照搭校車）', '已知悉，不參加'],
  attend: ['團員出席練習', '團員請假'],
};

const HK_ISO_DATE_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Hong_Kong',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const HK_DATETIME_PARTS_FMT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Hong_Kong',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const store = createAppStore(() => createInitialSeedState(Date.now()));

const ui = {
  state: null,
  activeView: 'parent',
  selectedGrade: 2,
  filterParentByGrade: false,
  boundStudents: [],
  activeStudentKey: null,
  bindFormOpen: false,
  draftOptionByNotice: {},
  teacherUnlocked: false,
  selectedTeacherClass: '2B',
  selectedTeacherNoticeId: '',
  adminUnlocked: false,
  adminPasscode: '',
  adminOptionsDraft: ['參加活動', '不參加活動'],
  pendingDeleteNoticeId: null,
  postWipeVisible: false,
  logoFailed: false,
  toastTimer: null,
};

function el(tag, options = {}, ...children) {
  const node = document.createElement(tag);
  if (options.className) {
    node.className = options.className;
  }
  if (options.text !== undefined && options.text !== null) {
    node.textContent = String(options.text);
  }
  if (options.attrs) {
    for (const [key, value] of Object.entries(options.attrs)) {
      if (value !== undefined && value !== null && value !== false) {
        node.setAttribute(key, value === true ? '' : String(value));
      }
    }
  }
  if (options.props) {
    for (const [key, value] of Object.entries(options.props)) {
      node[key] = value;
    }
  }
  if (options.on) {
    for (const [eventName, handler] of Object.entries(options.on)) {
      node.addEventListener(eventName, handler);
    }
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) {
      continue;
    }
    if (typeof child === 'string' || typeof child === 'number') {
      node.appendChild(document.createTextNode(String(child)));
    } else {
      node.appendChild(child);
    }
  }
  return node;
}

function byId(id) {
  return document.getElementById(id);
}

function isSafeSchoolUrl(rawUrl) {
  const url = String(rawUrl ?? '').trim();
  if (!url || !SAFE_SCHOOL_URL_RE.test(url)) {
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

function formatGradesLabel(grades) {
  if (!Array.isArray(grades) || grades.length === 0) {
    return '未指定年級';
  }
  const sorted = [...new Set(grades.map(Number).filter((g) => g >= 1 && g <= 6))].sort((a, b) => a - b);
  if (sorted.length === 6) {
    return '全校（小一至小六）';
  }
  if (sorted.length >= 3) {
    let contiguous = true;
    for (let i = 1; i < sorted.length; i += 1) {
      if (sorted[i] !== sorted[i - 1] + 1) {
        contiguous = false;
        break;
      }
    }
    if (contiguous) {
      return `${GRADE_LABELS[sorted[0]]}至${GRADE_LABELS[sorted[sorted.length - 1]]}`;
    }
  }
  return sorted.map((g) => GRADE_LABELS[g]).join('、');
}

function getHkTodayIsoDate(nowMs = Date.now()) {
  const parts = HK_ISO_DATE_FMT.formatToParts(new Date(nowMs));
  const map = {};
  for (const part of parts) {
    if (part.type !== 'literal') {
      map[part.type] = part.value;
    }
  }
  return `${map.year}-${map.month}-${map.day}`;
}

function addDaysIso(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  const yy = String(dt.getUTCFullYear());
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function getNextSchoolDayIso(todayIso) {
  let cursor = addDaysIso(todayIso, 1);
  for (let i = 0; i < 7; i += 1) {
    const [y, m, d] = cursor.split('-').map(Number);
    const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    if (dow !== 0 && dow !== 6) {
      return cursor;
    }
    cursor = addDaysIso(cursor, 1);
  }
  return addDaysIso(todayIso, 1);
}

function formatIsoDateZh(dateStr) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr ?? ''));
  if (!match) {
    return String(dateStr ?? '');
  }
  return `${Number(match[2])}月${Number(match[3])}日`;
}

function toHkDatetimeLocalValue(ms) {
  const parts = HK_DATETIME_PARTS_FMT.formatToParts(new Date(ms));
  const map = {};
  for (const part of parts) {
    if (part.type !== 'literal') {
      map[part.type] = part.value;
    }
  }
  return `${map.year}-${map.month}-${map.day}T${map.hour}:${map.minute}`;
}

function parseHkDatetimeLocalToMs(value) {
  const trimmed = String(value ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(trimmed)) {
    return NaN;
  }
  return Date.parse(`${trimmed}:00+08:00`);
}

function generateClassCode() {
  let code = '';
  for (let i = 0; i < 4; i += 1) {
    const idx = Math.floor(Math.random() * CODE_ALPHABET.length);
    code += CODE_ALPHABET[idx];
  }
  return code;
}

function showToast(message, isError = false) {
  const toast = byId('app-toast');
  if (!toast) {
    return;
  }
  toast.textContent = message;
  toast.classList.toggle('is-error', isError);
  toast.hidden = false;
  if (ui.toastTimer) {
    clearTimeout(ui.toastTimer);
  }
  ui.toastTimer = setTimeout(() => {
    toast.hidden = true;
  }, 5500);
}

async function copyTextSafe(text) {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back to temporary textarea below.
  }
  try {
    const ta = el('textarea', {
      props: { value: text },
      attrs: { 'aria-hidden': 'true' },
    });
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function loadBoundStudents() {
  try {
    const raw = window.localStorage.getItem(BOUND_STORAGE_KEY);
    if (!raw) {
      return { list: [], activeKey: null };
    }
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed?.list)
      ? parsed.list
          .filter(
            (item) =>
              item &&
              CLASS_IDS.includes(item.classId) &&
              Number.isInteger(Number(item.seatNo)) &&
              Number(item.seatNo) >= 1 &&
              typeof item.classCode === 'string',
          )
          .map((item) => {
            const seatNo = Number(item.seatNo);
            const seatKey = formatSeatKey(item.classId, seatNo);
            return {
              classId: item.classId,
              seatNo,
              seatKey,
              classCode: item.classCode.trim().toUpperCase(),
            };
          })
      : [];
    const activeKey = list.some((s) => s.seatKey === parsed?.activeKey)
      ? parsed.activeKey
      : list[0]?.seatKey ?? null;
    return { list, activeKey };
  } catch {
    return { list: [], activeKey: null };
  }
}

function saveBoundStudents() {
  try {
    window.localStorage.setItem(
      BOUND_STORAGE_KEY,
      JSON.stringify({
        list: ui.boundStudents,
        activeKey: ui.activeStudentKey,
      }),
    );
  } catch {
    // Ignore storage failures in restricted browser modes.
  }
}

function getActiveBoundStudent() {
  if (!ui.activeStudentKey) {
    return null;
  }
  return ui.boundStudents.find((item) => item.seatKey === ui.activeStudentKey) ?? null;
}

function syncUrlWithView() {
  try {
    const url = new URL(window.location.href);
    url.searchParams.set('view', ui.activeView);
    if (ui.activeView === 'teacher') {
      url.searchParams.set('class', ui.selectedTeacherClass);
    } else {
      url.searchParams.delete('class');
    }
    window.history.replaceState(null, '', url.toString());
  } catch {
    // Ignore history API restrictions.
  }
}

function setActiveView(viewName) {
  if (!['parent', 'teacher', 'admin'].includes(viewName)) {
    return;
  }
  ui.activeView = viewName;
  syncUrlWithView();
  renderAll();
}

function renderChrome() {
  const state = ui.state;
  const demoBanner = byId('demo-attribution-banner');
  const demoGuideStrip = byId('demo-guide-strip');
  const showDemo = Boolean(state.showDemoBadge);

  if (demoBanner) {
    demoBanner.hidden = !showDemo;
  }
  if (demoGuideStrip) {
    demoGuideStrip.hidden = !showDemo;
  }

  const logoImg = byId('school-logo-img');
  const logoFallback = byId('school-logo-fallback');
  const shouldShowImg = Boolean(state.showLogo) && !ui.logoFailed;
  if (logoImg && logoFallback) {
    logoImg.hidden = !shouldShowImg;
    logoFallback.hidden = shouldShowImg;
  }

  const stagePill = byId('header-stage-pill');
  if (stagePill) {
    const isStage1 = state.stage === 1;
    stagePill.textContent = isStage1 ? '第一階段：純睇定心板' : '第二階段：12 班碼回條';
    stagePill.classList.toggle('is-stage-1', isStage1);
  }

  const demoCode2b = byId('demo-code-2b');
  if (demoCode2b) {
    demoCode2b.textContent = state.classes?.['2B']?.classCode ?? 'M7K4';
  }
  const demoTeacher = byId('demo-code-teacher');
  if (demoTeacher) {
    demoTeacher.textContent = DEMO_PASSCODES.teacherView;
  }
  const demoAdmin = byId('demo-code-admin');
  if (demoAdmin) {
    demoAdmin.textContent = DEMO_PASSCODES.officePublish;
  }
  const storageLabel = byId('demo-storage-label');
  if (storageLabel) {
    storageLabel.textContent = CLOUD_META.storageLabel;
  }

  const teacherHint = byId('teacher-passcode-demo-hint');
  if (teacherHint) {
    teacherHint.textContent = showDemo ? `示範版老師純睇碼：${DEMO_PASSCODES.teacherView}` : '';
  }
  const adminHint = byId('admin-passcode-demo-hint');
  if (adminHint) {
    adminHint.textContent = showDemo ? `示範版校務處發佈碼：${DEMO_PASSCODES.officePublish}` : '';
  }

  const printTeacherCode = byId('print-teacher-code');
  if (printTeacherCode) {
    printTeacherCode.textContent = DEMO_PASSCODES.teacherView;
  }
  const printProjectId = byId('print-project-id');
  if (printProjectId) {
    printProjectId.textContent = CLOUD_META.projectId || '獨立靜態代管專案';
  }

  for (const btn of document.querySelectorAll('[data-nav-view]')) {
    const isActive = btn.getAttribute('data-nav-view') === ui.activeView;
    btn.classList.toggle('is-active', isActive);
    if (isActive) {
      btn.setAttribute('aria-current', 'page');
    } else {
      btn.removeAttribute('aria-current');
    }
  }

  byId('view-parent').hidden = ui.activeView !== 'parent';
  byId('view-teacher').hidden = ui.activeView !== 'teacher';
  byId('view-admin').hidden = ui.activeView !== 'admin';
}

/* =========================================================
 * 畫面 1：家長單一主頁
 * ========================================================= */
function renderScheduleBoard() {
  const state = ui.state;
  const tabsWrap = byId('schedule-grade-tabs');
  const cardsWrap = byId('schedule-cards');
  const upcomingBox = byId('schedule-upcoming-box');
  if (!tabsWrap || !cardsWrap || !upcomingBox) {
    return;
  }

  const gradeButtons = [1, 2, 3, 4, 5, 6].map((grade) =>
    el('button', {
      className: `grade-tab-btn${ui.selectedGrade === grade ? ' is-active' : ''}`,
      text: GRADE_LABELS[grade],
      attrs: {
        type: 'button',
        'aria-pressed': String(ui.selectedGrade === grade),
      },
      on: {
        click: () => {
          ui.selectedGrade = grade;
          renderParentView();
        },
      },
    }),
  );
  tabsWrap.replaceChildren(...gradeButtons);

  const todayIso = getHkTodayIsoDate();
  const nextSchoolIso = getNextSchoolDayIso(todayIso);
  const todayPlan = resolveScheduleForGrade(state, ui.selectedGrade, todayIso);
  const nextPlan = resolveScheduleForGrade(state, ui.selectedGrade, nextSchoolIso);

  const buildDayCard = (headingLabel, plan) => {
    const statusBadge = plan.isException
      ? el('span', { className: 'badge badge-exception', text: '特別放學・過日自動還原' })
      : el('span', {
          className: 'badge badge-neutral',
          text: plan.isWeekend ? '週末假期' : '常規時間表',
        });

    const dismissalDisplay = plan.isWeekend || plan.isException
      ? plan.dismissalTime
      : `放學時間：${plan.dismissalTime}`;

    return el(
      'div',
      { className: `schedule-day-card${plan.isException ? ' is-exception' : ''}` },
      el(
        'div',
        { className: 'schedule-day-head' },
        el(
          'div',
          {},
          el('span', { className: 'schedule-day-label', text: `${headingLabel}（${GRADE_LABELS[ui.selectedGrade]}）` }),
          ' ',
          el('span', {
            className: 'schedule-day-date',
            text: `${formatIsoDateZh(plan.dateStr)} ${plan.weekdayLabel}`,
          }),
        ),
        statusBadge,
      ),
      el('p', { className: 'schedule-time', text: dismissalDisplay }),
      el('p', { className: 'schedule-uniform', text: `衣著：${plan.uniform}` }),
      plan.note ? el('p', { className: 'schedule-note', text: `備註：${plan.note}` }) : null,
    );
  };

  cardsWrap.replaceChildren(
    buildDayCard('今日', todayPlan),
    buildDayCard('下個上課日', nextPlan),
  );

  const upcomingExceptions = (Array.isArray(state.scheduleExceptions) ? state.scheduleExceptions : [])
    .filter(
      (item) =>
        item &&
        typeof item.dateStr === 'string' &&
        item.dateStr >= todayIso &&
        item.dateStr !== todayIso &&
        item.dateStr !== nextSchoolIso &&
        Array.isArray(item.grades) &&
        item.grades.includes(ui.selectedGrade),
    )
    .sort((a, b) => a.dateStr.localeCompare(b.dateStr));

  if (upcomingExceptions.length > 0) {
    const nextEx = upcomingExceptions[0];
    upcomingBox.hidden = false;
    upcomingBox.textContent = `特別放學日預告：${formatIsoDateZh(nextEx.dateStr)}（${nextEx.dismissalTime}・${nextEx.uniform}${nextEx.note ? `・${nextEx.note}` : ''}），屆時會自動高亮覆蓋，過日自動還原常規時間。`;
  } else {
    upcomingBox.hidden = true;
    upcomingBox.textContent = '';
  }
}

function updateBindSeatOptions(resetCheckbox = true) {
  const classSelect = byId('bind-class');
  const seatSelect = byId('bind-seat');
  const seatHint = byId('bind-seat-hint');
  const codeHint = byId('bind-code-hint');
  if (!classSelect || !seatSelect) {
    return;
  }

  const classId = classSelect.value || '2B';
  const classCfg = ui.state.classes?.[classId];
  const activeSeats = getActiveSeats(classCfg);
  const previousSeat = Number(seatSelect.value);

  const options = activeSeats.map((seatNo) =>
    el('option', {
      text: `${seatNo} 號（${formatSeatKey(classId, seatNo)}）`,
      props: { value: String(seatNo) },
    }),
  );
  seatSelect.replaceChildren(...options);

  if (activeSeats.includes(previousSeat)) {
    seatSelect.value = String(previousSeat);
  } else if (classId === '2B' && activeSeats.includes(15)) {
    seatSelect.value = '15';
  } else if (activeSeats.length > 0) {
    seatSelect.value = String(activeSeats[0]);
  }

  if (seatHint && classCfg) {
    const skipped = Array.isArray(classCfg.skipSeats) && classCfg.skipSeats.length > 0
      ? `（已自動跳過退學空號：${classCfg.skipSeats.join('、')} 號）`
      : '';
    seatHint.textContent = `有效學號 1–${classCfg.maxSeat} 號，共 ${activeSeats.length} 人${skipped}`;
  }

  if (codeHint) {
    if (ui.state.showDemoBadge && classCfg?.classCode) {
      codeHint.textContent = `示範用 ${classId} 班碼：${classCfg.classCode}`;
    } else {
      codeHint.textContent = '請輸入班主任於班群公佈的 4 位英文數字班碼';
    }
  }

  updateBindConfirmationLabel(resetCheckbox);
}

function updateBindConfirmationLabel(resetCheckbox = false) {
  const classSelect = byId('bind-class');
  const seatSelect = byId('bind-seat');
  const confirmText = byId('bind-confirm-text');
  const confirmCheck = byId('bind-confirm-check');
  if (!classSelect || !seatSelect || !confirmText) {
    return;
  }
  const classId = classSelect.value || '2B';
  const seatNo = Number(seatSelect.value);
  if (Number.isInteger(seatNo) && seatNo >= 1) {
    confirmText.textContent = `我已核對並確認：你所選學號係 ${classId} 班 ${seatNo} 號`;
  } else {
    confirmText.textContent = '我已核對並確認所選班別與學號無誤';
  }
  if (resetCheckbox && confirmCheck) {
    confirmCheck.checked = false;
  }
}

function renderSiblingToolbar() {
  const card = byId('sibling-toolbar-card');
  const chipsWrap = byId('sibling-chips');
  const form = byId('bind-student-form');
  const classSelect = byId('bind-class');
  if (!card || !chipsWrap || !form || !classSelect) {
    return;
  }

  if (ui.state.stage !== 2) {
    card.hidden = true;
    return;
  }
  card.hidden = false;

  if (classSelect.options.length === 0) {
    const classOpts = CLASS_IDS.map((cid) =>
      el('option', {
        text: `${cid} 班（${GRADE_LABELS[ui.state.classes[cid]?.grade ?? 1]}）`,
        props: { value: cid },
      }),
    );
    classSelect.replaceChildren(...classOpts);
    classSelect.value = '2B';
    updateBindSeatOptions();
  } else {
    const selectedClass = classSelect.value || '2B';
    const selectedSeat = byId('bind-seat')?.value;
    updateBindSeatOptions(false);
    const seatStillValid = Boolean(
      selectedSeat && [...byId('bind-seat').options].some((o) => o.value === selectedSeat),
    );
    if (seatStillValid) {
      byId('bind-seat').value = selectedSeat;
      updateBindConfirmationLabel(false);
    } else if (selectedSeat) {
      updateBindConfirmationLabel(true);
    }
    classSelect.value = selectedClass;
  }

  if (ui.boundStudents.length === 0) {
    chipsWrap.replaceChildren(
      el('span', {
        className: 'field-hint',
        text: '尚未綁定任何學號；請填寫下方 3 格完成綁定，即可直接於通告下方一撳簽回條。',
      }),
    );
  } else {
    const chipNodes = ui.boundStudents.map((student) => {
      const isActive = student.seatKey === ui.activeStudentKey;
      return el(
        'div',
        { className: `sibling-chip-group${isActive ? ' is-active' : ''}` },
        el('button', {
          className: 'sibling-chip-btn',
          text: student.seatKey,
          attrs: {
            type: 'button',
            'aria-pressed': String(isActive),
          },
          on: {
            click: () => {
              ui.activeStudentKey = student.seatKey;
              const cls = ui.state.classes?.[student.classId];
              if (cls?.grade) {
                ui.selectedGrade = cls.grade;
              }
              saveBoundStudents();
              renderParentView();
            },
          },
        }),
        el('button', {
          className: 'sibling-remove-btn',
          text: '×',
          attrs: {
            type: 'button',
            'aria-label': `移除已綁定學號 ${student.seatKey}`,
            title: `移除 ${student.seatKey}`,
          },
          on: {
            click: () => {
              ui.boundStudents = ui.boundStudents.filter((s) => s.seatKey !== student.seatKey);
              if (ui.activeStudentKey === student.seatKey) {
                ui.activeStudentKey = ui.boundStudents[0]?.seatKey ?? null;
              }
              if (ui.boundStudents.length === 0) {
                ui.bindFormOpen = true;
              }
              saveBoundStudents();
              showToast(`已移除學號 ${student.seatKey}`);
              renderParentView();
            },
          },
        }),
      );
    });
    chipsWrap.replaceChildren(...chipNodes);
  }

  const shouldShowForm = ui.bindFormOpen || ui.boundStudents.length === 0;
  form.hidden = !shouldShowForm;
  const cancelBtn = byId('btn-cancel-bind');
  if (cancelBtn) {
    cancelBtn.hidden = ui.boundStudents.length === 0;
  }
}

function buildParentReplyBox(notice) {
  const state = ui.state;
  const nowMs = Date.now();
  const isExpired = !Number.isFinite(notice.deadlineMs) || nowMs > notice.deadlineMs;
  const activeStudent = getActiveBoundStudent();

  const headerRow = el(
    'div',
    { className: 'reply-box-header' },
    el('span', {
      className: 'reply-box-title',
      text: activeStudent ? `頁內簽署回條（目前學號：${activeStudent.seatKey}）` : '頁內簽署回條',
    }),
    el('span', {
      className: `reply-deadline${isExpired ? ' is-expired' : ''}`,
      text: isExpired
        ? `已過截止時間（${formatHkTimestamp(notice.deadlineMs)}），按鈕已自動鎖定`
        : `截止時間：${formatHkTimestamp(notice.deadlineMs)}`,
    }),
  );

  if (!activeStudent) {
    return el(
      'div',
      { className: 'reply-box' },
      headerRow,
      el('div', {
        className: 'reply-ineligible-banner',
        text: '請先於上方「我的子女學號」綁定班別、學號及 4 位班碼，即可直接於此處一撳簽署回條。',
      }),
      el(
        'div',
        { className: 'form-actions' },
        el('button', {
          className: 'btn btn-primary',
          text: '前往綁定學號',
          attrs: { type: 'button' },
          on: {
            click: () => {
              ui.bindFormOpen = true;
              renderSiblingToolbar();
              byId('sibling-toolbar-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              byId('bind-code')?.focus();
            },
          },
        }),
      ),
    );
  }

  const classCfg = state.classes?.[activeStudent.classId];
  const gradeAllowed = Boolean(classCfg && Array.isArray(notice.grades) && notice.grades.includes(classCfg.grade));
  const seatActive = Boolean(classCfg && getActiveSeats(classCfg).includes(activeStudent.seatNo));
  const codeStillValid = verifyClassCode(state, activeStudent.classId, activeStudent.classCode);

  const replyKey = `${notice.id}__${activeStudent.seatKey}`;
  const existingReply = state.replies?.[replyKey] ?? null;
  const draftKey = `${notice.id}__${activeStudent.seatKey}`;

  if (!(draftKey in ui.draftOptionByNotice)) {
    ui.draftOptionByNotice[draftKey] = existingReply ? existingReply.optionIndex : null;
  }
  const selectedOptIdx = ui.draftOptionByNotice[draftKey];

  let blockBanner = null;
  if (!gradeAllowed) {
    blockBanner = el('div', {
      className: 'reply-ineligible-banner',
      text: `此通告不適用於 ${activeStudent.classId} 班（僅限${formatGradesLabel(notice.grades)}）`,
    });
  } else if (!seatActive) {
    blockBanner = el('div', {
      className: 'reply-ineligible-banner',
      text: `學號 ${activeStudent.seatKey} 現時不在有效學號名單內（或已列為退學空號），請向校務處查詢。`,
    });
  } else if (!codeStillValid) {
    blockBanner = el(
      'div',
      { className: 'reply-ineligible-banner' },
      el('div', {
        text: `校務處已更新 ${activeStudent.classId} 班的 4 位共用班碼，請重新輸入最新班碼以繼續簽署回條。`,
      }),
      el(
        'div',
        { className: 'form-actions mt-sm' },
        el('button', {
          className: 'btn btn-outline btn-sm',
          text: `重新輸入 ${activeStudent.classId} 班碼`,
          attrs: { type: 'button' },
          on: {
            click: () => {
              ui.bindFormOpen = true;
              renderSiblingToolbar();
              const clsSel = byId('bind-class');
              if (clsSel) {
                clsSel.value = activeStudent.classId;
                updateBindSeatOptions();
                byId('bind-seat').value = String(activeStudent.seatNo);
                updateBindConfirmationLabel(true);
              }
              byId('sibling-toolbar-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              byId('bind-code')?.focus();
            },
          },
        }),
      ),
    );
  }

  const controlsDisabled = isExpired || !gradeAllowed || !seatActive || !codeStillValid;
  const radioName = `reply-radio-${notice.id}-${activeStudent.seatKey}`;

  const optionNodes = notice.options.map((label, idx) => {
    const radio = el('input', {
      attrs: {
        type: 'radio',
        name: radioName,
        value: String(idx),
      },
      props: {
        checked: selectedOptIdx === idx,
        disabled: controlsDisabled,
      },
      on: {
        change: () => {
          ui.draftOptionByNotice[draftKey] = idx;
        },
      },
    });
    return el(
      'label',
      { className: `reply-option-label${controlsDisabled ? ' is-disabled' : ''}` },
      radio,
      el('span', { text: label }),
    );
  });

  const errorBanner = el('p', {
    className: 'form-error',
    attrs: { role: 'alert', hidden: true },
  });

  let submittedBanner = null;
  if (existingReply && Number.isInteger(existingReply.optionIndex) && notice.options[existingReply.optionIndex]) {
    const choiceText = notice.options[existingReply.optionIndex];
    const timeText = formatHkTimestamp(existingReply.updatedAtMs);
    const suffix = isExpired
      ? '（已過截止時間，紀錄已鎖定）。'
      : '（無須抄寫編號入手冊；截止前可再按修改）。';
    submittedBanner = el('div', {
      className: 'reply-submitted-banner',
      text: `已於 ${timeText} 紀錄「${choiceText}」${suffix}`,
    });
  }

  const submitBtn = el('button', {
    className: existingReply ? 'btn btn-forest' : 'btn btn-primary',
    text: existingReply
      ? `修改並更新回條（${activeStudent.seatKey}）`
      : `確認提交回條（${activeStudent.seatKey}）`,
    attrs: { type: 'button' },
    props: { disabled: controlsDisabled },
    on: {
      click: async () => {
        const chosenIdx = ui.draftOptionByNotice[draftKey];
        if (!Number.isInteger(chosenIdx)) {
          errorBanner.textContent = '請先點選其中一個回條選項。';
          errorBanner.hidden = false;
          return;
        }
        errorBanner.hidden = true;
        const result = applyReplySubmission(ui.state, {
          noticeId: notice.id,
          classId: activeStudent.classId,
          seatNo: activeStudent.seatNo,
          optionIndex: chosenIdx,
          nowMs: Date.now(),
        });
        if (!result.ok) {
          errorBanner.textContent = result.error;
          errorBanner.hidden = false;
          return;
        }
        const persisted = await store.submitParentReply(
          result.nextState,
          result.record,
          activeStudent.classCode,
        );
        if (!persisted.ok) {
          errorBanner.textContent = persisted.error;
          errorBanner.hidden = false;
          return;
        }
        ui.state = persisted.state;
        ui.draftOptionByNotice[draftKey] = result.record.optionIndex;
        showToast(
          `已於 ${formatHkTimestamp(result.record.updatedAtMs)} 紀錄 ${activeStudent.seatKey} 回條。`,
        );
        renderAll();
      },
    },
  });

  const privacyReminder = el('p', {
    className: 'reply-privacy-note',
    text: `如有食物敏感、服藥或特別接送叮囑，請照舊寫手冊或致電校務處 ${SCHOOL_INFO.phone}（本頁不設打字留言欄以保障私隱）。`,
  });

  return el(
    'div',
    { className: 'reply-box' },
    headerRow,
    blockBanner,
    submittedBanner,
    el('div', { className: 'reply-options-list', attrs: { role: 'radiogroup', 'aria-label': notice.title } }, optionNodes),
    errorBanner,
    el('div', { className: 'reply-submit-row' }, el('div', { className: 'form-actions' }, submitBtn), privacyReminder),
  );
}

function renderParentNotices() {
  const container = byId('parent-notices-list');
  if (!container) {
    return;
  }

  const allNotices = [...(Array.isArray(ui.state.notices) ? ui.state.notices : [])].sort(
    (a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0),
  );

  const visibleNotices = ui.filterParentByGrade
    ? allNotices.filter((n) => Array.isArray(n.grades) && n.grades.includes(ui.selectedGrade))
    : allNotices;

  if (visibleNotices.length === 0) {
    const emptyMsg = allNotices.length === 0
      ? '現時未有發佈校務通告。如學校 eClass 已恢復正常，請返回 eClass 查閱最新校務資訊。'
      : `現時未有適用於${GRADE_LABELS[ui.selectedGrade]}的通告；可取消勾選「只顯示目前所選年級」查看全部通告。`;
    container.replaceChildren(el('div', { className: 'empty-state', text: emptyMsg }));
    return;
  }

  const cards = visibleNotices.map((notice) => {
    const badges = [
      el('span', { className: 'badge badge-grade', text: formatGradesLabel(notice.grades) }),
    ];

    if (notice.hasReply) {
      badges.push(
        el('span', {
          className: `badge ${notice.replyMode === 'opt_in' ? 'badge-optin' : 'badge-reply'}`,
          text: notice.replyMode === 'opt_in' ? '自由報名／校隊回條' : '全班必覆回條',
        }),
      );
      if (Number.isFinite(notice.deadlineMs) && Date.now() > notice.deadlineMs) {
        badges.push(el('span', { className: 'badge badge-locked', text: '已截止鎖定' }));
      }
    } else {
      badges.push(el('span', { className: 'badge badge-neutral', text: '純通知' }));
    }

    const pdfRow = isSafeSchoolUrl(notice.pdfUrl)
      ? el(
          'div',
          { className: 'notice-pdf-row' },
          el('a', {
            className: 'btn btn-outline btn-sm',
            text: '查看學校官網通告原檔',
            attrs: {
              href: notice.pdfUrl,
              target: '_blank',
              rel: 'noopener noreferrer',
            },
          }),
        )
      : null;

    const replyBox = ui.state.stage === 2 && notice.hasReply ? buildParentReplyBox(notice) : null;

    return el(
      'article',
      { className: 'notice-card' },
      el('div', { className: 'badge-row' }, badges),
      el('h3', { className: 'notice-title', text: notice.title }),
      notice.bodyText ? el('p', { className: 'notice-body', text: notice.bodyText }) : null,
      pdfRow,
      replyBox,
    );
  });

  container.replaceChildren(...cards);
}

function renderParentView() {
  const stage1Banner = byId('parent-stage1-banner');
  if (stage1Banner) {
    stage1Banner.hidden = ui.state.stage !== 1;
  }
  const filterCheckbox = byId('parent-filter-my-grade');
  if (filterCheckbox) {
    filterCheckbox.checked = ui.filterParentByGrade;
  }
  renderScheduleBoard();
  renderSiblingToolbar();
  renderParentNotices();
}

/* =========================================================
 * 畫面 2：老師純睇點算頁（百分百純睇、零修改權限）
 * ========================================================= */
function triggerCsvDownload(csvText, filename) {
  const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
  const blobUrl = URL.createObjectURL(blob);
  const link = el('a', {
    attrs: {
      href: blobUrl,
      download: filename,
    },
  });
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(blobUrl), 1500);
}

function renderTeacherView() {
  const lockGate = byId('teacher-lock-gate');
  const workspace = byId('teacher-workspace');
  if (!lockGate || !workspace) {
    return;
  }

  lockGate.hidden = ui.teacherUnlocked;
  workspace.hidden = !ui.teacherUnlocked;
  if (!ui.teacherUnlocked) {
    return;
  }

  const stageBadge = byId('teacher-stage-badge');
  if (stageBadge) {
    stageBadge.textContent = ui.state.stage === 1 ? '目前為第一階段（暫停簽回條）' : '目前為第二階段（收集回條中）';
  }

  const classSelect = byId('teacher-class-select');
  const noticeSelect = byId('teacher-notice-select');
  const tallyWrap = byId('teacher-tally-container');
  if (!classSelect || !noticeSelect || !tallyWrap) {
    return;
  }

  if (classSelect.options.length === 0) {
    const classOpts = CLASS_IDS.map((cid) =>
      el('option', {
        text: `${cid} 班（${GRADE_LABELS[ui.state.classes[cid]?.grade ?? 1]}）`,
        props: { value: cid },
      }),
    );
    classSelect.replaceChildren(...classOpts);
  }
  classSelect.value = ui.selectedTeacherClass;

  const replyNotices = (Array.isArray(ui.state.notices) ? ui.state.notices : [])
    .filter((n) => n && n.hasReply)
    .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));

  if (replyNotices.length === 0) {
    noticeSelect.replaceChildren(el('option', { text: '暫時未有需回條通告', props: { value: '' } }));
    ui.selectedTeacherNoticeId = '';
    tallyWrap.replaceChildren(
      el('div', {
        className: 'empty-state',
        text: '現時沒有需要簽署回條的通告。校務處發佈需回條通告後，此處會自動顯示各班點算結果。',
      }),
    );
    return;
  }

  if (!replyNotices.some((n) => n.id === ui.selectedTeacherNoticeId)) {
    const clsGrade = ui.state.classes?.[ui.selectedTeacherClass]?.grade;
    const matched = replyNotices.find((n) => Array.isArray(n.grades) && n.grades.includes(clsGrade));
    ui.selectedTeacherNoticeId = (matched ?? replyNotices[0]).id;
  }

  noticeSelect.replaceChildren(
    ...replyNotices.map((n) =>
      el('option', {
        text: `${n.title}（${n.replyMode === 'opt_in' ? '自由報名' : '全班必覆'}）`,
        props: { value: n.id },
      }),
    ),
  );
  noticeSelect.value = ui.selectedTeacherNoticeId;

  const notice = replyNotices.find((n) => n.id === ui.selectedTeacherNoticeId);
  const classCfg = ui.state.classes?.[ui.selectedTeacherClass];
  if (!notice || !classCfg) {
    return;
  }

  if (!Array.isArray(notice.grades) || !notice.grades.includes(classCfg.grade)) {
    tallyWrap.replaceChildren(
      el(
        'article',
        { className: 'card' },
        el('h3', { className: 'card-title', text: `${ui.selectedTeacherClass} 班不適用此通告` }),
        el('p', {
          className: 'card-desc',
          text: `「${notice.title}」只適用於${formatGradesLabel(notice.grades)}，請切換至相應班別或選擇另一份通告。`,
        }),
      ),
    );
    return;
  }

  const tally = computeClassTally(ui.state, notice.id, ui.selectedTeacherClass);
  const isOptIn = tally.replyMode === 'opt_in';
  const skipNote = Array.isArray(classCfg.skipSeats) && classCfg.skipSeats.length > 0
    ? `已扣除退學空號：${classCfg.skipSeats.join('、')} 號`
    : `尾號 1–${classCfg.maxSeat} 號`;

  const kpiCards = isOptIn
    ? [
        el(
          'div',
          { className: 'kpi-card' },
          el('div', { className: 'kpi-label', text: '本班已報名／已覆人數' }),
          el('div', { className: 'kpi-value is-forest', text: `${tally.repliedCount} 人` }),
          el('div', { className: 'kpi-sub', text: '自由報名模式（不顯示未覆）' }),
        ),
        el(
          'div',
          { className: 'kpi-card' },
          el('div', { className: 'kpi-label', text: '曾改動多次（請核對）' }),
          el('div', { className: `kpi-value${tally.multiEditCount > 0 ? ' is-amber' : ''}`, text: `${tally.multiEditCount} 人` }),
          el('div', { className: 'kpi-sub', text: '凡改動 2 次或以上自動標示' }),
        ),
      ]
    : [
        el(
          'div',
          { className: 'kpi-card' },
          el('div', { className: 'kpi-label', text: '全班有效人數' }),
          el('div', { className: 'kpi-value', text: `${tally.activeSeatCount} 人` }),
          el('div', { className: 'kpi-sub', text: skipNote }),
        ),
        el(
          'div',
          { className: 'kpi-card' },
          el('div', { className: 'kpi-label', text: '網上已覆人數' }),
          el('div', { className: 'kpi-value is-forest', text: `${tally.repliedCount} 人` }),
          el('div', { className: 'kpi-sub', text: `截止：${formatHkTimestamp(notice.deadlineMs)}` }),
        ),
        el(
          'div',
          { className: 'kpi-card' },
          el('div', { className: 'kpi-label', text: '網上未見紀錄' }),
          el('div', { className: 'kpi-value is-crimson', text: `${tally.unsignedSeats.length} 人` }),
          el('div', { className: 'kpi-sub', text: '請配合紙本回條點算' }),
        ),
        el(
          'div',
          { className: 'kpi-card' },
          el('div', { className: 'kpi-label', text: '曾改動需核對' }),
          el('div', { className: `kpi-value${tally.multiEditCount > 0 ? ' is-amber' : ''}`, text: `${tally.multiEditCount} 人` }),
          el('div', { className: 'kpi-sub', text: '改動 ≥ 2 次自動掛橙牌' }),
        ),
      ];

  const modeNoticeBanner = isOptIn
    ? el('div', {
        className: 'info-banner info-banner-calm',
        text: '自由報名／校隊模式：已自動隱藏「未見紀錄學號」，只列出已報名／已回覆學號及所選項目。',
      })
    : el('div', {
        className: 'info-banner info-banner-paper',
        text: '紙本與網上紀錄如有出入，一律以家長親簽紙本回條為準（無須於網上補剔紙本）。',
      });

  const optionBreakdownCard = el(
    'article',
    { className: 'card' },
    el('h3', { className: 'card-title', text: `${ui.selectedTeacherClass} 班各選項點算結果` }),
    el(
      'div',
      { className: 'option-summary-list' },
      tally.optionCounts.map((item) =>
        el(
          'div',
          { className: 'option-summary-item' },
          el('span', { text: item.label }),
          el('span', { className: 'option-count-pill', text: `${item.count} 人` }),
        ),
      ),
    ),
  );

  let unsignedCard = null;
  if (!isOptIn) {
    unsignedCard = el(
      'article',
      { className: 'card' },
      el('h3', { className: 'card-title', text: `網上未見紀錄有效學號（共 ${tally.unsignedSeats.length} 人）` }),
      el('p', {
        className: 'card-desc',
        text: `已自動扣除退學空號及超過尾號（${classCfg.maxSeat} 號）之空位，絕不會出現幽靈欠交。`,
      }),
      tally.unsignedSeats.length === 0
        ? el('div', {
            className: 'reply-submitted-banner mt-sm',
            text: '本班所有有效學號均已有網上紀錄。',
          })
        : el(
            'div',
            { className: 'unsigned-chips' },
            tally.unsignedSeats.map((seatNo) =>
              el('span', {
                className: 'unsigned-chip',
                text: formatSeatKey(ui.selectedTeacherClass, seatNo),
              }),
            ),
          ),
    );
  }

  const csvCard = el(
    'article',
    { className: 'csv-export-box' },
    el(
      'div',
      { className: 'csv-export-buttons' },
      el('button', {
        className: 'btn btn-forest',
        text: `下載自動對號試算表 (.csv)（${ui.selectedTeacherClass} 班）`,
        attrs: { type: 'button' },
        on: {
          click: () => {
            const csv = buildTallyCsv(ui.state, notice.id, ui.selectedTeacherClass);
            triggerCsvDownload(csv, `${notice.id}_${ui.selectedTeacherClass}_tally.csv`);
            showToast(`已下載 ${ui.selectedTeacherClass} 班自動對號試算表 (.csv)`);
          },
        },
      }),
      el('button', {
        className: 'btn btn-outline',
        text: '下載本通告全校適用班別 (.csv)',
        attrs: { type: 'button' },
        on: {
          click: () => {
            const csv = buildTallyCsv(ui.state, notice.id, 'ALL');
            triggerCsvDownload(csv, `${notice.id}_ALL_tally.csv`);
            showToast('已下載本通告全校適用班別試算表 (.csv)');
          },
        },
      }),
    ),
    el('p', {
      className: 'csv-guide-text',
      text: `貼落學校電腦名冊後，直接用表格底部的 VLOOKUP 公式按標準配對編號（例如 ${ui.selectedTeacherClass}-15）自動對號，就算名冊刪咗退學行都絕不錯位。`,
    }),
  );

  const tableBodyRows = tally.rows.map((row) => {
    const noteCellChildren = [];
    if (row.multiEditWarning || row.editCount >= 2) {
      noteCellChildren.push(
        el('span', {
          className: 'badge badge-warning',
          text: `曾改動 ${row.editCount} 次，請核對`,
        }),
      );
    } else if (row.replied) {
      noteCellChildren.push(el('span', { className: 'badge badge-readonly', text: '已紀錄 1 次' }));
    } else {
      noteCellChildren.push(el('span', { className: 'status-missing', text: '請核對紙本' }));
    }

    return el(
      'tr',
      { className: row.multiEditWarning ? 'is-multi-edit' : '' },
      el('td', { className: 'seat-key-cell', text: row.seatKey }),
      el('td', {
        className: row.replied ? '' : 'status-missing',
        text: row.replied ? row.optionLabel : '未見網上紀錄',
      }),
      el('td', { text: row.replied ? row.updatedAtLabel : '—' }),
      el('td', {}, noteCellChildren),
    );
  });

  const rowsCard = el(
    'article',
    { className: 'card' },
    el('h3', {
      className: 'card-title',
      text: isOptIn
        ? `${ui.selectedTeacherClass} 班已報名學號明細（純睇）`
        : `${ui.selectedTeacherClass} 班有效學號點算明細（純睇）`,
    }),
    tally.rows.length === 0
      ? el('p', { className: 'card-desc', text: '本班暫時未有網上報名紀錄。' })
      : el(
          'div',
          { className: 'table-scroll' },
          el(
            'table',
            { className: 'tally-table' },
            el(
              'thead',
              {},
              el(
                'tr',
                {},
                el('th', { text: '標準配對編號' }),
                el('th', { text: '網上回覆結果' }),
                el('th', { text: '最後紀錄時間' }),
                el('th', { text: '核對提示' }),
              ),
            ),
            el('tbody', {}, tableBodyRows),
          ),
        ),
  );

  tallyWrap.replaceChildren(
    el(
      'div',
      { className: 'tally-stack' },
      el('div', { className: 'kpi-grid' }, kpiCards),
      modeNoticeBanner,
      optionBreakdownCard,
      unsignedCard,
      csvCard,
      rowsCard,
    ),
  );
}

/* =========================================================
 * 畫面 3：校務處 3 格極簡發佈及管理頁
 * ========================================================= */
async function commitAdminMutation(nextState, successMessage) {
  const result = await store.publishAdminState(nextState, ui.adminPasscode);
  if (!result.ok) {
    showToast(result.error || '儲存失敗，請檢查校務處發佈碼。', true);
    return false;
  }
  ui.state = result.state;
  if (successMessage) {
    showToast(successMessage);
  }
  renderAll();
  return true;
}

function renderAdminOptionsEditor() {
  const wrap = byId('admin-options-list');
  const addBtn = byId('btn-add-option');
  if (!wrap || !addBtn) {
    return;
  }

  const rows = ui.adminOptionsDraft.map((optText, idx) =>
    el(
      'div',
      { className: 'option-editor-row' },
      el('input', {
        className: 'field-control',
        attrs: {
          type: 'text',
          maxlength: '40',
          placeholder: `回條選項 ${idx + 1}`,
          'aria-label': `回條選項 ${idx + 1}`,
        },
        props: { value: optText },
        on: {
          input: (event) => {
            ui.adminOptionsDraft[idx] = event.target.value;
          },
        },
      }),
      ui.adminOptionsDraft.length > 2
        ? el('button', {
            className: 'btn btn-ghost btn-sm',
            text: '刪除',
            attrs: { type: 'button' },
            on: {
              click: () => {
                ui.adminOptionsDraft.splice(idx, 1);
                renderAdminOptionsEditor();
              },
            },
          })
        : null,
    ),
  );

  wrap.replaceChildren(...rows);
  addBtn.disabled = ui.adminOptionsDraft.length >= 4;
}

function renderAdminExistingNotices() {
  const wrap = byId('admin-existing-notices');
  if (!wrap) {
    return;
  }

  const notices = [...(Array.isArray(ui.state.notices) ? ui.state.notices : [])].sort(
    (a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0),
  );

  if (notices.length === 0) {
    wrap.replaceChildren(el('p', { className: 'card-desc', text: '現時沒有已發佈通告。' }));
    return;
  }

  const replies = ui.state.replies ?? {};
  const countReplies = (noticeId) =>
    Object.values(replies).filter((r) => r && r.noticeId === noticeId).length;

  const items = notices.map((notice) => {
    const replyCount = countReplies(notice.id);
    const isConfirming = ui.pendingDeleteNoticeId === notice.id;

    const actions = isConfirming
      ? [
          el('button', {
            className: 'btn btn-danger btn-sm',
            text: '確認刪除',
            attrs: { type: 'button' },
            on: {
              click: async () => {
                const nextNotices = ui.state.notices.filter((n) => n.id !== notice.id);
                const nextReplies = {};
                for (const [k, v] of Object.entries(ui.state.replies ?? {})) {
                  if (v && v.noticeId !== notice.id) {
                    nextReplies[k] = v;
                  }
                }
                ui.pendingDeleteNoticeId = null;
                await commitAdminMutation(
                  { ...ui.state, notices: nextNotices, replies: nextReplies },
                  `已刪除通告「${notice.title}」`,
                );
              },
            },
          }),
          el('button', {
            className: 'btn btn-ghost btn-sm',
            text: '取消',
            attrs: { type: 'button' },
            on: {
              click: () => {
                ui.pendingDeleteNoticeId = null;
                renderAdminExistingNotices();
              },
            },
          }),
        ]
      : [
          el('button', {
            className: 'btn btn-outline btn-sm',
            text: '刪除通告',
            attrs: { type: 'button' },
            on: {
              click: () => {
                ui.pendingDeleteNoticeId = notice.id;
                renderAdminExistingNotices();
              },
            },
          }),
        ];

    return el(
      'div',
      { className: 'admin-list-item' },
      el(
        'div',
        {},
        el('strong', { text: notice.title }),
        el('div', {
          className: 'card-desc',
          text: `${formatGradesLabel(notice.grades)}｜${
            notice.hasReply
              ? `${notice.replyMode === 'opt_in' ? '自由報名' : '全班必覆'}（截止 ${formatHkTimestamp(notice.deadlineMs)}・已收 ${replyCount} 份）`
              : '純通知'
          }`,
        }),
      ),
      el('div', { className: 'toolbar-actions' }, actions),
    );
  });

  wrap.replaceChildren(...items);
}

function renderAdminExceptions() {
  const wrap = byId('admin-exceptions-list');
  if (!wrap) {
    return;
  }

  const list = [...(Array.isArray(ui.state.scheduleExceptions) ? ui.state.scheduleExceptions : [])].sort((a, b) =>
    String(a.dateStr ?? '').localeCompare(String(b.dateStr ?? '')),
  );

  if (list.length === 0) {
    wrap.replaceChildren(
      el('p', { className: 'card-desc', text: '現時沒有設定特別放學日（全部按常規時間表顯示）。' }),
    );
    return;
  }

  const items = list.map((item) =>
    el(
      'div',
      { className: 'admin-list-item' },
      el(
        'div',
        {},
        el('strong', { text: `${item.dateStr}（${formatGradesLabel(item.grades)}）` }),
        el('div', {
          className: 'card-desc',
          text: `${item.dismissalTime}｜衣著：${item.uniform}${item.note ? `｜${item.note}` : ''}`,
        }),
      ),
      el('button', {
        className: 'btn btn-outline btn-sm',
        text: '刪除',
        attrs: { type: 'button' },
        on: {
          click: async () => {
            const nextExceptions = ui.state.scheduleExceptions.filter(
              (ex) => ex !== item && !(ex.id && item.id && ex.id === item.id),
            );
            await commitAdminMutation(
              { ...ui.state, scheduleExceptions: nextExceptions },
              `已刪除特別放學日 ${item.dateStr}`,
            );
          },
        },
      }),
    ),
  );

  wrap.replaceChildren(...items);
}

function parseSkipSeatsInput(rawValue, maxSeat) {
  const trimmed = String(rawValue ?? '').trim();
  if (!trimmed) {
    return { ok: true, skipSeats: [] };
  }
  const tokens = trimmed.split(/[\s,，、]+/).filter(Boolean);
  const seats = [];
  for (const token of tokens) {
    if (!/^\d+$/.test(token)) {
      return { ok: false, error: '退學／空號只可輸入純數字（嚴禁輸入學生姓名），請用逗號分隔。' };
    }
    const num = Number(token);
    if (!Number.isInteger(num) || num < 1 || num > maxSeat) {
      return { ok: false, error: `空號 ${num} 超出該班尾號範圍（1–${maxSeat}）。` };
    }
    if (!seats.includes(num)) {
      seats.push(num);
    }
  }
  seats.sort((a, b) => a - b);
  return { ok: true, skipSeats: seats };
}

function buildParentGroupMessageNoUrl(classId, classCode) {
  return `【嶺小臨時校務板提示】${classId} 班臨時簽署回條共用班碼為：${classCode}。請家長自行開啟嶺小官方網站或已收藏的臨時校務板，輸入學號及上述班碼簽署回條（為防釣魚騙案，本班群訊息絕不附帶任何網址連結）。`;
}

function renderAdminClasses() {
  const wrap = byId('admin-classes-list');
  if (!wrap) {
    return;
  }

  const cards = CLASS_IDS.map((classId) => {
    const cfg = ui.state.classes?.[classId];
    if (!cfg) {
      return null;
    }
    const activeCount = getActiveSeats(cfg).length;

    const maxSeatInput = el('input', {
      className: 'field-control',
      attrs: {
        type: 'number',
        min: '1',
        max: '45',
        'aria-label': `${classId} 班尾號`,
      },
      props: { value: String(cfg.maxSeat) },
    });

    const skipSeatsInput = el('input', {
      className: 'field-control',
      attrs: {
        type: 'text',
        placeholder: '例如：11 或 5, 11',
        'aria-label': `${classId} 班退學空號（純數字）`,
      },
      props: { value: (cfg.skipSeats ?? []).join(', ') },
    });

    const cardErr = el('p', {
      className: 'form-error',
      attrs: { role: 'alert', hidden: true },
    });

    return el(
      'div',
      { className: 'class-admin-card' },
      el(
        'div',
        { className: 'class-admin-head' },
        el(
          'div',
          {},
          el('span', { className: 'class-admin-title', text: `${classId} 班` }),
          ' ',
          el('span', { className: 'badge badge-neutral', text: `有效 ${activeCount} 人` }),
        ),
        el('span', { className: 'class-code-pill', text: `班碼：${cfg.classCode}` }),
      ),
      el(
        'div',
        { className: 'class-admin-fields' },
        el('div', { className: 'field' }, el('span', { className: 'field-label', text: '尾號' }), maxSeatInput),
        el('div', { className: 'field' }, el('span', { className: 'field-label', text: '退學／空號（純數字）' }), skipSeatsInput),
      ),
      cardErr,
      el(
        'div',
        { className: 'class-admin-actions' },
        el('button', {
          className: 'btn btn-primary btn-sm',
          text: '儲存學號設定',
          attrs: { type: 'button' },
          on: {
            click: async () => {
              const nextMax = Number(maxSeatInput.value);
              if (!Number.isInteger(nextMax) || nextMax < 1 || nextMax > 45) {
                cardErr.textContent = '尾號必須為 1 至 45 的整數。';
                cardErr.hidden = false;
                return;
              }
              const parsedSkips = parseSkipSeatsInput(skipSeatsInput.value, nextMax);
              if (!parsedSkips.ok) {
                cardErr.textContent = parsedSkips.error;
                cardErr.hidden = false;
                return;
              }
              cardErr.hidden = true;
              const nextClasses = {
                ...ui.state.classes,
                [classId]: {
                  ...cfg,
                  maxSeat: nextMax,
                  skipSeats: parsedSkips.skipSeats,
                },
              };
              await commitAdminMutation(
                { ...ui.state, classes: nextClasses },
                `已更新 ${classId} 班有效學號（尾號 ${nextMax}，有效 ${getActiveSeats(nextClasses[classId]).length} 人）`,
              );
            },
          },
        }),
        el('button', {
          className: 'btn btn-outline btn-sm',
          text: '更換新班碼',
          attrs: { type: 'button' },
          on: {
            click: async () => {
              let nextCode = generateClassCode();
              if (nextCode === cfg.classCode) {
                nextCode = generateClassCode();
              }
              const nextClasses = {
                ...ui.state.classes,
                [classId]: {
                  ...cfg,
                  classCode: nextCode,
                },
              };
              await commitAdminMutation(
                { ...ui.state, classes: nextClasses },
                `已更換 ${classId} 班共用班碼為：${nextCode}`,
              );
            },
          },
        }),
        el('button', {
          className: 'btn btn-forest btn-sm',
          text: '複製班群通知範本（零網址）',
          attrs: { type: 'button' },
          on: {
            click: async () => {
              const msg = buildParentGroupMessageNoUrl(classId, cfg.classCode);
              const copied = await copyTextSafe(msg);
              showToast(
                copied
                  ? `已複製 ${classId} 班群通知範本（不含任何網址連結）`
                  : `請手動複製：${msg}`,
                !copied,
              );
            },
          },
        }),
      ),
    );
  });

  wrap.replaceChildren(...cards.filter(Boolean));
}

function renderAdminView() {
  const lockGate = byId('admin-lock-gate');
  const workspace = byId('admin-workspace');
  if (!lockGate || !workspace) {
    return;
  }

  lockGate.hidden = ui.adminUnlocked;
  workspace.hidden = !ui.adminUnlocked;
  if (!ui.adminUnlocked) {
    return;
  }

  byId('btn-stage-1')?.classList.toggle('is-active', ui.state.stage === 1);
  byId('btn-stage-2')?.classList.toggle('is-active', ui.state.stage === 2);

  const logoBtn = byId('btn-toggle-logo');
  if (logoBtn) {
    logoBtn.textContent = ui.state.showLogo ? '目前：開啟（按此關閉）' : '目前：關閉（按此開啟）';
  }
  const demoBtn = byId('btn-toggle-demo');
  if (demoBtn) {
    demoBtn.textContent = ui.state.showDemoBadge ? '目前：顯示示範版標示（按此關閉）' : '目前：已隱藏（正式模式・按此重開）';
  }

  const postWipe = byId('admin-post-wipe-notice');
  if (postWipe) {
    postWipe.hidden = !ui.postWipeVisible;
  }

  renderAdminOptionsEditor();
  renderAdminExistingNotices();
  renderAdminExceptions();
  renderAdminClasses();
}

function renderAll() {
  if (!ui.state) {
    return;
  }
  renderChrome();
  if (ui.activeView === 'parent') {
    renderParentView();
  } else if (ui.activeView === 'teacher') {
    renderTeacherView();
  } else if (ui.activeView === 'admin') {
    renderAdminView();
  }
}

/* =========================================================
 * 事件綁定與初始化
 * ========================================================= */
function wireGradeCheckboxGroup(allCheckboxId, itemSelector) {
  const allCb = byId(allCheckboxId);
  const itemCbs = () => [...document.querySelectorAll(itemSelector)];
  if (!allCb) {
    return;
  }
  allCb.addEventListener('change', () => {
    for (const cb of itemCbs()) {
      cb.checked = allCb.checked;
    }
  });
  for (const cb of itemCbs()) {
    cb.addEventListener('change', () => {
      allCb.checked = itemCbs().every((c) => c.checked);
    });
  }
}

function getCheckedGrades(itemSelector) {
  return [...document.querySelectorAll(itemSelector)]
    .filter((cb) => cb.checked)
    .map((cb) => Number(cb.value))
    .filter((g) => Number.isInteger(g) && g >= 1 && g <= 6);
}

function resetNoticeComposerForm() {
  const form = byId('admin-notice-form');
  if (form) {
    form.reset();
  }
  const allCb = byId('admin-grade-all');
  if (allCb) {
    allCb.checked = true;
  }
  for (const cb of document.querySelectorAll('.admin-grade-cb')) {
    cb.checked = true;
  }
  ui.adminOptionsDraft = [...REPLY_PRESETS.yesno];
  const replyPanel = byId('admin-reply-config');
  if (replyPanel) {
    replyPanel.hidden = true;
  }
  const deadlineInput = byId('admin-notice-deadline');
  if (deadlineInput) {
    deadlineInput.value = toHkDatetimeLocalValue(Date.now() + 48 * 60 * 60 * 1000);
  }
  for (const errId of ['admin-pdf-live-error', 'admin-body-live-error', 'admin-notice-error']) {
    const errEl = byId(errId);
    if (errEl) {
      errEl.hidden = true;
      errEl.textContent = '';
    }
  }
  renderAdminOptionsEditor();
}

function wireEvents() {
  byId('school-logo-img')?.addEventListener('error', () => {
    ui.logoFailed = true;
    renderChrome();
  });

  for (const navBtn of document.querySelectorAll('[data-nav-view]')) {
    navBtn.addEventListener('click', () => {
      setActiveView(navBtn.getAttribute('data-nav-view'));
    });
  }

  for (const demoBtn of document.querySelectorAll('[data-demo-view]')) {
    demoBtn.addEventListener('click', () => {
      const target = demoBtn.getAttribute('data-demo-view');
      if (target === 'teacher') {
        ui.teacherUnlocked = true;
        showToast('已透過示範導覽一撳開啟「老師純睇點算頁」（零修改權限）。');
      } else if (target === 'admin') {
        ui.adminUnlocked = true;
        ui.adminPasscode = DEMO_PASSCODES.officePublish;
        showToast('已透過示範導覽一撳開啟「校務處 3 格發佈頁」。');
      }
      setActiveView(target);
    });
  }

  byId('btn-reset-demo')?.addEventListener('click', async () => {
    const res = await store.resetDemoData();
    if (res.ok) {
      ui.state = res.state;
      ui.draftOptionByNotice = {};
      ui.postWipeVisible = false;
      showToast('已還原全部模擬示範數據。');
      renderAll();
    }
  });

  // 畫面 1：篩選 & 綁定學號
  byId('parent-filter-my-grade')?.addEventListener('change', (event) => {
    ui.filterParentByGrade = Boolean(event.target.checked);
    renderParentNotices();
  });

  byId('btn-open-bind')?.addEventListener('click', () => {
    ui.bindFormOpen = !ui.bindFormOpen;
    const errEl = byId('bind-error');
    if (errEl) {
      errEl.hidden = true;
    }
    renderSiblingToolbar();
    if (ui.bindFormOpen) {
      byId('bind-code')?.focus();
    }
  });

  byId('btn-cancel-bind')?.addEventListener('click', () => {
    ui.bindFormOpen = false;
    const errEl = byId('bind-error');
    if (errEl) {
      errEl.hidden = true;
    }
    renderSiblingToolbar();
  });

  byId('bind-class')?.addEventListener('change', () => {
    updateBindSeatOptions();
  });

  byId('bind-seat')?.addEventListener('change', () => {
    updateBindConfirmationLabel(true);
  });

  byId('bind-student-form')?.addEventListener('submit', (event) => {
    event.preventDefault();
    const errEl = byId('bind-error');
    const classId = byId('bind-class').value;
    const seatNo = Number(byId('bind-seat').value);
    const codeInput = byId('bind-code').value.trim().toUpperCase();
    const confirmed = byId('bind-confirm-check').checked;

    const showBindErr = (msg) => {
      errEl.textContent = msg;
      errEl.hidden = false;
    };

    const classCfg = ui.state.classes?.[classId];
    if (!classCfg) {
      showBindErr('請選擇有效班別。');
      return;
    }
    if (!getActiveSeats(classCfg).includes(seatNo)) {
      showBindErr('所選學號無效或屬退學空號，請重新選擇。');
      return;
    }
    if (!verifyClassCode(ui.state, classId, codeInput)) {
      showBindErr(`${classId} 班共用班碼不正確，請重新核對（4 位英數）。`);
      return;
    }
    if (!confirmed) {
      showBindErr(`請先勾選確認「你所選學號係 ${classId} 班 ${seatNo} 號」。`);
      return;
    }

    errEl.hidden = true;
    const seatKey = formatSeatKey(classId, seatNo);
    const existingIdx = ui.boundStudents.findIndex((s) => s.seatKey === seatKey);
    const entry = { classId, seatNo, seatKey, classCode: codeInput };
    if (existingIdx >= 0) {
      ui.boundStudents[existingIdx] = entry;
    } else {
      ui.boundStudents.push(entry);
    }
    ui.activeStudentKey = seatKey;
    ui.selectedGrade = classCfg.grade;
    ui.bindFormOpen = false;
    byId('bind-code').value = '';
    byId('bind-confirm-check').checked = false;
    saveBoundStudents();
    showToast(`已綁定學號 ${seatKey}，現可直接於通告下方簽署回條。`);
    renderParentView();
  });

  // 畫面 2：老師解鎖與純睇控制
  byId('teacher-unlock-form')?.addEventListener('submit', (event) => {
    event.preventDefault();
    const input = byId('teacher-passcode-input');
    const errEl = byId('teacher-unlock-error');
    const code = input.value.trim();
    if (!store.verifyTeacherPasscode(code)) {
      errEl.textContent = '老師純睇碼不正確，請重新輸入。';
      errEl.hidden = false;
      return;
    }
    errEl.hidden = true;
    input.value = '';
    ui.teacherUnlocked = true;
    showToast('已進入老師純睇點算頁（零修改權限）。');
    renderTeacherView();
  });

  byId('btn-lock-teacher')?.addEventListener('click', () => {
    ui.teacherUnlocked = false;
    showToast('已鎖定老師純睇點算頁。');
    renderTeacherView();
  });

  byId('teacher-class-select')?.addEventListener('change', (event) => {
    ui.selectedTeacherClass = event.target.value;
    syncUrlWithView();
    renderTeacherView();
  });

  byId('teacher-notice-select')?.addEventListener('change', (event) => {
    ui.selectedTeacherNoticeId = event.target.value;
    renderTeacherView();
  });

  byId('btn-copy-teacher-bookmark')?.addEventListener('click', async () => {
    const bookmarkUrl = new URL(window.location.href);
    bookmarkUrl.searchParams.set('view', 'teacher');
    bookmarkUrl.searchParams.set('class', ui.selectedTeacherClass);
    const copied = await copyTextSafe(bookmarkUrl.toString());
    showToast(
      copied
        ? `已複製 ${ui.selectedTeacherClass} 班專屬純睇書籤連結！`
        : `請手動收藏此連結：${bookmarkUrl.toString()}`,
      !copied,
    );
  });

  // 畫面 3：校務處解鎖與控制
  byId('admin-unlock-form')?.addEventListener('submit', (event) => {
    event.preventDefault();
    const input = byId('admin-passcode-input');
    const errEl = byId('admin-unlock-error');
    const code = input.value.trim();
    if (!store.verifyPublisherPasscode(code)) {
      errEl.textContent = '校務處發佈碼不正確，請重新輸入。';
      errEl.hidden = false;
      return;
    }
    errEl.hidden = true;
    input.value = '';
    ui.adminUnlocked = true;
    ui.adminPasscode = code;
    showToast('已解鎖校務處 3 格發佈及管理頁。');
    renderAdminView();
  });

  byId('btn-lock-admin')?.addEventListener('click', () => {
    ui.adminUnlocked = false;
    ui.adminPasscode = '';
    showToast('已鎖定校務處管理頁。');
    renderAdminView();
  });

  byId('btn-stage-1')?.addEventListener('click', async () => {
    if (ui.state.stage === 1) return;
    await commitAdminMutation({ ...ui.state, stage: 1 }, '已切換至「第一階段（純睇定心板・零通行碼）」。');
  });

  byId('btn-stage-2')?.addEventListener('click', async () => {
    if (ui.state.stage === 2) return;
    await commitAdminMutation({ ...ui.state, stage: 2 }, '已切換至「第二階段（開啟 12 組班碼低風險回條）」。');
  });

  byId('btn-toggle-logo')?.addEventListener('click', async () => {
    const nextShow = !ui.state.showLogo;
    await commitAdminMutation(
      { ...ui.state, showLogo: nextShow },
      nextShow ? '已開啟嶺小官方校徽顯示。' : '已關閉官方校徽（改以簡潔純文字「嶺小」顯示）。',
    );
  });

  byId('btn-toggle-demo')?.addEventListener('click', async () => {
    const nextDemo = !ui.state.showDemoBadge;
    await commitAdminMutation(
      { ...ui.state, showDemoBadge: nextDemo },
      nextDemo ? '已重新開啟示範版標示與導覽列。' : '已關閉示範版標示（進入校方正式顯示外觀）。',
    );
  });

  wireGradeCheckboxGroup('admin-grade-all', '.admin-grade-cb');
  wireGradeCheckboxGroup('exc-grade-all', '.exc-grade-cb');

  byId('admin-notice-pdf-url')?.addEventListener('input', (event) => {
    const val = event.target.value.trim();
    const errEl = byId('admin-pdf-live-error');
    if (val && !isSafeSchoolUrl(val)) {
      errEl.textContent = '即時攔截：官方通告連結只限學校網站（https://www.luaaps.edu.hk/...），嚴禁貼上其他網站。';
      errEl.hidden = false;
    } else {
      errEl.hidden = true;
      errEl.textContent = '';
    }
  });

  byId('admin-notice-body')?.addEventListener('input', (event) => {
    const val = event.target.value;
    const errEl = byId('admin-body-live-error');
    if (EXTERNAL_LINK_RE.test(val)) {
      errEl.textContent = '即時攔截：為防釣魚騙案，通告純文字內不可貼上任何外部網址或連結。';
      errEl.hidden = false;
    } else {
      errEl.hidden = true;
      errEl.textContent = '';
    }
  });

  for (const radio of document.querySelectorAll('input[name="admin-has-reply"]')) {
    radio.addEventListener('change', (event) => {
      const hasReply = event.target.value === 'yes';
      byId('admin-reply-config').hidden = !hasReply;
      if (hasReply && !byId('admin-notice-deadline').value) {
        byId('admin-notice-deadline').value = toHkDatetimeLocalValue(Date.now() + 48 * 60 * 60 * 1000);
      }
    });
  }

  for (const presetBtn of document.querySelectorAll('[data-reply-preset]')) {
    presetBtn.addEventListener('click', () => {
      const key = presetBtn.getAttribute('data-reply-preset');
      if (REPLY_PRESETS[key]) {
        ui.adminOptionsDraft = [...REPLY_PRESETS[key]];
        renderAdminOptionsEditor();
      }
    });
  }

  byId('btn-add-option')?.addEventListener('click', () => {
    if (ui.adminOptionsDraft.length < 4) {
      ui.adminOptionsDraft.push('');
      renderAdminOptionsEditor();
    }
  });

  byId('btn-reset-notice-form')?.addEventListener('click', () => {
    resetNoticeComposerForm();
  });

  byId('admin-notice-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const errEl = byId('admin-notice-error');
    const hasReply = document.querySelector('input[name="admin-has-reply"]:checked')?.value === 'yes';
    const deadlineMs = hasReply ? parseHkDatetimeLocalToMs(byId('admin-notice-deadline').value) : 0;

    const rawInput = {
      title: byId('admin-notice-title').value,
      grades: getCheckedGrades('.admin-grade-cb'),
      pdfUrl: byId('admin-notice-pdf-url').value,
      bodyText: byId('admin-notice-body').value,
      hasReply,
      replyMode: hasReply ? byId('admin-reply-mode').value : 'none',
      options: hasReply ? ui.adminOptionsDraft : [],
      deadlineMs,
      createdAtMs: Date.now(),
    };

    const validated = validateNoticeInput(rawInput);
    if (!validated.ok) {
      errEl.textContent = validated.error;
      errEl.hidden = false;
      return;
    }

    errEl.hidden = true;
    const nextNotices = [validated.notice, ...(Array.isArray(ui.state.notices) ? ui.state.notices : [])];
    const ok = await commitAdminMutation(
      { ...ui.state, notices: nextNotices },
      `已成功發佈通告「${validated.notice.title}」！`,
    );
    if (ok) {
      resetNoticeComposerForm();
    }
  });

  byId('admin-exception-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const errEl = byId('admin-exception-error');
    const dateStr = byId('exc-date').value.trim();
    const dismissalTime = byId('exc-dismissal').value.trim();
    const uniform = byId('exc-uniform').value.trim();
    const note = byId('exc-note').value.trim();
    const grades = getCheckedGrades('.exc-grade-cb');

    const fail = (msg) => {
      errEl.textContent = msg;
      errEl.hidden = false;
    };

    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      fail('請選擇有效的特別放學日期。');
      return;
    }
    if (!dismissalTime || !uniform) {
      fail('請填寫特別放學時間及衣著安排。');
      return;
    }
    if (EXTERNAL_LINK_RE.test(`${dismissalTime} ${uniform} ${note}`)) {
      fail('特別放學說明不可包含網址連結。');
      return;
    }
    if (grades.length === 0) {
      fail('請至少選擇一個適用年級。');
      return;
    }

    errEl.hidden = true;
    const entry = {
      id: `EX-${Date.now()}`,
      dateStr,
      grades,
      dismissalTime,
      uniform,
      note,
    };
    const nextExceptions = [...(Array.isArray(ui.state.scheduleExceptions) ? ui.state.scheduleExceptions : []), entry];
    const ok = await commitAdminMutation(
      { ...ui.state, scheduleExceptions: nextExceptions },
      `已新增特別放學日 ${dateStr}（過日會自動還原常規時間）。`,
    );
    if (ok) {
      byId('admin-exception-form').reset();
      byId('exc-grade-all').checked = true;
      for (const cb of document.querySelectorAll('.exc-grade-cb')) {
        cb.checked = true;
      }
    }
  });

  byId('btn-print-handover')?.addEventListener('click', () => {
    window.print();
  });

  byId('btn-open-wipe')?.addEventListener('click', () => {
    byId('admin-wipe-confirm-box').hidden = false;
    byId('admin-wipe-checkbox').checked = false;
    byId('btn-confirm-wipe').disabled = true;
  });

  byId('admin-wipe-checkbox')?.addEventListener('change', (event) => {
    byId('btn-confirm-wipe').disabled = !event.target.checked;
  });

  byId('btn-cancel-wipe')?.addEventListener('click', () => {
    byId('admin-wipe-confirm-box').hidden = true;
    byId('admin-wipe-checkbox').checked = false;
    byId('btn-confirm-wipe').disabled = true;
  });

  byId('btn-confirm-wipe')?.addEventListener('click', async () => {
    const cleanState = createCleanEmptyState(ui.state);
    const res = await store.wipeAllRecords(ui.adminPasscode, cleanState);
    if (!res.ok) {
      showToast(res.error || '清空失敗，請檢查校務處發佈碼。', true);
      return;
    }
    ui.state = res.state;
    ui.draftOptionByNotice = {};
    ui.postWipeVisible = true;
    byId('admin-wipe-confirm-box').hidden = true;
    byId('admin-wipe-checkbox').checked = false;
    byId('btn-confirm-wipe').disabled = true;
    showToast('已清空全部通告、特別日子及回條紀錄，請聯絡 IT 刪除代管空間完成退場。');
    renderAll();
  });
}

async function init() {
  const params = new URLSearchParams(window.location.search);
  const urlView = params.get('view');
  if (urlView === 'parent' || urlView === 'teacher' || urlView === 'admin') {
    ui.activeView = urlView;
  }
  const urlClass = params.get('class')?.trim().toUpperCase();
  if (urlClass && CLASS_IDS.includes(urlClass)) {
    ui.selectedTeacherClass = urlClass;
  }

  const savedBound = loadBoundStudents();
  ui.boundStudents = savedBound.list;
  ui.activeStudentKey = savedBound.activeKey;

  ui.state = await store.loadState();

  const activeStudent = getActiveBoundStudent();
  if (activeStudent && ui.state.classes?.[activeStudent.classId]?.grade) {
    ui.selectedGrade = ui.state.classes[activeStudent.classId].grade;
  }

  const deadlineInput = byId('admin-notice-deadline');
  if (deadlineInput) {
    deadlineInput.value = toHkDatetimeLocalValue(Date.now() + 48 * 60 * 60 * 1000);
  }
  const excDateInput = byId('exc-date');
  if (excDateInput) {
    excDateInput.value = getNextSchoolDayIso(getHkTodayIsoDate());
  }

  wireEvents();

  store.subscribe((updatedState) => {
    ui.state = updatedState;
    renderAll();
  });

  renderAll();
}

init();
