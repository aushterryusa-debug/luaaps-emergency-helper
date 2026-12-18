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
} from './domain.js';
import { api } from './api-client.js';

const SEATS_STORAGE_KEY = 'luaaps_parent_seats_v2';
const ACTIVE_VIEW_SESSION_KEY = 'luaaps_active_view_v2';
const MAX_SIBLINGS = 5;

const REPLY_PRESETS = Object.freeze({
  yesno: ['參加活動', '不參加活動'],
  dismissal: ['已知悉並參加（家長接回）', '已知悉並參加（照搭校車）', '已知悉，不參加'],
  attend: ['出席', '請假'],
  ack: ['已知悉', '有疑問，請老師聯絡'],
});

const AUDIT_ACTION_LABELS = Object.freeze({
  system_seed: '初始化示範資料',
  staff_login: '教職員登入',
  notice_create: '發佈通告／功課',
  notice_update: '修改通告／功課',
  notice_delete: '刪除通告／功課',
  exception_upsert: '設定特別放學日',
  exception_delete: '刪除特別放學日',
  settings_update: '更新學校設定',
  class_config_update: '更新班級學號設定',
  seat_code_reset: '單獨重設手冊碼',
  seat_code_batch_generate: '整班重設手冊碼',
  staff_code_reset: '重設教職員崗位碼',
});

const HK_LOCAL_INPUT_FMT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Hong_Kong',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const state = {
  view: 'parent',
  serverClockOffsetMs: 0,
  publicLastSyncMs: 0,
  staffLastSyncMs: 0,
  settings: {
    showLogo: true,
    showDemoBadge: false,
    regularSchedule: { ...DEFAULT_REGULAR_SCHEDULE },
  },
  classesMap: {},
  scheduleExceptions: [],
  publicNotices: [],
  session: null,
  dashboard: null,
  parentSeats: [],
  activeSeatKey: '',
  parentSelectedClass: 'ALL',
  parentFilter: 'all',
  parentBindFormOpen: false,
  parentRepliesBySeat: {},
  parentDraftSelections: {},
  parentReplyErrors: {},
  parentInvalidatedSeats: [],
  teacherTallyNoticeId: '',
  adminTab: 'daily',
  adminMatrixNoticeId: '',
  adminMatrixSelectedClass: '',
  adminEditingExceptionId: '',
  activeConfirmAction: null,
  activeSecretCopyText: '',
  activePrintSlips: null,
  toastTimer: null,
};

function byId(id) {
  return document.getElementById(id);
}

function clear(node) {
  while (node && node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, val] of Object.entries(attrs || {})) {
    if (val === undefined || val === null || val === false) {
      continue;
    }
    if (key === 'className') {
      node.className = String(val);
    } else if (key === 'text') {
      node.textContent = String(val);
    } else if (key === 'htmlFor' || key === 'for') {
      node.htmlFor = String(val);
    } else if (key === 'dataset' && typeof val === 'object') {
      for (const [dk, dv] of Object.entries(val)) {
        if (dv !== undefined && dv !== null) {
          node.dataset[dk] = String(dv);
        }
      }
    } else if (key.startsWith('on') && typeof val === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), val);
    } else if (key === 'checked' || key === 'disabled' || key === 'hidden' || key === 'readOnly' || key === 'selected') {
      node[key] = Boolean(val);
    } else if (key === 'value') {
      node.value = String(val);
    } else {
      node.setAttribute(key, String(val));
    }
  }
  for (const child of children.flat()) {
    if (child === undefined || child === null || child === false) {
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

function nowServerMs() {
  return Date.now() + state.serverClockOffsetMs;
}

function syncServerClock(serverTimeMs, target) {
  const num = Number(serverTimeMs);
  if (Number.isFinite(num) && num > 0) {
    state.serverClockOffsetMs = num - Date.now();
    if (target === 'public') {
      state.publicLastSyncMs = num;
    } else if (target === 'staff') {
      state.staffLastSyncMs = num;
    }
  }
}

function toClassesMap(raw) {
  const map = {};
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (item && item.classId) {
        map[String(item.classId).toUpperCase()] = { ...item, classId: String(item.classId).toUpperCase() };
      }
    }
  } else if (raw && typeof raw === 'object') {
    for (const cid of CLASS_IDS) {
      if (raw[cid]) {
        map[cid] = { ...raw[cid], classId: cid };
      }
    }
  }
  return map;
}

function normalizeRepliesBySeat(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') {
    return out;
  }
  for (const [seatKey, val] of Object.entries(raw)) {
    if (Array.isArray(val)) {
      const inner = {};
      for (const rec of val) {
        if (rec && rec.noticeId) {
          inner[rec.noticeId] = rec;
        }
      }
      out[seatKey] = inner;
    } else if (val && typeof val === 'object') {
      out[seatKey] = { ...val };
    }
  }
  return out;
}

function showToast(message, isError = false) {
  const box = byId('app-toast');
  if (!box) {
    return;
  }
  box.textContent = message;
  box.className = isError ? 'app-toast is-error' : 'app-toast';
  box.hidden = false;
  if (state.toastTimer) {
    window.clearTimeout(state.toastTimer);
  }
  state.toastTimer = window.setTimeout(() => {
    box.hidden = true;
  }, 4200);
}

function setFormError(id, message) {
  const node = byId(id);
  if (!node) {
    return;
  }
  if (message) {
    node.textContent = message;
    node.hidden = false;
  } else {
    node.textContent = '';
    node.hidden = true;
  }
}

function msToHkDatetimeLocal(ms) {
  const parts = HK_LOCAL_INPUT_FMT.formatToParts(new Date(ms));
  const map = {};
  for (const part of parts) {
    if (part.type !== 'literal') {
      map[part.type] = part.value;
    }
  }
  return `${map.year}-${map.month}-${map.day}T${map.hour}:${map.minute}`;
}

function hkDatetimeLocalToMs(value) {
  const trimmed = String(value ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(trimmed)) {
    return 0;
  }
  const ms = Date.parse(`${trimmed}:00+08:00`);
  return Number.isFinite(ms) ? ms : 0;
}

function downloadTextFile(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = el('a', { href: url, download: filename });
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function copyText(text, successMsg) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const area = el('textarea', { value: text });
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      document.body.removeChild(area);
    }
    showToast(successMsg);
  } catch {
    showToast('未能自動複製，請手動選取文字複製。', true);
  }
}

function loadParentSeatsFromStorage() {
  try {
    const raw = window.localStorage.getItem(SEATS_STORAGE_KEY);
    if (!raw) {
      return;
    }
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed?.seats) ? parsed.seats : [];
    state.parentSeats = list
      .filter((s) => s && typeof s.seatKey === 'string' && typeof s.seatGrant === 'string' && CLASS_IDS.includes(s.classId))
      .slice(0, MAX_SIBLINGS)
      .map((s) => ({
        seatKey: s.seatKey,
        classId: s.classId,
        seatNo: Number(s.seatNo),
        grade: Number(s.grade) || classIdToGrade(s.classId),
        seatGrant: s.seatGrant,
      }));
    const savedActive = typeof parsed?.activeSeatKey === 'string' ? parsed.activeSeatKey : '';
    const active = state.parentSeats.find((s) => s.seatKey === savedActive) || state.parentSeats[0] || null;
    state.activeSeatKey = active ? active.seatKey : '';
    if (active) {
      state.parentSelectedClass = active.classId;
    }
  } catch {
    state.parentSeats = [];
    state.activeSeatKey = '';
  }
}

function saveParentSeatsToStorage() {
  try {
    const payload = {
      seats: state.parentSeats.map((s) => ({
        seatKey: s.seatKey,
        classId: s.classId,
        seatNo: s.seatNo,
        grade: s.grade,
        seatGrant: s.seatGrant,
      })),
      activeSeatKey: state.activeSeatKey,
    };
    window.localStorage.setItem(SEATS_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    return;
  }
}

function getActiveParentSeat() {
  return state.parentSeats.find((s) => s.seatKey === state.activeSeatKey) || state.parentSeats[0] || null;
}

function saveActiveView(view) {
  try {
    window.sessionStorage.setItem(ACTIVE_VIEW_SESSION_KEY, view);
  } catch {
    return;
  }
}

function loadSavedView() {
  try {
    return window.sessionStorage.getItem(ACTIVE_VIEW_SESSION_KEY) || '';
  } catch {
    return '';
  }
}

function openConfirmModal(title, desc, okLabel, onConfirm) {
  byId('confirm-modal-title').textContent = title;
  byId('confirm-modal-desc').textContent = desc;
  byId('btn-confirm-ok').textContent = okLabel || '確定執行';
  state.activeConfirmAction = onConfirm;
  byId('confirm-modal').hidden = false;
}

function closeConfirmModal() {
  state.activeConfirmAction = null;
  byId('confirm-modal').hidden = true;
}

function openOneTimeCodeModal({ title, desc, label, code }) {
  byId('secret-modal-title').textContent = title;
  byId('secret-modal-desc').textContent = desc;
  const body = byId('secret-modal-body');
  clear(body);
  body.appendChild(
    el(
      'div',
      { className: 'one-time-code-box' },
      el('div', { className: 'field-label', text: label }),
      el('div', { className: 'one-time-code-value', text: code }),
    ),
  );
  state.activeSecretCopyText = code;
  state.activePrintSlips = null;
  byId('btn-secret-copy').hidden = false;
  byId('btn-secret-print').hidden = true;
  byId('secret-modal').hidden = false;
}

function openSlipsPreviewModal(classId, slips) {
  byId('secret-modal-title').textContent = `${classId} 班無名手冊碼紙條（共 ${slips.length} 張）`;
  byId('secret-modal-desc').textContent = '此批 6 位手冊碼僅顯示一次，舊碼已即時作廢。請立即列印 1 頁 A4 紙條派發，完成後按「已完成，清除畫面」。';
  const body = byId('secret-modal-body');
  clear(body);
  const grid = el('div', { className: 'slips-preview-grid' });
  for (const slip of slips) {
    grid.appendChild(
      el(
        'div',
        { className: 'slip-preview-card' },
        el('div', { className: 'slip-preview-seat', text: slip.seatKey }),
        el('div', { className: 'slip-preview-code', text: slip.code }),
      ),
    );
  }
  body.appendChild(grid);
  state.activeSecretCopyText = '';
  state.activePrintSlips = { classId, slips };
  byId('btn-secret-copy').hidden = true;
  byId('btn-secret-print').hidden = false;
  byId('secret-modal').hidden = false;
}

function closeSecretModal() {
  state.activeSecretCopyText = '';
  state.activePrintSlips = null;
  clear(byId('secret-modal-body'));
  byId('secret-modal').hidden = true;
  if (!state.session && (state.view === 'admin' || state.view === 'teacher')) {
    saveActiveView('parent');
    setFormError('staff-login-error', '');
    setView('staff-login');
    const codeInput = byId('staff-code-input');
    if (codeInput) {
      codeInput.focus();
    }
  }
}

function clearPrintMode() {
  document.body.classList.remove('print-mode-slips', 'print-mode-handover');
  clear(byId('print-output'));
}

function triggerPrintSlips() {
  if (!state.activePrintSlips) {
    return;
  }
  const { classId, slips } = state.activePrintSlips;
  const output = byId('print-output');
  clear(output);
  output.appendChild(
    el(
      'div',
      { className: 'print-slips-header' },
      el('h1', { text: `${SCHOOL_INFO.nameZh}｜${classId} 班學生手冊 6 位家庭碼（零姓名）` }),
      el('p', { text: `共 ${slips.length} 個有效學號・請剪開貼於對應學生手冊・查詢 ${SCHOOL_INFO.phone}` }),
    ),
  );
  const grid = el('div', { className: 'print-slips-grid' });
  for (const slip of slips) {
    grid.appendChild(
      el(
        'div',
        { className: 'print-slip-cell' },
        el('div', { className: 'print-slip-school', text: `${SCHOOL_INFO.nameZh} 臨時校務板` }),
        el('div', { className: 'print-slip-seat', text: `學號：${slip.seatKey}` }),
        el('div', { className: 'print-slip-code', text: slip.code }),
        el('div', { className: 'print-slip-note', text: '僅供簽回條・零姓名・絕不收費' }),
      ),
    );
  }
  output.appendChild(grid);
  document.body.classList.remove('print-mode-handover');
  document.body.classList.add('print-mode-slips');
  window.print();
}

function triggerPrintAdminHandover() {
  if (!state.session || state.session.role !== 'admin') {
    return;
  }
  const output = byId('print-output');
  clear(output);
  output.appendChild(
    el(
      'div',
      { className: 'print-handover-head' },
      el('h1', { text: `${SCHOOL_INFO.nameZh}｜臨時校務板「校務處 1 頁交接單」` }),
      el('p', { text: `適用情境：eClass 停機期間臨時校務與簡單回條・校務處電話：${SCHOOL_INFO.phone}` }),
    ),
  );
  output.appendChild(
    el(
      'div',
      { className: 'print-block' },
      el('h2', { text: '一、三項絕對守則（零私隱・防詐騙）' }),
      el(
        'ul',
        {},
        el('li', { text: '本系統絕不收費、絕不收集學生姓名、電話或電郵、絕不設自由留言欄。' }),
        el('li', { text: `通告原檔連結只限學校官網（${SCHOOL_INFO.website}），內文自動攔截外部網址。` }),
        el('li', { text: '紙本為準：如紙本回條與網上紀錄有出入，一律以家長親簽紙本為準。' }),
      ),
    ),
  );
  output.appendChild(
    el(
      'div',
      { className: 'print-block' },
      el('h2', { text: '二、權限分工與保管原則（本紙不印出任何密碼）' }),
      el(
        'table',
        { className: 'print-table' },
        el(
          'tbody',
          {},
          el('tr', {}, el('th', { text: '崗位' }), el('th', { text: '權限範圍' }), el('th', { text: '校方內部保管位置（手寫填備）' })),
          el('tr', {}, el('td', { text: '校務處管理碼' }), el('td', { text: '發佈全校／年級／單班通告、管理 12 班及崗位碼、復常清空' }), el('td', { text: '校長／校務處主責職員（建議至少兩人分管）' })),
          el('tr', {}, el('td', { text: '班主任崗位碼' }), el('td', { text: '只限發佈及修改本班功課／回條、點算本班、重設本班手冊碼' }), el('td', { text: '各班班主任獨立保管，離任可單獨重設' })),
          el('tr', {}, el('td', { text: '校隊老師崗位碼' }), el('td', { text: '只限發佈所屬校隊自由報名項目及點算' }), el('td', { text: '相關負責老師保管' })),
          el('tr', {}, el('td', { text: '學生 6 位手冊碼' }), el('td', { text: '只綁定單一學號，各家庭無法互看他人回覆' }), el('td', { text: '印製 A4 無名紙條貼入學生手冊；遺失可單獨重設' })),
        ),
      ),
    ),
  );
  output.appendChild(
    el(
      'div',
      { className: 'print-block' },
      el('h2', { text: '三、日常操作要點' }),
      el(
        'ol',
        {},
        el('li', { text: '點按頁頂右上角「教職員入口」輸入崗位碼，系統會自動開啟對應工作台。' }),
        el('li', { text: '校務處可於「日常運作」一屏檢視 12 班回條完成度、點按班格複製無名催交句或下載乾淨試算表（.csv）。' }),
        el('li', { text: '修改已收家長回覆的通告時，系統會自動鎖定選項文字以免統計錯配，仍可更改標題、內文或延長截止時間。' }),
      ),
    ),
  );
  output.appendChild(
    el(
      'div',
      { className: 'print-block' },
      el('h2', { text: '四、eClass 復常退場步驟' }),
      el(
        'ol',
        {},
        el('li', { text: '下載保存各份回條試算表（.csv）及「全校完整備份（.json）」至學校內聯網。' }),
        el('li', { text: '於「設定、派碼與復常退場」按「一鍵清空所有雲端紀錄」，二次輸入管理碼並核對歸零結果（0/0/0）。' }),
        el('li', { text: '通知校方 IT 停用此臨時獨立代管空間，並通知家長回復使用 eClass。' }),
      ),
    ),
  );
  document.body.classList.remove('print-mode-slips');
  document.body.classList.add('print-mode-handover');
  window.print();
}

function renderHeaderChrome() {
  const logoImg = byId('school-logo-img');
  const logoFallback = byId('school-logo-fallback');
  const demoPill = byId('demo-badge-pill');
  const showLogo = Boolean(state.settings?.showLogo ?? true);
  const showDemo = Boolean(state.settings?.showDemoBadge ?? false);

  if (showLogo && logoImg.dataset.loadFailed !== '1') {
    logoImg.hidden = false;
    logoFallback.hidden = true;
  } else {
    logoImg.hidden = true;
    logoFallback.hidden = false;
  }
  demoPill.hidden = !showDemo;

  const entryBtn = byId('btn-header-staff-entry');
  const staffBar = byId('header-staff-bar');
  const rolePill = byId('header-staff-role');
  const toggleBtn = byId('btn-header-toggle-view');

  if (state.session) {
    entryBtn.hidden = true;
    staffBar.hidden = false;
    rolePill.textContent = state.session.label;
    const isStaffView = state.view === 'teacher' || state.view === 'admin';
    toggleBtn.textContent = isStaffView ? '家長主頁' : '工作台';
  } else {
    entryBtn.hidden = false;
    staffBar.hidden = true;
  }
}

function setView(nextView) {
  state.view = nextView;
  byId('view-parent').hidden = nextView !== 'parent';
  byId('view-staff-login').hidden = nextView !== 'staff-login';
  byId('view-teacher').hidden = nextView !== 'teacher';
  byId('view-admin').hidden = nextView !== 'admin';
  if (nextView === 'parent' || nextView === 'teacher' || nextView === 'admin') {
    saveActiveView(nextView);
  }
  renderHeaderChrome();
}

function renderParentClassPills() {
  const container = byId('parent-class-pills');
  clear(container);
  const options = [{ id: 'ALL', label: '全校' }, ...CLASS_IDS.map((cid) => ({ id: cid, label: cid }))];
  for (const item of options) {
    const active = state.parentSelectedClass === item.id;
    container.appendChild(
      el('button', {
        type: 'button',
        className: active ? 'class-pill-btn is-active' : 'class-pill-btn',
        text: item.label,
        'aria-pressed': active ? 'true' : 'false',
        onClick: () => {
          state.parentSelectedClass = item.id;
          renderParentView();
        },
      }),
    );
  }
  byId('parent-active-class-label').textContent =
    state.parentSelectedClass === 'ALL' ? '全校' : `${state.parentSelectedClass} 班`;
}

function renderParentSchedule() {
  const container = byId('schedule-cards');
  clear(container);

  const todayIso = getHkTodayIsoDate(nowServerMs());
  const nextSchoolIso = getNextSchoolDayIso(todayIso);
  const classArg = state.parentSelectedClass === 'ALL' ? 'ALL' : state.parentSelectedClass;

  const days = [
    { heading: '今日', info: resolveScheduleForClass(state.settings, state.scheduleExceptions, classArg, todayIso) },
    { heading: '下個上課日', info: resolveScheduleForClass(state.settings, state.scheduleExceptions, classArg, nextSchoolIso) },
  ];

  for (const day of days) {
    const card = el(
      'div',
      { className: day.info.isException ? 'schedule-day-card is-exception' : 'schedule-day-card' },
      el(
        'div',
        { className: 'schedule-day-head' },
        el('span', { className: 'schedule-day-label', text: day.heading }),
        el('span', { className: 'schedule-day-date', text: `${day.info.dateStr}（${day.info.weekdayLabel}）` }),
        day.info.isException ? el('span', { className: 'badge badge-exception', text: '特別安排' }) : null,
      ),
      el('p', { className: 'schedule-time', text: day.info.dismissalTime }),
      el('p', { className: 'schedule-uniform', text: `衣著：${day.info.uniform}` }),
      day.info.note ? el('p', { className: 'schedule-note', text: day.info.note }) : null,
    );
    container.appendChild(card);
  }

  const upcomingBox = byId('schedule-upcoming-box');
  const upcoming = state.scheduleExceptions
    .filter((ex) => {
      if (!ex || !ex.dateStr || ex.dateStr <= nextSchoolIso) {
        return false;
      }
      const targets = Array.isArray(ex.targetClasses) ? ex.targetClasses : [];
      if (classArg === 'ALL') {
        return targets.includes('ALL') || CLASS_IDS.every((cid) => targets.includes(cid));
      }
      return targets.includes('ALL') || targets.includes(classArg);
    })
    .sort((a, b) => String(a.dateStr).localeCompare(String(b.dateStr)));

  if (upcoming.length > 0) {
    const nextEx = upcoming[0];
    const targetLabel = formatTargetsLabel(nextEx.targetClasses);
    upcomingBox.textContent = `特別安排預告：${nextEx.dateStr}（${targetLabel}）${nextEx.dismissalTime}・衣著：${nextEx.uniform}${nextEx.note ? `（${nextEx.note}）` : ''}`;
    upcomingBox.hidden = false;
  } else {
    upcomingBox.hidden = true;
  }
}

function renderParentBindStrip() {
  const alertBox = byId('parent-invalidated-alert');
  if (state.parentInvalidatedSeats.length > 0) {
    alertBox.textContent = `校方已重設 ${state.parentInvalidatedSeats.join('、')} 手冊碼，請輸入新手冊碼重新綁定。`;
    alertBox.hidden = false;
  } else {
    alertBox.hidden = true;
  }

  const chipsWrap = byId('sibling-chips');
  const toggleBtn = byId('btn-toggle-bind-form');
  const form = byId('bind-seat-form');
  const cancelBtn = byId('btn-bind-cancel');

  clear(chipsWrap);
  if (state.parentSeats.length > 0) {
    chipsWrap.hidden = false;
    for (const seat of state.parentSeats) {
      const isActive = seat.seatKey === state.activeSeatKey;
      chipsWrap.appendChild(
        el(
          'div',
          { className: isActive ? 'sibling-chip-group is-active' : 'sibling-chip-group' },
          el('button', {
            type: 'button',
            className: 'sibling-chip-btn',
            text: seat.seatKey,
            'aria-pressed': isActive ? 'true' : 'false',
            onClick: () => {
              state.activeSeatKey = seat.seatKey;
              state.parentSelectedClass = seat.classId;
              saveParentSeatsToStorage();
              renderParentView();
            },
          }),
          el('button', {
            type: 'button',
            className: 'sibling-remove-btn',
            text: '×',
            'aria-label': `移除 ${seat.seatKey}`,
            onClick: () => {
              state.parentSeats = state.parentSeats.filter((s) => s.seatKey !== seat.seatKey);
              delete state.parentRepliesBySeat[seat.seatKey];
              if (state.activeSeatKey === seat.seatKey) {
                const fallback = state.parentSeats[0] || null;
                state.activeSeatKey = fallback ? fallback.seatKey : '';
                if (fallback) {
                  state.parentSelectedClass = fallback.classId;
                }
              }
              saveParentSeatsToStorage();
              renderParentView();
              showToast(`已於本機移除 ${seat.seatKey} 綁定。`);
            },
          }),
        ),
      );
    }
    toggleBtn.hidden = state.parentSeats.length >= MAX_SIBLINGS;
    toggleBtn.textContent = state.parentBindFormOpen ? '收起輸入框' : '+ 加綁弟妹';
    form.hidden = !state.parentBindFormOpen;
    cancelBtn.hidden = false;
  } else {
    chipsWrap.hidden = true;
    toggleBtn.hidden = true;
    form.hidden = false;
    cancelBtn.hidden = true;
  }
}

function renderParentReplyBox(notice) {
  const activeSeat = getActiveParentSeat();
  const expired = Number(notice.deadlineMs) > 0 && nowServerMs() > Number(notice.deadlineMs);
  const deadlineText = expired
    ? `已於 ${formatHkTimestamp(notice.deadlineMs)} 截止（已鎖定）`
    : `截止時間：${formatHkTimestamp(notice.deadlineMs)}`;

  const box = el(
    'div',
    { className: 'reply-box' },
    el(
      'div',
      { className: 'reply-box-header' },
      el('span', { className: 'reply-box-title', text: activeSeat ? `頁內簽署回條（學號：${activeSeat.seatKey}）` : '頁內簽署回條' }),
      el('span', { className: expired ? 'reply-deadline is-expired' : 'reply-deadline', text: deadlineText }),
    ),
  );

  if (!activeSeat) {
    box.appendChild(
      el(
        'div',
        { className: 'reply-ineligible-banner' },
        '請先於上方輸入學生手冊 6 位家庭碼綁定學號，即可直接點選確認回條。',
      ),
    );
    box.appendChild(
      el('button', {
        type: 'button',
        className: 'btn btn-outline btn-xs',
        text: '前往輸入 6 位手冊碼',
        onClick: () => {
          state.parentBindFormOpen = true;
          renderParentBindStrip();
          const input = byId('bind-seat-code');
          if (input) {
            input.scrollIntoView({ behavior: 'smooth', block: 'center' });
            input.focus();
          }
        },
      }),
    );
    return box;
  }

  const eligible = Array.isArray(notice.targetClasses) && notice.targetClasses.includes(activeSeat.classId);
  if (!eligible) {
    box.appendChild(
      el('div', {
        className: 'reply-ineligible-banner',
        text: `此回條不適用於目前所選學號（${activeSeat.seatKey}）；如欲為另一位子女簽署，請切換上方學號。`,
      }),
    );
    return box;
  }

  const seatReplies = state.parentRepliesBySeat[activeSeat.seatKey] || {};
  const savedRecord = seatReplies[notice.id] || null;
  const draftKey = `${activeSeat.seatKey}__${notice.id}`;
  const selectedIndex =
    draftKey in state.parentDraftSelections
      ? state.parentDraftSelections[draftKey]
      : savedRecord && Number.isInteger(savedRecord.optionIndex)
        ? savedRecord.optionIndex
        : -1;

  if (savedRecord && Number.isInteger(savedRecord.optionIndex) && notice.options[savedRecord.optionIndex]) {
    const editNote = savedRecord.editCount >= 2 ? `・已更新第 ${savedRecord.editCount} 次` : '';
    box.appendChild(
      el('div', {
        className: 'reply-submitted-banner',
        text: `已於 ${formatHkTimestamp(savedRecord.updatedAtMs)} 紀錄「${notice.options[savedRecord.optionIndex]}」（無須抄寫編號入手冊）${editNote}`,
      }),
    );
  }

  const optionsList = el('div', { className: 'reply-options-list', role: 'radiogroup', 'aria-label': `${notice.title} 回條選項` });
  const radioName = `reply-opt-${notice.id}-${activeSeat.seatKey}`;

  (notice.options || []).forEach((optLabel, idx) => {
    const isChecked = selectedIndex === idx;
    const radio = el('input', {
      type: 'radio',
      name: radioName,
      value: String(idx),
      checked: isChecked,
      disabled: expired,
      onChange: () => {
        state.parentDraftSelections[draftKey] = idx;
        delete state.parentReplyErrors[draftKey];
      },
    });
    optionsList.appendChild(
      el(
        'label',
        { className: expired ? 'reply-option-label is-disabled' : 'reply-option-label' },
        radio,
        el('span', { text: optLabel }),
      ),
    );
  });
  box.appendChild(optionsList);

  const errMsg = state.parentReplyErrors[draftKey] || '';
  if (errMsg) {
    box.appendChild(el('p', { className: 'form-error', role: 'alert', text: errMsg }));
  }

  const submitBtn = el('button', {
    type: 'button',
    className: 'btn btn-primary',
    text: expired ? '已過截止時間（系統自動鎖定）' : savedRecord ? '更改並更新回條' : '確認提交回條',
    disabled: expired,
    onClick: async () => {
      const chosen =
        draftKey in state.parentDraftSelections
          ? state.parentDraftSelections[draftKey]
          : savedRecord && Number.isInteger(savedRecord.optionIndex)
            ? savedRecord.optionIndex
            : -1;
      if (!Number.isInteger(chosen) || chosen < 0 || chosen >= (notice.options || []).length) {
        state.parentReplyErrors[draftKey] = '請先點選其中一個回條選項。';
        renderParentNotices();
        return;
      }
      delete state.parentReplyErrors[draftKey];
      submitBtn.disabled = true;
      submitBtn.textContent = '正在傳送至學校系統…';
      try {
        const res = await api.submitReply({
          seatGrant: activeSeat.seatGrant,
          noticeId: notice.id,
          optionIndex: chosen,
        });
        syncServerClock(res.serverTimeMs, 'public');
        if (!state.parentRepliesBySeat[activeSeat.seatKey]) {
          state.parentRepliesBySeat[activeSeat.seatKey] = {};
        }
        state.parentRepliesBySeat[activeSeat.seatKey][notice.id] = res.record;
        state.parentDraftSelections[draftKey] = res.record.optionIndex;
        renderParentNotices();
        showToast(`已成功紀錄 ${activeSeat.seatKey} 的回條選擇。`);
      } catch (err) {
        if (err && err.status === 401) {
          await refreshParentMyReplies();
          state.parentReplyErrors[draftKey] = err.message || '此學號手冊碼已失效或已被校方重設，請重新綁定新手冊碼。';
        } else {
          state.parentReplyErrors[draftKey] = `${err?.message || '提交失敗'}（未能寫入學校紀錄，請檢查網絡後重試，或改交親簽紙本回條）`;
        }
        renderParentView();
      }
    },
  });
  box.appendChild(submitBtn);
  box.appendChild(
    el('p', {
      className: 'reply-privacy-note',
      text: `溫馨提示：本頁不設留言欄；如有食物敏感、服藥指示或特別接送叮囑，請寫於學生手冊或致電校務處 ${SCHOOL_INFO.phone}。`,
    }),
  );
  return box;
}

function renderParentNotices() {
  const syncEl = byId('parent-sync-time');
  syncEl.textContent = state.publicLastSyncMs ? formatHkClockTime(state.publicLastSyncMs) : '尚未同步';

  for (const btn of document.querySelectorAll('[data-parent-filter]')) {
    const active = btn.dataset.parentFilter === state.parentFilter;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  }

  const list = byId('parent-notices-list');
  clear(list);

  const filtered = state.publicNotices
    .filter((n) => {
      if (state.parentSelectedClass !== 'ALL') {
        if (!Array.isArray(n.targetClasses) || !n.targetClasses.includes(state.parentSelectedClass)) {
          return false;
        }
      }
      if (state.parentFilter === 'reply') {
        return Boolean(n.hasReply);
      }
      if (state.parentFilter === 'homework') {
        return n.category === 'homework';
      }
      return true;
    })
    .sort((a, b) => Number(b.createdAtMs || 0) - Number(a.createdAtMs || 0));

  if (filtered.length === 0) {
    list.appendChild(
      el('div', {
        className: 'empty-state',
        text: '目前所選條件下暫無校務通告或功課提醒。',
      }),
    );
    return;
  }

  for (const notice of filtered) {
    const isHomework = notice.category === 'homework';
    const targetLabel = formatTargetsLabel(notice.targetClasses, notice.teamScope);
    const expired = Boolean(notice.hasReply && Number(notice.deadlineMs) > 0 && nowServerMs() > Number(notice.deadlineMs));
    const badges = el(
      'div',
      { className: 'badge-row' },
      el('span', { className: isHomework ? 'badge badge-homework' : 'badge badge-notice', text: isHomework ? '功課・帶備提醒' : '校務通告' }),
      targetLabel ? el('span', { className: 'badge badge-grade', text: targetLabel }) : null,
      notice.hasReply
        ? el('span', {
            className: notice.replyMode === 'opt_in' ? 'badge badge-optin' : 'badge badge-reply',
            text: notice.replyMode === 'opt_in' ? '自由報名回條' : '需簽回條',
          })
        : null,
      expired ? el('span', { className: 'badge badge-locked', text: '已截止' }) : null,
    );

    const editedText =
      Number(notice.updatedAtMs) > Number(notice.createdAtMs) + 60000
        ? `（修訂於 ${formatHkTimestamp(notice.updatedAtMs)}）`
        : '';
    const metaLine = el('p', {
      className: 'notice-meta-line',
      text: `發佈單位：${notice.authorLabel || '校務處'}・發佈時間：${formatHkTimestamp(notice.createdAtMs)}${editedText}`,
    });

    const card = el(
      'article',
      { className: isHomework ? 'notice-card is-homework' : 'notice-card' },
      badges,
      el('h3', { className: 'notice-title', text: notice.title }),
      metaLine,
      notice.bodyText ? el('p', { className: 'notice-body', text: notice.bodyText }) : null,
    );

    if (notice.pdfUrl && isAllowedSchoolPdfUrl(notice.pdfUrl)) {
      card.appendChild(
        el(
          'div',
          { className: 'notice-pdf-row' },
          el('a', {
            className: 'btn btn-outline btn-xs',
            href: notice.pdfUrl,
            target: '_blank',
            rel: 'noopener noreferrer',
            text: '查看學校官網通告原檔',
          }),
        ),
      );
    }

    if (notice.hasReply) {
      card.appendChild(renderParentReplyBox(notice));
    }

    list.appendChild(card);
  }
}

function renderParentView() {
  renderParentClassPills();
  renderParentSchedule();
  renderParentBindStrip();
  renderParentNotices();
}

async function refreshPublicData() {
  const data = await api.getPublic();
  syncServerClock(data.serverTimeMs, 'public');
  if (data.settings) {
    state.settings = {
      showLogo: Boolean(data.settings.showLogo),
      showDemoBadge: Boolean(data.settings.showDemoBadge),
      regularSchedule: {
        ...DEFAULT_REGULAR_SCHEDULE,
        ...(data.settings.regularSchedule || {}),
      },
    };
  }
  state.classesMap = toClassesMap(data.classes);
  state.scheduleExceptions = Array.isArray(data.scheduleExceptions) ? data.scheduleExceptions : [];
  state.publicNotices = Array.isArray(data.notices) ? data.notices : [];
  renderHeaderChrome();
}

async function refreshParentMyReplies() {
  if (state.parentSeats.length === 0) {
    state.parentRepliesBySeat = {};
    return;
  }
  const grants = state.parentSeats.map((s) => s.seatGrant);
  const res = await api.getMyReplies({ seatGrants: grants });
  syncServerClock(res.serverTimeMs, 'public');
  const invalidated = Array.isArray(res.invalidatedSeatKeys) ? res.invalidatedSeatKeys : [];
  if (invalidated.length > 0) {
    state.parentInvalidatedSeats = invalidated;
    const badSet = new Set(invalidated);
    state.parentSeats = state.parentSeats.filter((s) => !badSet.has(s.seatKey));
    if (badSet.has(state.activeSeatKey)) {
      const next = state.parentSeats[0] || null;
      state.activeSeatKey = next ? next.seatKey : '';
    }
    saveParentSeatsToStorage();
  }
  state.parentRepliesBySeat = normalizeRepliesBySeat(res.repliesBySeat);
}

function buildClassCheckGrid(containerId, checkboxClass, defaultChecked = true) {
  const grid = byId(containerId);
  clear(grid);
  for (const cid of CLASS_IDS) {
    grid.appendChild(
      el(
        'label',
        { className: 'check-pill' },
        el('input', { type: 'checkbox', className: checkboxClass, value: cid, checked: defaultChecked }),
        el('span', { text: cid }),
      ),
    );
  }
}

function buildGradeQuickButtons(containerId, checkboxClass) {
  const wrap = byId(containerId);
  clear(wrap);
  for (let grade = 1; grade <= 6; grade += 1) {
    wrap.appendChild(
      el('button', {
        type: 'button',
        className: 'btn btn-outline btn-xs',
        text: GRADE_LABELS[grade],
        onClick: () => {
          const boxes = [...document.querySelectorAll(`.${checkboxClass}`)].filter(
            (cb) => classIdToGrade(cb.value) === grade,
          );
          const allChecked = boxes.every((cb) => cb.checked);
          for (const cb of boxes) {
            cb.checked = !allChecked;
          }
        },
      }),
    );
  }
}

function getCheckedClasses(checkboxClass) {
  return [...document.querySelectorAll(`.${checkboxClass}`)]
    .filter((cb) => cb.checked)
    .map((cb) => cb.value);
}

function setCheckedClasses(checkboxClass, classIds) {
  const allFlag = Array.isArray(classIds) && classIds.includes('ALL');
  const set = new Set(allFlag ? CLASS_IDS : (classIds || []));
  for (const cb of document.querySelectorAll(`.${checkboxClass}`)) {
    cb.checked = set.has(cb.value);
  }
}

function createNoticeFormController(prefix) {
  const ctrl = {
    editingNotice: null,
    editingReplyCount: 0,
    options: ['', ''],

    isLocked() {
      return Boolean(this.editingNotice && this.editingReplyCount > 0);
    },

    getHasReply() {
      return byId(`${prefix}-has-reply-yes`).checked;
    },

    setHasReply(flag) {
      byId(`${prefix}-has-reply-yes`).checked = Boolean(flag);
      byId(`${prefix}-has-reply-no`).checked = !flag;
      byId(`${prefix}-reply-config`).hidden = !flag;
      if (flag && !byId(`${prefix}-notice-deadline`).value) {
        byId(`${prefix}-notice-deadline`).value = msToHkDatetimeLocal(nowServerMs() + 48 * 3600 * 1000);
      }
      this.renderOptions();
    },

    renderOptions() {
      const list = byId(`${prefix}-options-list`);
      clear(list);
      const locked = this.isLocked();
      while (this.options.length < 2) {
        this.options.push('');
      }
      this.options.forEach((val, idx) => {
        const input = el('input', {
          type: 'text',
          className: 'field-control',
          maxLength: '40',
          value: val,
          placeholder: `選項 ${idx + 1}（最多 40 字）`,
          disabled: locked,
          readOnly: locked,
          onInput: (ev) => {
            this.options[idx] = ev.target.value;
          },
        });
        const removeBtn =
          !locked && this.options.length > 2
            ? el('button', {
                type: 'button',
                className: 'btn btn-ghost btn-xs',
                text: '移除',
                onClick: () => {
                  this.options.splice(idx, 1);
                  this.renderOptions();
                },
              })
            : null;
        list.appendChild(el('div', { className: 'option-editor-row' }, input, removeBtn));
      });
      byId(`btn-${prefix}-add-option`).hidden = locked || this.options.length >= 4;
    },

    applyLockState() {
      const locked = this.isLocked();
      const lockNote = byId(`${prefix}-reply-lock-note`);
      if (locked) {
        lockNote.textContent = `此項目已有 ${this.editingReplyCount} 份家長回條，回條選項已鎖定以防錯配；您仍可修改標題、內文、官網連結或延長截止時間。`;
        lockNote.hidden = false;
      } else {
        lockNote.hidden = true;
      }
      byId(`${prefix}-has-reply-no`).disabled = locked;
      byId(`${prefix}-has-reply-yes`).disabled = locked;
      const modeSelect = byId(`${prefix}-reply-mode`);
      if (modeSelect) {
        const isTeamTeacher =
          prefix === 'teacher' &&
          state.session &&
          TEAM_SCOPES.some((t) => t.scopeId === state.session.scope);
        modeSelect.disabled = locked || isTeamTeacher;
      }
      const presets = byId(`${prefix}-presets-row`);
      if (presets) {
        presets.hidden = locked;
      }
      this.renderOptions();
    },

    reset() {
      this.editingNotice = null;
      this.editingReplyCount = 0;
      this.options = ['參加活動', '不參加活動'];
      byId(`${prefix}-edit-banner`).hidden = true;
      byId(`${prefix}-notice-title`).value = '';
      byId(`${prefix}-notice-body`).value = '';
      byId(`${prefix}-notice-pdf`).value = '';
      setFormError(`${prefix}-body-error`, '');
      setFormError(`${prefix}-pdf-error`, '');
      setFormError(`${prefix}-notice-error`, '');

      if (prefix === 'teacher') {
        byId('teacher-cat-homework').checked = true;
        byId('teacher-cat-notice').checked = false;
        const isTeam = state.session && TEAM_SCOPES.some((t) => t.scopeId === state.session.scope);
        byId('teacher-reply-mode').value = isTeam ? 'opt_in' : 'mandatory';
        setCheckedClasses('teacher-team-class-cb', CLASS_IDS);
      } else {
        byId('admin-cat-notice').checked = true;
        byId('admin-cat-homework').checked = false;
        byId('admin-reply-mode').value = 'mandatory';
        byId('admin-team-scope').value = '';
        setCheckedClasses('admin-notice-class-cb', CLASS_IDS);
      }
      byId(`${prefix}-notice-deadline`).value = msToHkDatetimeLocal(nowServerMs() + 48 * 3600 * 1000);
      this.setHasReply(false);
      byId(`btn-${prefix}-submit-notice`).textContent = prefix === 'teacher' ? '立即發佈' : '立即發佈通告';
      this.applyLockState();
    },

    loadForEdit(notice, replyCount) {
      this.editingNotice = notice;
      this.editingReplyCount = replyCount;
      this.options = Array.isArray(notice.options) && notice.options.length >= 2 ? [...notice.options] : ['參加活動', '不參加活動'];

      byId(`${prefix}-edit-banner-text`).textContent = `現正修改：「${notice.title}」（保留已收集的 ${replyCount} 份家長回條）`;
      byId(`${prefix}-edit-banner`).hidden = false;

      const isHw = notice.category === 'homework';
      byId(`${prefix}-cat-homework`).checked = isHw;
      byId(`${prefix}-cat-notice`).checked = !isHw;
      byId(`${prefix}-notice-title`).value = notice.title || '';
      byId(`${prefix}-notice-body`).value = notice.bodyText || '';
      byId(`${prefix}-notice-pdf`).value = notice.pdfUrl || '';
      setFormError(`${prefix}-body-error`, '');
      setFormError(`${prefix}-pdf-error`, '');
      setFormError(`${prefix}-notice-error`, '');

      if (prefix === 'teacher') {
        if (state.session && TEAM_SCOPES.some((t) => t.scopeId === state.session.scope)) {
          setCheckedClasses('teacher-team-class-cb', notice.targetClasses);
        }
      } else {
        setCheckedClasses('admin-notice-class-cb', notice.targetClasses);
        byId('admin-team-scope').value = notice.teamScope || '';
      }

      if (notice.hasReply) {
        byId(`${prefix}-reply-mode`).value = notice.replyMode === 'opt_in' ? 'opt_in' : 'mandatory';
        byId(`${prefix}-notice-deadline`).value =
          Number(notice.deadlineMs) > 0
            ? msToHkDatetimeLocal(notice.deadlineMs)
            : msToHkDatetimeLocal(nowServerMs() + 48 * 3600 * 1000);
      }
      this.setHasReply(Boolean(notice.hasReply));
      byId(`btn-${prefix}-submit-notice`).textContent = '儲存修改（保留回條）';
      this.applyLockState();
      byId(`${prefix}-notice-form`).scrollIntoView({ behavior: 'smooth', block: 'start' });
    },

    bindEvents() {
      byId(`${prefix}-has-reply-no`).addEventListener('change', () => {
        if (!this.isLocked()) {
          this.setHasReply(false);
        }
      });
      byId(`${prefix}-has-reply-yes`).addEventListener('change', () => {
        if (!this.isLocked()) {
          this.setHasReply(true);
        }
      });
      byId(`btn-${prefix}-add-option`).addEventListener('click', () => {
        if (!this.isLocked() && this.options.length < 4) {
          this.options.push('');
          this.renderOptions();
        }
      });
      byId(`${prefix}-notice-body`).addEventListener('input', (ev) => {
        setFormError(
          `${prefix}-body-error`,
          hasExternalLink(ev.target.value) ? '為防詐騙，純文字內容不可貼上外部網址或連結。' : '',
        );
      });
      byId(`${prefix}-notice-pdf`).addEventListener('input', (ev) => {
        const val = ev.target.value.trim();
        setFormError(
          `${prefix}-pdf-error`,
          val && !isAllowedSchoolPdfUrl(val) ? '官網連結只限 https://www.luaaps.edu.hk/ 開頭。' : '',
        );
      });
      for (const btn of document.querySelectorAll(`[data-${prefix}-preset]`)) {
        btn.addEventListener('click', () => {
          if (this.isLocked()) {
            return;
          }
          const presetKey = btn.dataset[`${prefix}Preset`];
          if (REPLY_PRESETS[presetKey]) {
            this.options = [...REPLY_PRESETS[presetKey]];
            this.renderOptions();
          }
        });
      }
      if (prefix === 'teacher') {
        byId('teacher-cat-homework').addEventListener('change', () => {
          if (!this.editingNotice && byId('teacher-cat-homework').checked) {
            this.setHasReply(false);
          }
        });
      }
      byId(`btn-${prefix}-cancel-edit`).addEventListener('click', () => this.reset());
      byId(`btn-${prefix}-reset-form`).addEventListener('click', () => this.reset());

      byId(`${prefix}-notice-form`).addEventListener('submit', async (ev) => {
        ev.preventDefault();
        if (!state.session) {
          return;
        }
        setFormError(`${prefix}-notice-error`, '');

        const locked = this.isLocked();
        const isTeamTeacher =
          prefix === 'teacher' && TEAM_SCOPES.some((t) => t.scopeId === state.session.scope);
        const targetClasses =
          prefix === 'teacher'
            ? isTeamTeacher
              ? getCheckedClasses('teacher-team-class-cb')
              : [state.session.scope]
            : getCheckedClasses('admin-notice-class-cb');

        const teamScope =
          prefix === 'teacher'
            ? isTeamTeacher
              ? state.session.scope
              : ''
            : byId('admin-team-scope').value;

        const hasReply = locked ? Boolean(this.editingNotice.hasReply) : this.getHasReply();
        const replyMode = locked
          ? this.editingNotice.replyMode
          : hasReply
            ? isTeamTeacher
              ? 'opt_in'
              : byId(`${prefix}-reply-mode`).value
            : 'none';
        const options = locked
          ? [...(this.editingNotice.options || [])]
          : hasReply
            ? this.options.map((o) => o.trim()).filter(Boolean)
            : [];
        const deadlineMs = hasReply ? hkDatetimeLocalToMs(byId(`${prefix}-notice-deadline`).value) : 0;

        const payload = {
          category: byId(`${prefix}-cat-homework`).checked ? 'homework' : 'notice',
          title: byId(`${prefix}-notice-title`).value.trim(),
          bodyText: byId(`${prefix}-notice-body`).value.trim(),
          pdfUrl: byId(`${prefix}-notice-pdf`).value.trim(),
          targetClasses,
          teamScope,
          hasReply,
          replyMode,
          options,
          deadlineMs,
          archived: this.editingNotice ? Boolean(this.editingNotice.archived) : false,
        };

        const check = validateNoticePayload(payload, {
          actorRole: state.session.role,
          actorScope: state.session.scope,
          actorLabel: state.session.label,
          existingNotice: this.editingNotice,
          existingReplyCount: this.editingReplyCount,
          nowMs: nowServerMs(),
        });
        if (!check.ok) {
          setFormError(`${prefix}-notice-error`, check.error);
          return;
        }

        const submitBtn = byId(`btn-${prefix}-submit-notice`);
        submitBtn.disabled = true;
        try {
          if (this.editingNotice) {
            await api.updateNotice(this.editingNotice.id, payload);
            showToast('已儲存修改，原有家長回條完整保留。');
          } else {
            await api.createNotice(payload);
            showToast('已發佈至家長主頁。');
          }
          this.reset();
          await Promise.all([refreshStaffDashboard(), refreshPublicData()]);
          renderActiveStaffView();
        } catch (err) {
          setFormError(`${prefix}-notice-error`, err?.message || '儲存失敗，請重試。');
        } finally {
          submitBtn.disabled = false;
        }
      });
    },
  };
  return ctrl;
}

const teacherFormCtrl = createNoticeFormController('teacher');
const adminFormCtrl = createNoticeFormController('admin');

function countRepliesForNotice(noticeId) {
  const replies = Array.isArray(state.dashboard?.replies) ? state.dashboard.replies : [];
  let count = 0;
  for (const r of replies) {
    if (r && r.noticeId === noticeId) {
      count += 1;
    }
  }
  return count;
}

function renderTallyBlock({ notice, classConfig, classesMap, replies, allowClassCsv }) {
  const tally = computeClassTally(notice, classConfig, replies);
  const stack = el('div', { className: 'tally-stack' });

  stack.appendChild(
    el('div', {
      className: 'info-banner info-banner-paper',
      text: '紙本為準原則：如家長親簽紙本回條與網上紀錄有出入，一律以親簽紙本為準。',
    }),
  );

  stack.appendChild(
    el(
      'div',
      { className: 'kpi-grid' },
      el('div', { className: 'kpi-card' }, el('div', { className: 'kpi-label', text: '有效人數（已扣空號）' }), el('div', { className: 'kpi-value', text: String(tally.activeSeatCount) })),
      el('div', { className: 'kpi-card' }, el('div', { className: 'kpi-label', text: '已覆人數' }), el('div', { className: 'kpi-value is-forest', text: String(tally.repliedCount) })),
      el(
        'div',
        { className: 'kpi-card' },
        el('div', { className: 'kpi-label', text: tally.replyMode === 'opt_in' ? '模式' : '未見網上紀錄' }),
        el('div', {
          className: tally.replyMode === 'opt_in' ? 'kpi-value' : 'kpi-value is-crimson',
          text: tally.replyMode === 'opt_in' ? '自由報名' : String(tally.unsignedSeats.length),
        }),
      ),
      el('div', { className: 'kpi-card' }, el('div', { className: 'kpi-label', text: '多次改動需核對' }), el('div', { className: 'kpi-value is-amber', text: String(tally.multiEditCount) })),
    ),
  );

  const optionList = el('div', { className: 'option-summary-list' });
  for (const opt of tally.optionCounts) {
    optionList.appendChild(
      el(
        'div',
        { className: 'option-summary-item' },
        el('span', { text: opt.label }),
        el('span', { className: 'option-count-pill', text: `${opt.count} 人` }),
      ),
    );
  }
  stack.appendChild(optionList);

  if (tally.replyMode === 'mandatory') {
    const unsignedPanel = el('div', { className: 'card card-compact' });
    unsignedPanel.appendChild(
      el('strong', {
        text:
          tally.unsignedSeats.length > 0
            ? `${classConfig.classId} 班未見網上紀錄學號（${tally.unsignedSeats.length} 人）`
            : `${classConfig.classId} 班全部有效學號均已有網上紀錄`,
      }),
    );
    if (tally.unsignedSeats.length > 0) {
      const chips = el('div', { className: 'unsigned-chips' });
      for (const seatNo of tally.unsignedSeats) {
        chips.appendChild(el('span', { className: 'unsigned-chip', text: `${seatNo} 號` }));
      }
      unsignedPanel.appendChild(chips);
    }
    const actionRow = el('div', { className: 'form-actions mt-sm' });
    actionRow.appendChild(
      el('button', {
        type: 'button',
        className: 'btn btn-outline btn-xs',
        text: '一鍵複製未交學號催交句（零姓名）',
        onClick: () => {
          const msg = buildUnsignedChaseText(notice.title, classConfig.classId, tally.unsignedSeats);
          copyText(msg, '已複製零姓名催交句，可直接貼到班群。');
        },
      }),
    );
    if (allowClassCsv) {
      actionRow.appendChild(
        el('button', {
          type: 'button',
          className: 'btn btn-forest btn-xs',
          text: `下載 ${classConfig.classId} 班乾淨對號試算表 (.csv)`,
          onClick: () => {
            const csv = buildTallyCsv(notice, classesMap, replies, classConfig.classId);
            downloadTextFile(`luaaps-${classConfig.classId}-${notice.id}.csv`, csv, 'text/csv;charset=utf-8');
          },
        }),
      );
    }
    unsignedPanel.appendChild(actionRow);
    stack.appendChild(unsignedPanel);
  } else if (allowClassCsv) {
    stack.appendChild(
      el(
        'div',
        { className: 'form-actions' },
        el('button', {
          type: 'button',
          className: 'btn btn-forest btn-xs',
          text: `下載 ${classConfig.classId} 班乾淨對號試算表 (.csv)`,
          onClick: () => {
            const csv = buildTallyCsv(notice, classesMap, replies, classConfig.classId);
            downloadTextFile(`luaaps-${classConfig.classId}-${notice.id}.csv`, csv, 'text/csv;charset=utf-8');
          },
        }),
      ),
    );
  }

  const tbody = el('tbody');
  if (tally.rows.length === 0) {
    tbody.appendChild(el('tr', {}, el('td', { colSpan: '4', className: 'status-missing', text: '暫未收到網上回條紀錄。' })));
  } else {
    for (const row of tally.rows) {
      tbody.appendChild(
        el(
          'tr',
          { className: row.multiEditWarning ? 'is-multi-edit' : '' },
          el('td', { className: 'seat-key-cell', text: row.seatKey }),
          el('td', { className: row.replied ? '' : 'status-missing', text: row.replied ? row.optionLabel : '未見網上紀錄' }),
          el('td', { text: row.updatedAtLabel || '-' }),
          el(
            'td',
            {},
            row.multiEditWarning
              ? el('span', { className: 'badge badge-warning', text: `曾改動 ${row.editCount} 次，請核對` })
              : row.replied
                ? el('span', { className: 'badge badge-neutral', text: '已提交 1 次' })
                : el('span', { className: 'status-missing', text: '' }),
          ),
        ),
      );
    }
  }

  stack.appendChild(
    el(
      'div',
      { className: 'table-scroll' },
      el(
        'table',
        { className: 'tally-table' },
        el('thead', {}, el('tr', {}, el('th', { text: '學號' }), el('th', { text: '回覆結果' }), el('th', { text: '最後紀錄時間' }), el('th', { text: '核對狀態' }))),
        tbody,
      ),
    ),
  );

  return stack;
}

function renderTeacherWorkspace() {
  if (!state.session || !state.dashboard) {
    return;
  }
  const { scope, label } = state.session;
  const isClassTeacher = CLASS_IDS.includes(scope);
  const teamInfo = TEAM_SCOPES.find((t) => t.scopeId === scope) || null;
  const classesMap = toClassesMap(state.dashboard.classes);
  const notices = Array.isArray(state.dashboard.notices) ? state.dashboard.notices : [];
  const replies = Array.isArray(state.dashboard.replies) ? state.dashboard.replies : [];

  byId('teacher-scope-badge').textContent = isClassTeacher ? `只限 ${scope} 班權限` : `只限 ${teamInfo ? teamInfo.label : scope} 權限`;
  byId('teacher-workspace-title').textContent = `${label}工作台`;
  byId('teacher-sync-time').textContent = state.staffLastSyncMs ? formatHkClockTime(state.staffLastSyncMs) : '--:--:--';

  byId('teacher-target-readonly').textContent = isClassTeacher
    ? `適用對象：只限 ${scope} 班（系統已鎖定本班權限）`
    : `適用組別：${teamInfo ? teamInfo.label : scope}（自由報名模式）`;
  byId('teacher-team-targets-wrap').hidden = isClassTeacher;
  byId('teacher-reply-mode').disabled = !isClassTeacher || teacherFormCtrl.isLocked();
  if (!isClassTeacher) {
    byId('teacher-reply-mode').value = 'opt_in';
  }

  byId('teacher-visible-heading').textContent = isClassTeacher
    ? `${scope} 班家長現時見到的全部事項`
    : `${teamInfo ? teamInfo.label : scope} 相關事項`;

  const noticesList = byId('teacher-notices-list');
  clear(noticesList);
  const sortedNotices = [...notices].sort((a, b) => Number(b.createdAtMs || 0) - Number(a.createdAtMs || 0));
  if (sortedNotices.length === 0) {
    noticesList.appendChild(el('div', { className: 'empty-state', text: '暫時未有任何相關通告或功課提醒。' }));
  } else {
    for (const notice of sortedNotices) {
      const isOwn = String(notice.authorScope || '').toUpperCase() === String(scope).toUpperCase();
      const replyCount = countRepliesForNotice(notice.id);
      const isHw = notice.category === 'homework';
      const item = el(
        'div',
        { className: notice.archived ? 'admin-list-item is-archived' : 'admin-list-item' },
        el(
          'div',
          { className: 'admin-item-copy' },
          el(
            'div',
            { className: 'badge-row' },
            el('span', { className: isHw ? 'badge badge-homework' : 'badge badge-notice', text: isHw ? '功課・提醒' : '通告' }),
            el('span', { className: 'badge badge-grade', text: formatTargetsLabel(notice.targetClasses, notice.teamScope) }),
            isOwn
              ? el('span', { className: 'badge badge-readonly', text: '由本工作台發佈' })
              : el('span', { className: 'badge badge-neutral', text: `${notice.authorLabel || '校務處'}（唯讀）` }),
            notice.hasReply ? el('span', { className: 'badge badge-reply', text: `已收回條：${replyCount} 份` }) : null,
            notice.archived ? el('span', { className: 'badge badge-locked', text: '已封存' }) : null,
          ),
          el('strong', { text: notice.title }),
          el('p', { className: 'notice-meta-line', text: `發佈於 ${formatHkTimestamp(notice.createdAtMs)}` }),
        ),
      );

      if (isOwn) {
        const actions = el('div', { className: 'toolbar-actions' });
        actions.appendChild(
          el('button', {
            type: 'button',
            className: 'btn btn-outline btn-xs',
            text: '修改（保留已收回條）',
            onClick: () => teacherFormCtrl.loadForEdit(notice, replyCount),
          }),
        );
        actions.appendChild(
          el('button', {
            type: 'button',
            className: 'btn btn-ghost btn-xs',
            text: notice.archived ? '取消封存' : '封存收起',
            onClick: async () => {
              try {
                await api.updateNotice(notice.id, { archived: !notice.archived });
                showToast(notice.archived ? '已重新上架至家長主頁。' : '已封存收起（已收回條仍保留）。');
                await Promise.all([refreshStaffDashboard(), refreshPublicData()]);
                renderTeacherWorkspace();
              } catch (err) {
                showToast(err?.message || '操作失敗。', true);
              }
            },
          }),
        );
        if (replyCount === 0) {
          actions.appendChild(
            el('button', {
              type: 'button',
              className: 'btn btn-ghost btn-xs',
              text: '刪除',
              onClick: () => {
                openConfirmModal('確定刪除此項目？', `「${notice.title}」目前未有家長回條，刪除後將無法復原。`, '確認刪除', async () => {
                  try {
                    await api.deleteNotice(notice.id);
                    showToast('已刪除該項目。');
                    await Promise.all([refreshStaffDashboard(), refreshPublicData()]);
                    renderTeacherWorkspace();
                  } catch (err) {
                    showToast(err?.message || '刪除失敗。', true);
                  }
                });
              },
            }),
          );
        }
        item.appendChild(actions);
      }
      noticesList.appendChild(item);
    }
  }

  const replyNotices = sortedNotices.filter((n) => n.hasReply);
  const tallySelect = byId('teacher-tally-notice-select');
  clear(tallySelect);
  const tallyBox = byId('teacher-tally-container');
  clear(tallyBox);

  if (replyNotices.length === 0) {
    tallySelect.appendChild(el('option', { value: '', text: '暫無需要回條的項目' }));
    tallyBox.appendChild(el('div', { className: 'empty-state', text: '目前沒有需要點算回條的項目。' }));
  } else {
    if (!replyNotices.some((n) => n.id === state.teacherTallyNoticeId)) {
      state.teacherTallyNoticeId = replyNotices[0].id;
    }
    for (const n of replyNotices) {
      const labelText = `${n.archived ? '[已封存] ' : ''}${n.title}`;
      tallySelect.appendChild(el('option', { value: n.id, text: labelText, selected: n.id === state.teacherTallyNoticeId }));
    }
    const selectedNotice = replyNotices.find((n) => n.id === state.teacherTallyNoticeId) || replyNotices[0];
    if (isClassTeacher && classesMap[scope]) {
      tallyBox.appendChild(
        renderTallyBlock({
          notice: selectedNotice,
          classConfig: classesMap[scope],
          classesMap,
          replies,
          allowClassCsv: true,
        }),
      );
    } else {
      const matrix = computeSchoolMatrix(selectedNotice, classesMap, replies);
      const teamStack = el('div', { className: 'tally-stack' });
      teamStack.appendChild(
        el(
          'div',
          { className: 'matrix-summary-strip' },
          el('span', { text: `自由報名已覆總數：${matrix.totalReplied} 人` }),
          matrix.totalMultiEdit > 0 ? el('span', { className: 'badge badge-warning', text: `多次改動需核對：${matrix.totalMultiEdit} 人` }) : null,
          el('button', {
            type: 'button',
            className: 'btn btn-forest btn-xs',
            text: '下載校隊點算試算表 (.csv)',
            onClick: () => {
              const csv = buildTallyCsv(selectedNotice, classesMap, replies, 'ALL');
              downloadTextFile(`luaaps-${scope}-${selectedNotice.id}.csv`, csv, 'text/csv;charset=utf-8');
            },
          }),
        ),
      );
      const tbody = el('tbody');
      let anyRows = false;
      for (const cid of CLASS_IDS) {
        if (!classesMap[cid] || !selectedNotice.targetClasses.includes(cid)) {
          continue;
        }
        const t = computeClassTally(selectedNotice, classesMap[cid], replies);
        for (const row of t.rows) {
          anyRows = true;
          tbody.appendChild(
            el(
              'tr',
              { className: row.multiEditWarning ? 'is-multi-edit' : '' },
              el('td', { className: 'seat-key-cell', text: row.seatKey }),
              el('td', { text: row.optionLabel }),
              el('td', { text: row.updatedAtLabel }),
              el('td', {}, row.multiEditWarning ? el('span', { className: 'badge badge-warning', text: `曾改動 ${row.editCount} 次，請核對` }) : el('span', { className: 'badge badge-neutral', text: '已提交 1 次' })),
            ),
          );
        }
      }
      if (!anyRows) {
        tbody.appendChild(el('tr', {}, el('td', { colSpan: '4', className: 'status-missing', text: '暫未收到團員網上回條。' })));
      }
      teamStack.appendChild(
        el(
          'div',
          { className: 'table-scroll' },
          el(
            'table',
            { className: 'tally-table' },
            el('thead', {}, el('tr', {}, el('th', { text: '學號' }), el('th', { text: '回覆結果' }), el('th', { text: '最後紀錄時間' }), el('th', { text: '核對狀態' }))),
            tbody,
          ),
        ),
      );
      tallyBox.appendChild(teamStack);
    }
  }

  const seatCard = byId('teacher-seat-card');
  if (isClassTeacher && classesMap[scope]) {
    seatCard.hidden = false;
    const seatSelect = byId('teacher-reset-seat-select');
    clear(seatSelect);
    for (const seatNo of getActiveSeats(classesMap[scope])) {
      seatSelect.appendChild(el('option', { value: String(seatNo), text: formatSeatKey(scope, seatNo) }));
    }
  } else {
    seatCard.hidden = true;
  }
}

function setAdminTab(tab) {
  state.adminTab = tab;
  const isDaily = tab === 'daily';
  byId('admin-tab-daily').classList.toggle('is-active', isDaily);
  byId('admin-tab-daily').setAttribute('aria-selected', isDaily ? 'true' : 'false');
  byId('admin-tab-settings').classList.toggle('is-active', !isDaily);
  byId('admin-tab-settings').setAttribute('aria-selected', !isDaily ? 'true' : 'false');
  byId('admin-panel-daily').hidden = !isDaily;
  byId('admin-panel-settings').hidden = isDaily;
}

function renderAdminMatrix() {
  const notices = (Array.isArray(state.dashboard?.notices) ? state.dashboard.notices : []).filter((n) => n.hasReply);
  const classesMap = toClassesMap(state.dashboard?.classes);
  const replies = Array.isArray(state.dashboard?.replies) ? state.dashboard.replies : [];

  const select = byId('admin-matrix-notice-select');
  const summary = byId('admin-matrix-summary');
  const grid = byId('admin-matrix-grid');
  const detail = byId('admin-matrix-detail');
  clear(select);
  clear(summary);
  clear(grid);
  clear(detail);
  detail.hidden = true;

  if (notices.length === 0) {
    select.appendChild(el('option', { value: '', text: '暫無需要回條的通告' }));
    summary.textContent = '目前沒有需要點算回條的通告。';
    byId('btn-admin-matrix-csv').disabled = true;
    return;
  }

  byId('btn-admin-matrix-csv').disabled = false;
  const sorted = [...notices].sort((a, b) => Number(a.archived) - Number(b.archived) || Number(b.createdAtMs || 0) - Number(a.createdAtMs || 0));
  if (!sorted.some((n) => n.id === state.adminMatrixNoticeId)) {
    state.adminMatrixNoticeId = sorted[0].id;
    state.adminMatrixSelectedClass = '';
  }
  for (const n of sorted) {
    select.appendChild(
      el('option', {
        value: n.id,
        text: `${n.archived ? '[已封存] ' : ''}${n.title}（${formatTargetsLabel(n.targetClasses, n.teamScope)}）`,
        selected: n.id === state.adminMatrixNoticeId,
      }),
    );
  }

  const notice = sorted.find((n) => n.id === state.adminMatrixNoticeId) || sorted[0];
  const matrix = computeSchoolMatrix(notice, classesMap, replies);
  const pct = matrix.totalActive > 0 ? Math.round((matrix.totalReplied / matrix.totalActive) * 100) : 0;

  summary.appendChild(
    el('span', {
      text:
        matrix.replyMode === 'opt_in'
          ? `自由報名已覆總計：${matrix.totalReplied} 人`
          : `全校總進度：${matrix.totalReplied} / ${matrix.totalActive}（${pct}%）`,
    }),
  );
  if (matrix.replyMode !== 'opt_in') {
    summary.appendChild(el('span', { className: 'badge badge-reply', text: `未見網上紀錄：${matrix.totalUnsigned} 人` }));
  }
  if (matrix.totalMultiEdit > 0) {
    summary.appendChild(el('span', { className: 'badge badge-warning', text: `曾多次改動：${matrix.totalMultiEdit} 人` }));
  }

  for (const row of matrix.rows) {
    const isSelected = row.applicable && state.adminMatrixSelectedClass === row.classId;
    let tileClass = 'matrix-tile';
    if (!row.applicable) {
      tileClass += ' is-na';
    } else if (matrix.replyMode === 'mandatory' && row.complete) {
      tileClass += ' is-complete';
    } else if (matrix.replyMode === 'mandatory' && row.unsignedCount > 0) {
      tileClass += ' is-pending';
    }
    if (isSelected) {
      tileClass += ' is-selected';
    }

    grid.appendChild(
      el(
        'button',
        {
          type: 'button',
          className: tileClass,
          disabled: !row.applicable,
          onClick: () => {
            state.adminMatrixSelectedClass = state.adminMatrixSelectedClass === row.classId ? '' : row.classId;
            renderAdminMatrix();
          },
        },
        el('span', { className: 'matrix-tile-class', text: row.classId }),
        el('span', {
          className: 'matrix-tile-count',
          text: !row.applicable
            ? '不適用'
            : matrix.replyMode === 'opt_in'
              ? `${row.repliedCount} 人`
              : `${row.repliedCount}/${row.activeSeatCount}`,
        }),
        row.multiEditCount > 0 ? el('span', { className: 'matrix-tile-warn', text: `改動核對 ${row.multiEditCount}` }) : null,
      ),
    );
  }

  if (state.adminMatrixSelectedClass && matrix.byClass[state.adminMatrixSelectedClass]?.applicable && classesMap[state.adminMatrixSelectedClass]) {
    detail.hidden = false;
    detail.appendChild(
      el(
        'div',
        { className: 'card-header card-header-tight' },
        el('h4', { className: 'subsection-title', text: `${state.adminMatrixSelectedClass} 班點算詳情` }),
        el('button', {
          type: 'button',
          className: 'btn btn-ghost btn-xs',
          text: '收起詳情',
          onClick: () => {
            state.adminMatrixSelectedClass = '';
            renderAdminMatrix();
          },
        }),
      ),
    );
    detail.appendChild(
      renderTallyBlock({
        notice,
        classConfig: classesMap[state.adminMatrixSelectedClass],
        classesMap,
        replies,
        allowClassCsv: true,
      }),
    );
  }
}

function renderAdminNoticesList() {
  const list = byId('admin-notices-list');
  clear(list);
  const notices = [...(Array.isArray(state.dashboard?.notices) ? state.dashboard.notices : [])].sort(
    (a, b) => Number(a.archived) - Number(b.archived) || Number(b.createdAtMs || 0) - Number(a.createdAtMs || 0),
  );

  if (notices.length === 0) {
    list.appendChild(el('div', { className: 'empty-state', text: '目前沒有已發佈的通告或功課。' }));
    return;
  }

  for (const notice of notices) {
    const replyCount = countRepliesForNotice(notice.id);
    const isHw = notice.category === 'homework';
    const actions = el('div', { className: 'toolbar-actions' });
    actions.appendChild(
      el('button', {
        type: 'button',
        className: 'btn btn-outline btn-xs',
        text: '修改（保留回條）',
        onClick: () => adminFormCtrl.loadForEdit(notice, replyCount),
      }),
    );
    actions.appendChild(
      el('button', {
        type: 'button',
        className: 'btn btn-ghost btn-xs',
        text: notice.archived ? '取消封存' : '封存收起',
        onClick: async () => {
          try {
            await api.updateNotice(notice.id, { archived: !notice.archived });
            showToast(notice.archived ? '已重新上架通告。' : '已封存收起通告（保留所有回條）。');
            await Promise.all([refreshStaffDashboard(), refreshPublicData()]);
            renderAdminWorkspace();
          } catch (err) {
            showToast(err?.message || '更新失敗。', true);
          }
        },
      }),
    );
    actions.appendChild(
      el('button', {
        type: 'button',
        className: 'btn btn-ghost btn-xs',
        text: replyCount > 0 ? `刪除（連同 ${replyCount} 份回條）` : '刪除',
        onClick: () => {
          const warnMsg =
            replyCount > 0
              ? `將永久刪除「${notice.title}」並一併清除已收集的 ${replyCount} 份家長回條紀錄，無法復原。如只想收起顯示，請改按「封存收起」。`
              : `確定永久刪除「${notice.title}」？`;
          openConfirmModal('確認刪除通告？', warnMsg, replyCount > 0 ? `確認刪除及清除 ${replyCount} 份回條` : '確認刪除', async () => {
            try {
              await api.deleteNotice(notice.id);
              showToast('已刪除通告。');
              await Promise.all([refreshStaffDashboard(), refreshPublicData()]);
              renderAdminWorkspace();
            } catch (err) {
              showToast(err?.message || '刪除失敗。', true);
            }
          });
        },
      }),
    );

    list.appendChild(
      el(
        'div',
        { className: notice.archived ? 'admin-list-item is-archived' : 'admin-list-item' },
        el(
          'div',
          { className: 'admin-item-copy' },
          el(
            'div',
            { className: 'badge-row' },
            el('span', { className: isHw ? 'badge badge-homework' : 'badge badge-notice', text: isHw ? '功課・提醒' : '校務通告' }),
            el('span', { className: 'badge badge-grade', text: formatTargetsLabel(notice.targetClasses, notice.teamScope) }),
            el('span', { className: 'badge badge-neutral', text: notice.authorLabel || '校務處' }),
            notice.hasReply ? el('span', { className: 'badge badge-reply', text: `已收回條：${replyCount} 份` }) : null,
            notice.archived ? el('span', { className: 'badge badge-locked', text: '已封存' }) : null,
          ),
          el('strong', { text: notice.title }),
          el('p', { className: 'notice-meta-line', text: `發佈於 ${formatHkTimestamp(notice.createdAtMs)}` }),
        ),
        actions,
      ),
    );
  }
}

function renderAdminScheduleSection() {
  const reg = state.dashboard?.settings?.regularSchedule || state.settings.regularSchedule || DEFAULT_REGULAR_SCHEDULE;
  byId('reg-mon-thu').value = reg.monToThu || DEFAULT_REGULAR_SCHEDULE.monToThu;
  byId('reg-mon-thu-dismissal').value = reg.monToThuDismissal || DEFAULT_REGULAR_SCHEDULE.monToThuDismissal;
  byId('reg-friday').value = reg.friday || DEFAULT_REGULAR_SCHEDULE.friday;
  byId('reg-friday-dismissal').value = reg.fridayDismissal || DEFAULT_REGULAR_SCHEDULE.fridayDismissal;
  byId('reg-uniform-note').value = reg.uniformNote || DEFAULT_REGULAR_SCHEDULE.uniformNote;
  byId('reg-default-note').value = reg.defaultNote || DEFAULT_REGULAR_SCHEDULE.defaultNote;

  const list = byId('admin-exceptions-list');
  clear(list);
  const exceptions = [...(Array.isArray(state.dashboard?.scheduleExceptions) ? state.dashboard.scheduleExceptions : [])].sort(
    (a, b) => String(a.dateStr).localeCompare(String(b.dateStr)),
  );

  if (exceptions.length === 0) {
    list.appendChild(el('div', { className: 'empty-state', text: '暫未設定任何特別放學日。' }));
    return;
  }

  for (const ex of exceptions) {
    list.appendChild(
      el(
        'div',
        { className: 'admin-list-item' },
        el(
          'div',
          { className: 'admin-item-copy' },
          el(
            'div',
            { className: 'badge-row' },
            el('span', { className: 'badge badge-exception', text: ex.dateStr }),
            el('span', { className: 'badge badge-grade', text: formatTargetsLabel(ex.targetClasses) }),
          ),
          el('strong', { text: `${ex.dismissalTime}・衣著：${ex.uniform}` }),
          ex.note ? el('p', { className: 'notice-meta-line', text: ex.note }) : null,
        ),
        el(
          'div',
          { className: 'toolbar-actions' },
          el('button', {
            type: 'button',
            className: 'btn btn-outline btn-xs',
            text: '修改',
            onClick: () => {
              state.adminEditingExceptionId = ex.id;
              byId('admin-exc-edit-banner').hidden = false;
              byId('exc-date').value = ex.dateStr;
              byId('exc-dismissal').value = ex.dismissalTime;
              byId('exc-uniform').value = ex.uniform;
              byId('exc-note').value = ex.note || '';
              setCheckedClasses('exc-class-cb', ex.targetClasses);
              byId('admin-exception-form').scrollIntoView({ behavior: 'smooth', block: 'center' });
            },
          }),
          el('button', {
            type: 'button',
            className: 'btn btn-ghost btn-xs',
            text: '刪除',
            onClick: () => {
              openConfirmModal('刪除特別放學日？', `確定刪除 ${ex.dateStr} 的特別安排紀錄？`, '確認刪除', async () => {
                try {
                  await api.deleteException(ex.id);
                  showToast('已刪除特別放學日紀錄。');
                  await Promise.all([refreshStaffDashboard(), refreshPublicData()]);
                  renderAdminWorkspace();
                } catch (err) {
                  showToast(err?.message || '刪除失敗。', true);
                }
              });
            },
          }),
        ),
      ),
    );
  }
}

function renderAdminClassesSettings() {
  const container = byId('admin-classes-list');
  clear(container);
  const classesMap = toClassesMap(state.dashboard?.classes);

  for (const cid of CLASS_IDS) {
    const cfg = classesMap[cid] || { classId: cid, grade: classIdToGrade(cid), maxSeat: 26, skipSeats: [] };
    const activeSeats = getActiveSeats(cfg);
    const maxInput = el('input', {
      type: 'number',
      min: '1',
      max: '60',
      className: 'field-control',
      value: String(cfg.maxSeat),
      'aria-label': `${cid} 班尾號`,
    });
    const skipInput = el('input', {
      type: 'text',
      className: 'field-control',
      value: (cfg.skipSeats || []).join(', '),
      placeholder: '例如：11, 19',
      'aria-label': `${cid} 班退學空號`,
    });
    const seatSelect = el('select', { className: 'field-control class-reset-select', 'aria-label': `選擇 ${cid} 班重設學號` });
    for (const seatNo of activeSeats) {
      seatSelect.appendChild(el('option', { value: String(seatNo), text: formatSeatKey(cid, seatNo) }));
    }

    const card = el(
      'div',
      { className: 'class-admin-card' },
      el(
        'div',
        { className: 'class-admin-head' },
        el('span', { className: 'class-admin-title', text: `${cid} 班` }),
        el('span', { className: 'badge badge-readonly', text: `有效人數：${activeSeats.length} 人` }),
      ),
      el(
        'div',
        { className: 'class-admin-fields' },
        el('div', { className: 'field' }, el('span', { className: 'field-label', text: '尾號' }), maxInput),
        el('div', { className: 'field' }, el('span', { className: 'field-label', text: '退學／空號（逗號分隔）' }), skipInput),
      ),
      el(
        'div',
        { className: 'form-actions' },
        el('button', {
          type: 'button',
          className: 'btn btn-outline btn-xs',
          text: '儲存人數設定',
          onClick: async () => {
            const maxSeat = Number(maxInput.value);
            if (!Number.isInteger(maxSeat) || maxSeat < 1 || maxSeat > 60) {
              showToast(`${cid} 班尾號須為 1 至 60 之間的整數。`, true);
              return;
            }
            const skipSeats = skipInput.value
              .split(/[,，\s]+/)
              .map((s) => Number(s.trim()))
              .filter((n) => Number.isInteger(n) && n >= 1 && n <= maxSeat);
            try {
              await api.updateClassConfig(cid, { maxSeat, skipSeats });
              showToast(`已更新 ${cid} 班有效學號設定。`);
              await Promise.all([refreshStaffDashboard(), refreshPublicData()]);
              renderAdminWorkspace();
            } catch (err) {
              showToast(err?.message || '儲存失敗。', true);
            }
          },
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-primary btn-xs',
          text: '產生並預覽 A4 手冊碼紙條',
          onClick: () => {
            openConfirmModal(
              `重新產生 ${cid} 班全部手冊碼？`,
              `此操作會為 ${cid} 班全部 ${activeSeats.length} 個有效學號產生全新 6 位手冊碼，舊碼即時作廢，並開啟 1 頁 A4 無名紙條列印預覽。`,
              '確認產生並列印',
              async () => {
                try {
                  const res = await api.generateClassSeatSlips({ classId: cid });
                  openSlipsPreviewModal(res.classId || cid, res.slips || []);
                  await refreshStaffDashboard();
                } catch (err) {
                  showToast(err?.message || '產生手冊碼失敗。', true);
                }
              },
            );
          },
        }),
      ),
      el(
        'div',
        { className: 'class-reset-row' },
        seatSelect,
        el('button', {
          type: 'button',
          className: 'btn btn-outline btn-xs',
          text: '單獨重設此學號碼',
          onClick: () => {
            const seatNo = Number(seatSelect.value);
            if (!Number.isInteger(seatNo)) {
              return;
            }
            const seatKey = formatSeatKey(cid, seatNo);
            openConfirmModal(
              `重設 ${seatKey} 獨立手冊碼？`,
              `重設後 ${seatKey} 舊手冊碼即時作廢，其餘家庭完全不受影響。`,
              '確認重設',
              async () => {
                try {
                  const res = await api.resetSingleSeatCode({ classId: cid, seatNo });
                  openOneTimeCodeModal({
                    title: `${res.seatKey || seatKey} 新手冊家庭碼`,
                    desc: '此碼僅顯示一次，請抄錄於學生手冊或轉交班主任，完成後關閉清除畫面。',
                    label: `${res.seatKey || seatKey} 專用 6 位手冊碼`,
                    code: res.newCode,
                  });
                  await refreshStaffDashboard();
                } catch (err) {
                  showToast(err?.message || '重設失敗。', true);
                }
              },
            );
          },
        }),
      ),
    );
    container.appendChild(card);
  }
}

function renderAdminStaffSlots() {
  const list = byId('admin-staff-slots-list');
  clear(list);
  const slots = Array.isArray(state.dashboard?.staffSlots) ? state.dashboard.staffSlots : [];
  if (slots.length === 0) {
    list.appendChild(el('div', { className: 'empty-state', text: '未讀取到教職員崗位資料。' }));
    return;
  }

  for (const slot of slots) {
    const roleLabel = slot.role === 'admin' ? '校務處管理權限' : CLASS_IDS.includes(slot.scope) ? `${slot.scope} 班主任權限` : '校隊老師權限';
    const isSelf = state.session && state.session.slotId === slot.slotId;
    list.appendChild(
      el(
        'div',
        { className: 'admin-list-item' },
        el(
          'div',
          { className: 'admin-item-copy' },
          el(
            'div',
            { className: 'badge-row' },
            el('span', { className: slot.role === 'admin' ? 'badge badge-notice' : 'badge badge-readonly', text: roleLabel }),
            isSelf ? el('span', { className: 'badge badge-warning', text: '現正登入的崗位' }) : null,
          ),
          el('strong', { text: slot.label }),
          el('p', { className: 'notice-meta-line', text: slot.updatedAtMs ? `上次重設：${formatHkTimestamp(slot.updatedAtMs)}` : '' }),
        ),
        el('button', {
          type: 'button',
          className: 'btn btn-outline btn-xs',
          text: '重設此崗位碼',
          onClick: () => {
            const extra = isSelf ? '（注意：您正使用此崗位登入，重設後須改用新碼重新登入！）' : '';
            openConfirmModal(
              `重設「${slot.label}」崗位碼？`,
              `重設後舊碼即時失效並強制登出舊裝置，新碼只會於畫面顯示一次。${extra}`,
              '確認重設崗位碼',
              async () => {
                try {
                  const res = await api.resetStaffCode({ slotId: slot.slotId });
                  openOneTimeCodeModal({
                    title: `${res.label || slot.label} 新崗位碼`,
                    desc: '此碼僅顯示一次且無法反查，請立即妥善抄錄或交予相關教職員，完成後按「已完成，清除畫面」。',
                    label: `${res.label || slot.label} 專用登入碼`,
                    code: res.newCode,
                  });
                  if (isSelf) {
                    state.session = null;
                    state.dashboard = null;
                    renderHeaderChrome();
                  } else {
                    await refreshStaffDashboard();
                    renderAdminStaffSlots();
                  }
                } catch (err) {
                  showToast(err?.message || '重設失敗。', true);
                }
              },
            );
          },
        }),
      ),
    );
  }
}

function renderAdminDisplayAndLogs() {
  const settings = state.dashboard?.settings || state.settings;
  byId('btn-toggle-logo').textContent = settings.showLogo ? '已開啟（按此改用純文字校章）' : '已關閉（按此顯示官方校徽）';
  byId('btn-toggle-demo').textContent = settings.showDemoBadge ? '已開啟（按此關閉試用標示）' : '已關閉（按此顯示試用標示）';

  const box = byId('admin-audit-logs-list');
  clear(box);
  const logs = Array.isArray(state.dashboard?.auditLogs) ? state.dashboard.auditLogs : [];

  if (logs.length === 0) {
    box.appendChild(el('div', { className: 'empty-state', text: '暫無操作紀錄。' }));
    return;
  }

  const tbody = el('tbody');
  for (const log of logs.slice(0, 50)) {
    const actionLabel = AUDIT_ACTION_LABELS[log.action] || log.action || '';
    tbody.appendChild(
      el(
        'tr',
        {},
        el('td', { className: 'seat-key-cell', text: formatHkTimestamp(log.createdAtMs) }),
        el('td', { text: log.actorLabel || '' }),
        el('td', { text: actionLabel }),
        el('td', { text: log.detail || '' }),
      ),
    );
  }
  box.appendChild(
    el(
      'table',
      { className: 'tally-table' },
      el('thead', {}, el('tr', {}, el('th', { text: '時間' }), el('th', { text: '崗位' }), el('th', { text: '動作' }), el('th', { text: '摘要' }))),
      tbody,
    ),
  );
}

function renderAdminWorkspace() {
  if (!state.session || !state.dashboard) {
    return;
  }
  byId('admin-workspace-title').textContent = `${state.session.label}控制台`;
  byId('admin-sync-time').textContent = state.staffLastSyncMs ? formatHkClockTime(state.staffLastSyncMs) : '--:--:--';
  setAdminTab(state.adminTab);
  renderAdminMatrix();
  renderAdminNoticesList();
  renderAdminScheduleSection();
  renderAdminClassesSettings();
  renderAdminStaffSlots();
  renderAdminDisplayAndLogs();
}

function renderActiveStaffView() {
  if (!state.session) {
    setView('parent');
    renderParentView();
    return;
  }
  if (state.session.role === 'admin') {
    renderAdminWorkspace();
  } else {
    renderTeacherWorkspace();
  }
}

async function refreshStaffDashboard() {
  if (!state.session) {
    return;
  }
  const data = await api.getStaffDashboard();
  syncServerClock(data.serverTimeMs, 'staff');
  state.dashboard = data;
  if (data.staffSession) {
    state.session = data.staffSession;
  }
  if (data.settings) {
    state.settings = {
      showLogo: Boolean(data.settings.showLogo),
      showDemoBadge: Boolean(data.settings.showDemoBadge),
      regularSchedule: {
        ...DEFAULT_REGULAR_SCHEDULE,
        ...(data.settings.regularSchedule || {}),
      },
    };
  }
  renderHeaderChrome();
}

async function enterStaffWorkspace() {
  if (!state.session) {
    setView('staff-login');
    return;
  }
  try {
    await refreshStaffDashboard();
    if (state.session.role === 'admin') {
      adminFormCtrl.reset();
      setView('admin');
      renderAdminWorkspace();
    } else {
      teacherFormCtrl.reset();
      setView('teacher');
      renderTeacherWorkspace();
    }
  } catch (err) {
    if (err && err.status === 401) {
      state.session = null;
      state.dashboard = null;
      setView('staff-login');
      showToast('登入已過期，請重新輸入崗位碼。', true);
    } else {
      showToast(err?.message || '無法讀取工作台資料。', true);
    }
  }
}

async function handleLogout() {
  try {
    await api.logoutStaff();
  } catch {
    state.session = null;
  }
  state.session = null;
  state.dashboard = null;
  setView('parent');
  renderParentView();
  showToast('已安全登出教職員工作台。');
}

function updateWipeConfirmButton() {
  const checked = byId('admin-wipe-checkbox').checked;
  const code = byId('admin-wipe-confirm-code').value.trim();
  byId('btn-confirm-wipe').disabled = !(checked && code.length >= 4);
}

function bindStaticEvents() {
  window.addEventListener('afterprint', clearPrintMode);

  window.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      if (!byId('confirm-modal').hidden) {
        closeConfirmModal();
      } else if (!byId('secret-modal').hidden) {
        closeSecretModal();
      }
    }
  });

  byId('school-logo-img').addEventListener('error', () => {
    byId('school-logo-img').dataset.loadFailed = '1';
    renderHeaderChrome();
  });

  const toggleScamDetail = () => {
    const detail = byId('anti-scam-detail');
    const btn = byId('btn-toggle-scam-detail');
    const nextOpen = detail.hidden;
    detail.hidden = !nextOpen;
    btn.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
    btn.textContent = nextOpen ? '收起' : '詳情';
  };
  byId('btn-toggle-scam-detail').addEventListener('click', toggleScamDetail);
  byId('anti-scam-summary-trigger').addEventListener('click', (ev) => {
    if (ev.target.closest('a')) {
      return;
    }
    toggleScamDetail();
  });

  byId('btn-header-staff-entry').addEventListener('click', () => {
    setFormError('staff-login-error', '');
    setView('staff-login');
    byId('staff-code-input').focus();
  });

  byId('btn-header-toggle-view').addEventListener('click', async () => {
    if (!state.session) {
      setView('staff-login');
      return;
    }
    if (state.view === 'parent') {
      await enterStaffWorkspace();
    } else {
      setView('parent');
      renderParentView();
    }
  });

  byId('btn-header-logout').addEventListener('click', handleLogout);

  byId('btn-toggle-bind-form').addEventListener('click', () => {
    state.parentBindFormOpen = !state.parentBindFormOpen;
    setFormError('bind-seat-error', '');
    renderParentBindStrip();
    if (state.parentBindFormOpen) {
      byId('bind-seat-code').focus();
    }
  });

  byId('btn-bind-cancel').addEventListener('click', () => {
    state.parentBindFormOpen = false;
    setFormError('bind-seat-error', '');
    renderParentBindStrip();
  });

  byId('bind-seat-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    setFormError('bind-seat-error', '');
    const input = byId('bind-seat-code');
    const code = input.value.trim().toUpperCase().replace(/[\s-]+/g, '');
    if (code.length < 4) {
      setFormError('bind-seat-error', '請輸入學生手冊上的 6 位家庭碼。');
      return;
    }
    if (state.parentSeats.length >= MAX_SIBLINGS) {
      setFormError('bind-seat-error', `同一部手機最多可綁定 ${MAX_SIBLINGS} 名弟妹學號。`);
      return;
    }

    const submitBtn = byId('btn-bind-submit');
    submitBtn.disabled = true;
    submitBtn.textContent = '核對中…';
    try {
      const res = await api.bindParentSeat({ seatCode: code });
      const seat = res.seat;
      if (!seat || !seat.seatKey || !seat.seatGrant) {
        throw new Error('系統回應資料不完整，請重試。');
      }
      state.parentSeats = state.parentSeats.filter((s) => s.seatKey !== seat.seatKey);
      state.parentSeats.push({
        seatKey: seat.seatKey,
        classId: seat.classId,
        seatNo: Number(seat.seatNo),
        grade: Number(seat.grade) || classIdToGrade(seat.classId),
        seatGrant: seat.seatGrant,
      });
      state.activeSeatKey = seat.seatKey;
      state.parentSelectedClass = seat.classId;
      state.parentBindFormOpen = false;
      state.parentInvalidatedSeats = state.parentInvalidatedSeats.filter((k) => k !== seat.seatKey);
      input.value = '';
      saveParentSeatsToStorage();
      await refreshParentMyReplies();
      renderParentView();
      showToast(`已綁定學號 ${seat.seatKey}（免填姓名）。`);
    } catch (err) {
      setFormError('bind-seat-error', err?.message || '手冊碼未能核對，請檢查後重試。');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = '綁定';
    }
  });

  for (const btn of document.querySelectorAll('[data-parent-filter]')) {
    btn.addEventListener('click', () => {
      state.parentFilter = btn.dataset.parentFilter;
      renderParentNotices();
    });
  }

  byId('btn-parent-refresh').addEventListener('click', async () => {
    const btn = byId('btn-parent-refresh');
    btn.disabled = true;
    try {
      await Promise.all([refreshPublicData(), refreshParentMyReplies()]);
      renderParentView();
      showToast('已同步最新校務通告及功課。');
    } catch (err) {
      showToast(err?.message || '刷新失敗，請檢查網絡連線。', true);
    } finally {
      btn.disabled = false;
    }
  });

  byId('btn-staff-login-back').addEventListener('click', () => {
    setView('parent');
    renderParentView();
  });

  byId('staff-login-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    setFormError('staff-login-error', '');
    const input = byId('staff-code-input');
    const code = input.value.trim();
    if (!code) {
      setFormError('staff-login-error', '請輸入教職員崗位碼。');
      return;
    }
    const btn = byId('btn-staff-login-submit');
    btn.disabled = true;
    btn.textContent = '驗證中…';
    try {
      const res = await api.loginStaff({ code });
      input.value = '';
      state.session = res.session;
      await enterStaffWorkspace();
      showToast(`歡迎登入，${res.session.label}。`);
    } catch (err) {
      setFormError('staff-login-error', err?.message || '登入失敗，請檢查崗位碼。');
    } finally {
      btn.disabled = false;
      btn.textContent = '登入工作台';
    }
  });

  byId('btn-teacher-refresh').addEventListener('click', async () => {
    const btn = byId('btn-teacher-refresh');
    btn.disabled = true;
    try {
      await refreshStaffDashboard();
      renderTeacherWorkspace();
      showToast('已刷新本班最新回條及事項。');
    } catch (err) {
      showToast(err?.message || '刷新失敗。', true);
    } finally {
      btn.disabled = false;
    }
  });

  byId('btn-teacher-print').addEventListener('click', () => {
    clearPrintMode();
    window.print();
  });

  byId('btn-teacher-to-parent').addEventListener('click', () => {
    setView('parent');
    renderParentView();
  });
  byId('btn-teacher-logout').addEventListener('click', handleLogout);

  byId('teacher-tally-notice-select').addEventListener('change', (ev) => {
    state.teacherTallyNoticeId = ev.target.value;
    renderTeacherWorkspace();
  });

  byId('btn-teacher-reset-seat').addEventListener('click', () => {
    if (!state.session || !CLASS_IDS.includes(state.session.scope)) {
      return;
    }
    const classId = state.session.scope;
    const seatNo = Number(byId('teacher-reset-seat-select').value);
    if (!Number.isInteger(seatNo)) {
      return;
    }
    const seatKey = formatSeatKey(classId, seatNo);
    openConfirmModal(
      `重設 ${seatKey} 手冊碼？`,
      `重設後 ${seatKey} 舊碼即時作廢，其餘家庭完全不受影響。`,
      '確認重設',
      async () => {
        try {
          const res = await api.resetSingleSeatCode({ classId, seatNo });
          openOneTimeCodeModal({
            title: `${res.seatKey || seatKey} 新手冊碼`,
            desc: '此碼僅顯示一次，請即抄寫於學生手冊並按「已完成，清除畫面」。',
            label: `${res.seatKey || seatKey} 專用 6 位手冊碼`,
            code: res.newCode,
          });
          await refreshStaffDashboard();
        } catch (err) {
          showToast(err?.message || '重設失敗。', true);
        }
      },
    );
  });

  byId('btn-teacher-batch-slips').addEventListener('click', () => {
    if (!state.session || !CLASS_IDS.includes(state.session.scope)) {
      return;
    }
    const classId = state.session.scope;
    openConfirmModal(
      `為 ${classId} 班產生全新 A4 手冊碼紙條？`,
      `此舉會為 ${classId} 班所有有效學號產生新 6 位手冊碼（全班舊碼即時作廢），方便一次列印剪貼入手冊。`,
      '確認產生並預覽列印',
      async () => {
        try {
          const res = await api.generateClassSeatSlips({ classId });
          openSlipsPreviewModal(res.classId || classId, res.slips || []);
          await refreshStaffDashboard();
        } catch (err) {
          showToast(err?.message || '產生紙條失敗。', true);
        }
      },
    );
  });

  byId('btn-admin-refresh').addEventListener('click', async () => {
    try {
      await refreshStaffDashboard();
      renderAdminWorkspace();
      showToast('已刷新全校最新數據。');
    } catch (err) {
      showToast(err?.message || '刷新失敗。', true);
    }
  });
  byId('btn-admin-to-parent').addEventListener('click', () => {
    setView('parent');
    renderParentView();
  });
  byId('btn-admin-logout').addEventListener('click', handleLogout);

  byId('admin-tab-daily').addEventListener('click', () => setAdminTab('daily'));
  byId('admin-tab-settings').addEventListener('click', () => setAdminTab('settings'));

  byId('admin-matrix-notice-select').addEventListener('change', (ev) => {
    state.adminMatrixNoticeId = ev.target.value;
    state.adminMatrixSelectedClass = '';
    renderAdminMatrix();
  });

  byId('btn-admin-matrix-refresh').addEventListener('click', async () => {
    try {
      await refreshStaffDashboard();
      renderAdminWorkspace();
      showToast('已更新 12 班回條完成度。');
    } catch (err) {
      showToast(err?.message || '刷新失敗。', true);
    }
  });

  byId('btn-admin-matrix-csv').addEventListener('click', () => {
    const notices = Array.isArray(state.dashboard?.notices) ? state.dashboard.notices : [];
    const notice = notices.find((n) => n.id === state.adminMatrixNoticeId);
    if (!notice) {
      return;
    }
    const csv = buildTallyCsv(notice, toClassesMap(state.dashboard?.classes), state.dashboard?.replies || [], 'ALL');
    downloadTextFile(`luaaps-all-${notice.id}.csv`, csv, 'text/csv;charset=utf-8');
  });

  byId('btn-admin-target-all').addEventListener('click', () => setCheckedClasses('admin-notice-class-cb', CLASS_IDS));
  byId('btn-admin-target-clear').addEventListener('click', () => setCheckedClasses('admin-notice-class-cb', []));
  byId('btn-exc-target-all').addEventListener('click', () => setCheckedClasses('exc-class-cb', CLASS_IDS));

  byId('admin-regular-schedule-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    setFormError('admin-regular-error', '');
    const regularSchedule = {
      monToThu: byId('reg-mon-thu').value.trim() || DEFAULT_REGULAR_SCHEDULE.monToThu,
      monToThuDismissal: byId('reg-mon-thu-dismissal').value.trim() || DEFAULT_REGULAR_SCHEDULE.monToThuDismissal,
      friday: byId('reg-friday').value.trim() || DEFAULT_REGULAR_SCHEDULE.friday,
      fridayDismissal: byId('reg-friday-dismissal').value.trim() || DEFAULT_REGULAR_SCHEDULE.fridayDismissal,
      weekendLabel: DEFAULT_REGULAR_SCHEDULE.weekendLabel,
      uniformNote: byId('reg-uniform-note').value.trim() || DEFAULT_REGULAR_SCHEDULE.uniformNote,
      defaultNote: byId('reg-default-note').value.trim() || DEFAULT_REGULAR_SCHEDULE.defaultNote,
    };
    if (
      hasExternalLink(regularSchedule.uniformNote) ||
      hasExternalLink(regularSchedule.defaultNote)
    ) {
      setFormError('admin-regular-error', '常規時間及校服說明不可包含網址連結。');
      return;
    }
    try {
      await api.updateSettings({ regularSchedule });
      showToast('已更新常規上課時間及校服提示。');
      await Promise.all([refreshStaffDashboard(), refreshPublicData()]);
      renderAdminWorkspace();
    } catch (err) {
      setFormError('admin-regular-error', err?.message || '儲存常規時間失敗。');
    }
  });

  byId('btn-cancel-exc-edit').addEventListener('click', () => {
    state.adminEditingExceptionId = '';
    byId('admin-exc-edit-banner').hidden = true;
    byId('admin-exception-form').reset();
    setCheckedClasses('exc-class-cb', CLASS_IDS);
    setFormError('admin-exception-error', '');
  });

  byId('admin-exception-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    setFormError('admin-exception-error', '');
    const raw = {
      id: state.adminEditingExceptionId || undefined,
      dateStr: byId('exc-date').value,
      targetClasses: getCheckedClasses('exc-class-cb'),
      dismissalTime: byId('exc-dismissal').value.trim(),
      uniform: byId('exc-uniform').value.trim(),
      note: byId('exc-note').value.trim(),
      updatedAtMs: nowServerMs(),
    };
    const check = validateExceptionPayload(raw);
    if (!check.ok) {
      setFormError('admin-exception-error', check.error);
      return;
    }
    try {
      await api.upsertException(check.exception);
      state.adminEditingExceptionId = '';
      byId('admin-exc-edit-banner').hidden = true;
      byId('admin-exception-form').reset();
      setCheckedClasses('exc-class-cb', CLASS_IDS);
      showToast('已儲存特別放學日安排。');
      await Promise.all([refreshStaffDashboard(), refreshPublicData()]);
      renderAdminWorkspace();
    } catch (err) {
      setFormError('admin-exception-error', err?.message || '儲存特別放學日失敗。');
    }
  });

  byId('btn-toggle-logo').addEventListener('click', async () => {
    try {
      const current = Boolean(state.dashboard?.settings?.showLogo ?? state.settings.showLogo);
      await api.updateSettings({ showLogo: !current });
      await Promise.all([refreshStaffDashboard(), refreshPublicData()]);
      renderAdminWorkspace();
      showToast(!current ? '已開啟嶺小官方校徽。' : '已改用純文字校章。');
    } catch (err) {
      showToast(err?.message || '切換失敗。', true);
    }
  });

  byId('btn-toggle-demo').addEventListener('click', async () => {
    try {
      const current = Boolean(state.dashboard?.settings?.showDemoBadge ?? state.settings.showDemoBadge);
      await api.updateSettings({ showDemoBadge: !current });
      await Promise.all([refreshStaffDashboard(), refreshPublicData()]);
      renderAdminWorkspace();
      showToast(!current ? '已顯示試用版標示。' : '已關閉頁頂試用版標示。');
    } catch (err) {
      showToast(err?.message || '切換失敗。', true);
    }
  });

  byId('btn-print-handover').addEventListener('click', triggerPrintAdminHandover);

  byId('btn-export-backup').addEventListener('click', async () => {
    try {
      const backup = await api.exportBackup();
      const stamp = getHkTodayIsoDate(nowServerMs()).replace(/-/g, '');
      downloadTextFile(`luaaps-backup-${stamp}.json`, JSON.stringify(backup, null, 2), 'application/json;charset=utf-8');
      showToast('已下載全校零私隱備份檔案。');
    } catch (err) {
      showToast(err?.message || '匯出備份失敗。', true);
    }
  });

  byId('btn-open-wipe').addEventListener('click', () => {
    byId('admin-wipe-confirm-box').hidden = false;
    byId('admin-wipe-checkbox').checked = false;
    byId('admin-wipe-confirm-code').value = '';
    setFormError('admin-wipe-error', '');
    updateWipeConfirmButton();
  });

  byId('btn-cancel-wipe').addEventListener('click', () => {
    byId('admin-wipe-confirm-box').hidden = true;
    byId('admin-wipe-confirm-code').value = '';
    setFormError('admin-wipe-error', '');
  });

  byId('admin-wipe-checkbox').addEventListener('change', updateWipeConfirmButton);
  byId('admin-wipe-confirm-code').addEventListener('input', updateWipeConfirmButton);

  byId('btn-confirm-wipe').addEventListener('click', async () => {
    setFormError('admin-wipe-error', '');
    const confirmCode = byId('admin-wipe-confirm-code').value.trim();
    if (!confirmCode) {
      setFormError('admin-wipe-error', '請再次輸入現正使用的校務處管理碼。');
      return;
    }
    const btn = byId('btn-confirm-wipe');
    btn.disabled = true;
    btn.textContent = '正在清空並核實…';
    try {
      const res = await api.wipeAll({ confirmCode });
      const v = res.verification || {};
      byId('admin-wipe-confirm-box').hidden = true;
      byId('admin-wipe-confirm-code').value = '';
      const postBox = byId('admin-post-wipe-notice');
      postBox.textContent = `已完成清空並由伺服器核實歸零：剩餘通告 ${v.remainingNotices ?? 0} 份・剩餘回條 ${v.remainingReplies ?? 0} 條・剩餘特別日 ${v.remainingExceptions ?? 0} 條。請聯絡校方 IT 停用此臨時獨立代管空間並通知家長回復使用 eClass。`;
      postBox.hidden = false;
      await Promise.all([refreshStaffDashboard(), refreshPublicData()]);
      renderAdminWorkspace();
      showToast('已清空所有雲端通告、回條及特別日紀錄。');
    } catch (err) {
      setFormError('admin-wipe-error', err?.message || '清空失敗，請檢查管理碼後重試。');
    } finally {
      btn.textContent = '確認立即清空雲端紀錄';
      updateWipeConfirmButton();
    }
  });

  byId('btn-secret-copy').addEventListener('click', () => {
    if (state.activeSecretCopyText) {
      copyText(state.activeSecretCopyText, '已複製新碼。');
    }
  });
  byId('btn-secret-print').addEventListener('click', triggerPrintSlips);
  byId('btn-secret-close').addEventListener('click', closeSecretModal);

  byId('btn-confirm-cancel').addEventListener('click', closeConfirmModal);
  byId('btn-confirm-ok').addEventListener('click', async () => {
    const fn = state.activeConfirmAction;
    closeConfirmModal();
    if (typeof fn === 'function') {
      await fn();
    }
  });
}

function populateStaticControls() {
  buildClassCheckGrid('teacher-team-targets-grid', 'teacher-team-class-cb', true);
  buildGradeQuickButtons('admin-grade-quick-row', 'admin-notice-class-cb');
  buildClassCheckGrid('admin-class-check-grid', 'admin-notice-class-cb', true);
  buildGradeQuickButtons('exc-grade-quick-row', 'exc-class-cb');
  buildClassCheckGrid('exc-class-check-grid', 'exc-class-cb', true);

  const teamSelect = byId('admin-team-scope');
  for (const team of TEAM_SCOPES) {
    teamSelect.appendChild(el('option', { value: team.scopeId, text: team.label }));
  }

  teacherFormCtrl.bindEvents();
  adminFormCtrl.bindEvents();
}

async function init() {
  loadParentSeatsFromStorage();
  populateStaticControls();
  bindStaticEvents();

  try {
    const [, sessRes] = await Promise.all([
      refreshPublicData(),
      api.getSession().catch(() => ({ ok: true, authenticated: false, session: null })),
    ]);
    if (sessRes && sessRes.authenticated && sessRes.session) {
      state.session = sessRes.session;
    }
    await refreshParentMyReplies().catch(() => {});
  } catch (err) {
    showToast(err?.message || '未能連線學校系統，請稍後刷新再試。', true);
  }

  renderHeaderChrome();
  const savedView = loadSavedView();
  if (state.session && savedView === state.session.role) {
    await enterStaffWorkspace();
    return;
  }

  setView('parent');
  renderParentView();
}

init();
