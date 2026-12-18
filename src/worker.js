import {
  CLASS_IDS,
  TEAM_SCOPES,
  DEFAULT_REGULAR_SCHEDULE,
  classIdToGrade,
  formatSeatKey,
  getActiveSeats,
  hasExternalLink,
  validateNoticePayload,
  validateExceptionPayload,
} from '../dist/domain.js';

export const SECURITY_HEADERS = Object.freeze({
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'self'",
});

export const SAFE_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

const CLASS_ID_SET = new Set(CLASS_IDS);
const TEAM_SCOPE_IDS = new Set(TEAM_SCOPES.map((t) => t.scopeId));
const SEAT_KEY_RE = /^([1-6][AB])-(\d{2})$/;
const MAX_JSON_BYTES = 256 * 1024;
const RATE_WINDOW_MS = 15 * 60 * 1000;
const RATE_LOCK_MS = 15 * 60 * 1000;
const RATE_MAX_FAILS = 5;
const TEACHER_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const ADMIN_TTL_MS = 12 * 60 * 60 * 1000;
const COOKIE_HTTPS_NAME = '__session';
const COOKIE_HTTP_NAME = '__session';

const encoder = new TextEncoder();

export function normalizeCodeInput(raw) {
  return String(raw ?? '').trim().toUpperCase().replace(/[\s-]+/g, '');
}

export function randomHex(byteCount) {
  const bytes = new Uint8Array(byteCount);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function generateSafeCode(length) {
  const alphabetLen = SAFE_CODE_ALPHABET.length;
  const maxUnbiased = Math.floor(256 / alphabetLen) * alphabetLen;
  let result = '';
  while (result.length < length) {
    const buf = new Uint8Array(length * 2);
    crypto.getRandomValues(buf);
    for (let i = 0; i < buf.length && result.length < length; i += 1) {
      if (buf[i] < maxUnbiased) {
        result += SAFE_CODE_ALPHABET[buf[i] % alphabetLen];
      }
    }
  }
  return result;
}

function bytesToHex(buffer) {
  const bytes = new Uint8Array(buffer);
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(String(text)));
  return bytesToHex(digest);
}

export async function hmacSha256Hex(message, secret) {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(String(secret)),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(String(message)));
  return bytesToHex(sig);
}

function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function hashAuthCode(rawCode, tokenSalt) {
  const normalized = normalizeCodeInput(rawCode);
  return sha256Hex(`${tokenSalt}:code:${normalized}`);
}

async function hashSessionToken(rawToken, tokenSalt) {
  return sha256Hex(`${tokenSalt}:sess:${rawToken}`);
}

export async function signSeatGrant(seatKey, tokenHash, grantSecret) {
  const sig = await hmacSha256Hex(`${seatKey}:${tokenHash}`, grantSecret);
  return `${seatKey}.${sig}`;
}

function jsonResponse(payload, status = 200, extraHeaders = {}) {
  const headers = new Headers({
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    Vary: 'Cookie, Origin',
    ...extraHeaders,
  });
  return new Response(JSON.stringify(payload), { status, headers });
}

function withSecurityHeaders(response, pathname = '') {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
    headers.set(k, v);
  }
  const lower = pathname.toLowerCase();
  if (
    lower === '/' ||
    lower.endsWith('.html') ||
    lower.endsWith('.js') ||
    lower.endsWith('.css')
  ) {
    headers.set('Cache-Control', 'no-cache');
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function safeJsonParse(raw, fallback) {
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

async function readJsonBody(request) {
  const contentLength = Number(request.headers.get('content-length') || 0);
  if (Number.isFinite(contentLength) && contentLength > MAX_JSON_BYTES) {
    return { ok: false, status: 413, error: '提交內容過大。' };
  }
  let text;
  try {
    text = await request.text();
  } catch {
    return { ok: false, status: 400, error: '無法讀取請求內容。' };
  }
  if (text.length > MAX_JSON_BYTES) {
    return { ok: false, status: 413, error: '提交內容過大。' };
  }
  if (!text.trim()) {
    return { ok: true, data: {} };
  }
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, status: 400, error: '請求資料必須為 JSON 物件。' };
    }
    return { ok: true, data: parsed };
  } catch {
    return { ok: false, status: 400, error: '請求資料 JSON 格式無效。' };
  }
}

const TRUSTED_PROXY_IPV4_CIDRS = [
  '23.235.32.0/20',
  '43.249.72.0/22',
  '90.98.0.0/17',
  '90.98.128.0/18',
  '103.244.50.0/24',
  '103.245.222.0/23',
  '103.245.224.0/24',
  '104.156.80.0/20',
  '140.248.64.0/18',
  '140.248.128.0/17',
  '146.75.0.0/17',
  '151.101.0.0/16',
  '157.52.64.0/18',
  '167.82.0.0/17',
  '167.82.128.0/20',
  '167.82.160.0/20',
  '167.82.224.0/20',
  '172.111.64.0/18',
  '185.31.16.0/22',
  '199.27.72.0/21',
  '199.232.0.0/16',
  '35.191.0.0/16',
  '64.233.160.0/19',
  '66.102.0.0/20',
  '66.249.64.0/19',
  '72.14.192.0/18',
  '74.125.0.0/16',
  '108.177.0.0/17',
  '130.211.0.0/22',
  '142.250.0.0/15',
  '172.217.0.0/16',
  '172.253.0.0/16',
  '173.194.0.0/16',
  '209.85.128.0/17',
  '216.58.192.0/19',
  '216.239.32.0/19',
];

const TRUSTED_PROXY_IPV6_CIDRS = [
  '2a04:4e40::/32',
  '2a04:4e42::/31',
  '2a04:4e44::/32',
  '2001:4860::/32',
  '2404:6800::/32',
  '2607:f8b0::/32',
  '2800:3f0::/32',
  '2a00:1450::/32',
  '2c0f:fb50::/32',
];

function parseIpv4Uint32(raw) {
  const parts = String(raw ?? '').trim().split('.');
  if (parts.length !== 4) return null;
  let acc = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n < 0 || n > 255) return null;
    acc = ((acc << 8) | n) >>> 0;
  }
  return acc;
}

function parseIpv6BigInt(raw) {
  const text = String(raw ?? '').trim().toLowerCase();
  if (!text.includes(':')) return null;
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0;
  if (halves.length === 1 && left.length !== 8) return null;
  if (halves.length === 2 && missing < 1) return null;
  const groups = [...left, ...Array(missing).fill('0'), ...right];
  if (groups.length !== 8) return null;
  let acc = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    acc = (acc << 16n) | BigInt(parseInt(g, 16));
  }
  return acc;
}

const PARSED_IPV4_RANGES = TRUSTED_PROXY_IPV4_CIDRS.map((cidr) => {
  const [ipStr, bitsStr] = cidr.split('/');
  const bits = Number(bitsStr);
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  const net = ((parseIpv4Uint32(ipStr) ?? 0) & mask) >>> 0;
  return { net, mask };
});

const PARSED_IPV6_RANGES = TRUSTED_PROXY_IPV6_CIDRS.map((cidr) => {
  const [ipStr, bitsStr] = cidr.split('/');
  const shift = BigInt(128 - Number(bitsStr));
  const net = (parseIpv6BigInt(ipStr) ?? 0n) >> shift;
  return { net, shift };
});

export function isTrustedInfraProxyIp(rawIp) {
  let cleaned = String(rawIp ?? '').trim().toLowerCase();
  if (!cleaned) return false;
  if (cleaned.startsWith('::ffff:')) {
    cleaned = cleaned.slice(7);
  }
  const v4 = parseIpv4Uint32(cleaned);
  if (v4 !== null) {
    return PARSED_IPV4_RANGES.some((r) => ((v4 & r.mask) >>> 0) === r.net);
  }
  const v6 = parseIpv6BigInt(cleaned);
  if (v6 !== null) {
    return PARSED_IPV6_RANGES.some((r) => (v6 >> r.shift) === r.net);
  }
  return false;
}

export function resolveTrustedClientIp(xffHeader) {
  if (!xffHeader || !String(xffHeader).trim()) {
    return 'local';
  }
  const hops = String(xffHeader)
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  if (hops.length === 0) {
    return 'local';
  }
  let idx = hops.length - 1;
  while (idx > 0 && isTrustedInfraProxyIp(hops[idx])) {
    idx -= 1;
  }
  return hops[idx];
}

function getClientIp(request, env) {
  if (env?.TRUST_CF_CONNECTING_IP === true) {
    const cfIp = request.headers.get('cf-connecting-ip');
    if (cfIp && cfIp.trim()) {
      return cfIp.trim();
    }
  }
  return resolveTrustedClientIp(request.headers.get('x-forwarded-for'));
}

function parseCookies(cookieHeader) {
  const map = {};
  if (!cookieHeader) {
    return map;
  }
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) {
      continue;
    }
    const name = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (name) {
      map[name] = val;
    }
  }
  return map;
}

function isHttpsRequest(url) {
  return url.protocol === 'https:';
}

function buildSessionCookie(rawToken, ttlMs, isHttps) {
  const maxAge = Math.max(0, Math.floor(ttlMs / 1000));
  if (isHttps) {
    return `${COOKIE_HTTPS_NAME}=${rawToken}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
  }
  return `${COOKIE_HTTP_NAME}=${rawToken}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
}

function buildClearCookie(isHttps) {
  if (isHttps) {
    return `${COOKIE_HTTPS_NAME}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
  }
  return `${COOKIE_HTTP_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

function extractSessionToken(request, isHttps) {
  const cookies = parseCookies(request.headers.get('cookie') || '');
  if (isHttps) {
    return cookies[COOKIE_HTTPS_NAME] || cookies[COOKIE_HTTP_NAME] || '';
  }
  return cookies[COOKIE_HTTP_NAME] || cookies[COOKIE_HTTPS_NAME] || '';
}

async function getSecrets(db, env) {
  let tokenSalt = typeof env?.AUTH_SALT === 'string' && env.AUTH_SALT.trim() ? env.AUTH_SALT.trim() : '';
  let grantSecret = typeof env?.GRANT_SECRET === 'string' && env.GRANT_SECRET.trim() ? env.GRANT_SECRET.trim() : '';

  if (!tokenSalt || !grantSecret) {
    const rows = (await db.prepare("SELECT key, value FROM app_secrets WHERE key IN ('token_salt', 'grant_secret')").all()).results || [];
    const found = new Map(rows.map((r) => [r.key, r.value]));
    if (!tokenSalt) {
      tokenSalt = found.get('token_salt') || '';
    }
    if (!grantSecret) {
      grantSecret = found.get('grant_secret') || '';
    }
    if (!tokenSalt) {
      const generated = randomHex(16);
      await db.prepare("INSERT OR IGNORE INTO app_secrets (key, value) VALUES ('token_salt', ?)").bind(generated).run();
      const row = await db.prepare("SELECT value FROM app_secrets WHERE key = 'token_salt'").first();
      tokenSalt = row?.value || generated;
    }
    if (!grantSecret) {
      const generated = randomHex(32);
      await db.prepare("INSERT OR IGNORE INTO app_secrets (key, value) VALUES ('grant_secret', ?)").bind(generated).run();
      const row = await db.prepare("SELECT value FROM app_secrets WHERE key = 'grant_secret'").first();
      grantSecret = row?.value || generated;
    }
  }

  return { tokenSalt, grantSecret };
}

function mapSettingsRow(row) {
  const parsed = row ? safeJsonParse(row.regular_schedule_json, {}) : {};
  return {
    showLogo: row ? Boolean(row.show_logo) : true,
    showDemoBadge: row ? Boolean(row.show_demo_badge) : false,
    regularSchedule: {
      ...DEFAULT_REGULAR_SCHEDULE,
      ...(parsed && typeof parsed === 'object' ? parsed : {}),
    },
    updatedAtMs: row ? Number(row.updated_at_ms) : 0,
  };
}

function mapClassRow(row) {
  const skip = safeJsonParse(row.skip_seats_json, []);
  return {
    classId: row.class_id,
    grade: Number(row.grade),
    maxSeat: Number(row.max_seat),
    skipSeats: Array.isArray(skip) ? skip.map(Number).filter((n) => Number.isInteger(n) && n >= 1) : [],
    updatedAtMs: Number(row.updated_at_ms),
  };
}

function mapExceptionRow(row) {
  const targets = safeJsonParse(row.target_classes_json, []);
  return {
    id: row.id,
    dateStr: row.date_str,
    targetClasses: Array.isArray(targets) ? targets : [],
    dismissalTime: row.dismissal_time,
    uniform: row.uniform,
    note: row.note,
    updatedAtMs: Number(row.updated_at_ms),
  };
}

function mapNoticeRow(row) {
  const targets = safeJsonParse(row.target_classes_json, []);
  const options = safeJsonParse(row.options_json, []);
  return {
    id: row.id,
    title: row.title,
    targetClasses: Array.isArray(targets) ? targets : [],
    teamScope: row.team_scope || '',
    authorLabel: row.author_label,
    authorScope: row.author_scope,
    category: row.category || 'notice',
    bodyText: row.body_text || '',
    pdfUrl: row.pdf_url || '',
    hasReply: Boolean(row.has_reply),
    replyMode: row.reply_mode || 'none',
    options: Array.isArray(options) ? options : [],
    deadlineMs: Number(row.deadline_ms || 0),
    archived: Boolean(row.archived),
    createdAtMs: Number(row.created_at_ms),
    updatedAtMs: Number(row.updated_at_ms),
  };
}

function mapReplyRow(row) {
  return {
    noticeId: row.notice_id,
    seatKey: row.seat_key,
    classId: row.class_id,
    seatNo: Number(row.seat_no),
    optionIndex: Number(row.option_index),
    editCount: Number(row.edit_count),
    updatedAtMs: Number(row.updated_at_ms),
  };
}

async function loadSettings(db) {
  const row = await db.prepare('SELECT * FROM school_settings WHERE id = 1').first();
  return mapSettingsRow(row);
}

async function loadClassesMap(db) {
  const rows = (await db.prepare('SELECT * FROM classes').all()).results || [];
  const byId = new Map(rows.map((r) => [r.class_id, mapClassRow(r)]));
  const result = {};
  for (const cid of CLASS_IDS) {
    if (byId.has(cid)) {
      result[cid] = byId.get(cid);
    }
  }
  return result;
}

async function loadExceptions(db) {
  const rows = (
    await db.prepare('SELECT * FROM schedule_exceptions ORDER BY date_str ASC, updated_at_ms DESC').all()
  ).results || [];
  return rows.map(mapExceptionRow);
}

async function writeAuditLog(db, actorLabel, action, detail, nowMs) {
  await db
    .prepare('INSERT INTO audit_logs (actor_label, action, detail, created_at_ms) VALUES (?, ?, ?, ?)')
    .bind(String(actorLabel || '系統'), String(action), String(detail || ''), nowMs)
    .run();
}

async function getRateBucketKey(kind, request, tokenSalt, env) {
  const ip = getClientIp(request, env);
  const hash = await sha256Hex(`${tokenSalt}:ratelimit:${kind}:${ip}`);
  return `${kind}:${hash.slice(0, 32)}`;
}

async function checkRateLock(db, bucketKey, nowMs) {
  const row = await db.prepare('SELECT * FROM login_attempts WHERE bucket_key = ?').bind(bucketKey).first();
  if (!row) {
    return null;
  }
  if (Number(row.locked_until_ms) > nowMs) {
    const minsLeft = Math.max(1, Math.ceil((Number(row.locked_until_ms) - nowMs) / 60000));
    return { locked: true, minsLeft };
  }
  return null;
}

async function recordRateFailure(db, bucketKey, nowMs) {
  if (typeof db.atomicRecordRateFailure === 'function') {
    return db.atomicRecordRateFailure(bucketKey, nowMs, RATE_WINDOW_MS, RATE_MAX_FAILS, RATE_LOCK_MS);
  }
  const row = await db.prepare('SELECT * FROM login_attempts WHERE bucket_key = ?').bind(bucketKey).first();
  let failCount = 1;
  let windowStart = nowMs;

  if (row) {
    const prevWindowStart = Number(row.window_start_ms);
    const prevLockedUntil = Number(row.locked_until_ms);
    if (prevLockedUntil <= nowMs && nowMs - prevWindowStart <= RATE_WINDOW_MS) {
      failCount = Number(row.fail_count) + 1;
      windowStart = prevWindowStart;
    }
  }

  const lockedUntil = failCount >= RATE_MAX_FAILS ? nowMs + RATE_LOCK_MS : 0;
  await db
    .prepare(
      `INSERT INTO login_attempts (bucket_key, fail_count, window_start_ms, locked_until_ms)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(bucket_key) DO UPDATE SET
         fail_count = excluded.fail_count,
         window_start_ms = excluded.window_start_ms,
         locked_until_ms = excluded.locked_until_ms`,
    )
    .bind(bucketKey, failCount, windowStart, lockedUntil)
    .run();

  if (lockedUntil > nowMs) {
    const minsLeft = Math.max(1, Math.ceil((lockedUntil - nowMs) / 60000));
    return { locked: true, minsLeft, remaining: 0 };
  }
  return { locked: false, minsLeft: 0, remaining: Math.max(0, RATE_MAX_FAILS - failCount) };
}

async function clearRateFailure(db, bucketKey) {
  await db.prepare('DELETE FROM login_attempts WHERE bucket_key = ?').bind(bucketKey).run();
}

async function getAuthenticatedStaffSession(request, db, tokenSalt, isHttps, nowMs) {
  const rawToken = extractSessionToken(request, isHttps);
  if (!rawToken) {
    return null;
  }
  const sessionHash = await hashSessionToken(rawToken, tokenSalt);
  const row = await db.prepare('SELECT * FROM sessions WHERE session_hash = ?').bind(sessionHash).first();
  if (!row) {
    return null;
  }
  if (Number(row.expires_at_ms) <= nowMs) {
    await db.prepare('DELETE FROM sessions WHERE session_hash = ?').bind(sessionHash).run();
    return null;
  }
  return {
    sessionHash,
    slotId: row.slot_id,
    role: row.role,
    scope: row.scope,
    label: row.label,
    expiresAtMs: Number(row.expires_at_ms),
  };
}

function publicSessionView(session) {
  return {
    slotId: session.slotId,
    role: session.role,
    scope: session.scope,
    label: session.label,
    expiresAtMs: session.expiresAtMs,
  };
}

function isActiveSeatInClass(classConfig, seatNo) {
  if (!classConfig || !Number.isInteger(seatNo) || seatNo < 1 || seatNo > classConfig.maxSeat) {
    return false;
  }
  return !classConfig.skipSeats.includes(seatNo);
}

async function verifySeatGrant(seatGrant, db, grantSecret, classesCache = null) {
  if (typeof seatGrant !== 'string') {
    return { ok: false, seatKey: null };
  }
  const dotIdx = seatGrant.indexOf('.');
  if (dotIdx <= 0) {
    return { ok: false, seatKey: null };
  }
  const seatKey = seatGrant.slice(0, dotIdx).trim().toUpperCase();
  const providedSig = seatGrant.slice(dotIdx + 1).trim().toLowerCase();
  if (!SEAT_KEY_RE.test(seatKey) || !/^[0-9a-f]{64}$/.test(providedSig)) {
    return { ok: false, seatKey: SEAT_KEY_RE.test(seatKey) ? seatKey : null };
  }

  const row = await db
    .prepare('SELECT seat_key, class_id, seat_no, token_hash FROM seat_tokens WHERE seat_key = ?')
    .bind(seatKey)
    .first();
  if (!row) {
    return { ok: false, seatKey };
  }

  const expectedSig = await hmacSha256Hex(`${row.seat_key}:${row.token_hash}`, grantSecret);
  if (!timingSafeEqualStr(providedSig, expectedSig)) {
    return { ok: false, seatKey };
  }

  let classConfig = classesCache ? classesCache[row.class_id] : null;
  if (!classConfig) {
    const classRow = await db.prepare('SELECT * FROM classes WHERE class_id = ?').bind(row.class_id).first();
    classConfig = classRow ? mapClassRow(classRow) : null;
  }
  const seatNo = Number(row.seat_no);
  if (!isActiveSeatInClass(classConfig, seatNo)) {
    return { ok: false, seatKey };
  }

  return {
    ok: true,
    seatKey: row.seat_key,
    classId: row.class_id,
    seatNo,
    grade: classConfig.grade,
  };
}

function normalizeTargetClassesInput(rawTargets) {
  if (rawTargets === 'ALL') {
    return [...CLASS_IDS];
  }
  if (Array.isArray(rawTargets)) {
    const upper = rawTargets.map((c) => String(c ?? '').trim().toUpperCase());
    if (upper.includes('ALL')) {
      return [...CLASS_IDS];
    }
  }
  return rawTargets;
}

function checkTeacherNoticeAuthorization(session, body, existingNotice = null) {
  if (session.role !== 'teacher') {
    return null;
  }
  if (existingNotice && existingNotice.authorScope !== session.scope) {
    return '權限不足：您只可修改由本崗位發佈的事項。';
  }
  const isClassTeacher = CLASS_ID_SET.has(session.scope);
  const isTeamTeacher = TEAM_SCOPE_IDS.has(session.scope);
  if (!isClassTeacher && !isTeamTeacher) {
    return '權限不足：老師崗位範圍無效。';
  }
  if (isClassTeacher) {
    if (body.teamScope !== undefined && String(body.teamScope ?? '').trim() !== '') {
      return '權限不足：班主任只可發佈本班事項，不可指定校隊組別。';
    }
    if (body.targetClasses !== undefined && body.targetClasses !== null) {
      if (!Array.isArray(body.targetClasses) || body.targetClasses.length !== 1) {
        return `權限不足：班主任只可發佈給 ${session.scope} 班，不可跨班發佈。`;
      }
      if (String(body.targetClasses[0] ?? '').trim().toUpperCase() !== session.scope) {
        return `權限不足：班主任只可發佈給 ${session.scope} 班，不可跨班發佈。`;
      }
    }
  } else {
    if (body.teamScope !== undefined && body.teamScope !== null) {
      const reqTeam = String(body.teamScope).trim().toUpperCase();
      if (reqTeam !== '' && reqTeam !== session.scope) {
        return '權限不足：校隊老師只可發佈所屬校隊事項。';
      }
    }
  }
  return null;
}

async function generateUniqueSeatCode(db, tokenSalt) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const code = generateSafeCode(6);
    const hash = await hashAuthCode(code, tokenSalt);
    const exists = await db.prepare('SELECT seat_key FROM seat_tokens WHERE token_hash = ?').bind(hash).first();
    if (!exists) {
      return { code, hash };
    }
  }
  throw new Error('Unable to allocate unique seat code');
}

async function generateUniqueStaffCode(db, tokenSalt, length) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const code = generateSafeCode(length);
    const hash = await hashAuthCode(code, tokenSalt);
    const exists = await db.prepare('SELECT slot_id FROM staff_codes WHERE code_hash = ?').bind(hash).first();
    if (!exists) {
      return { code, hash };
    }
  }
  throw new Error('Unable to allocate unique staff code');
}

function sortStaffSlots(rows) {
  const roleWeight = (row) => {
    if (row.role === 'admin') return 0;
    if (CLASS_ID_SET.has(row.scope)) return 1;
    return 2;
  };
  const classOrder = new Map(CLASS_IDS.map((cid, idx) => [cid, idx]));
  return [...rows].sort((a, b) => {
    const rw = roleWeight(a) - roleWeight(b);
    if (rw !== 0) return rw;
    if (roleWeight(a) === 1) {
      return (classOrder.get(a.scope) ?? 99) - (classOrder.get(b.scope) ?? 99);
    }
    return String(a.slot_id).localeCompare(String(b.slot_id));
  });
}

export async function handleApiRequest(request, env) {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const pathname = url.pathname;
  const isHttps = isHttpsRequest(url);
  const nowMs = typeof env?.now === 'function' ? Math.trunc(Number(env.now())) : Date.now();
  const db = env?.DB;

  if (!db) {
    return jsonResponse({ ok: false, error: '資料庫尚未連線。' }, 500);
  }

  if (method === 'POST' || method === 'PATCH' || method === 'PUT' || method === 'DELETE') {
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) {
      return jsonResponse({ ok: false, error: '跨來源請求已被安全機制拒絕。' }, 403);
    }
    const secFetchSite = request.headers.get('sec-fetch-site');
    if (secFetchSite === 'cross-site') {
      return jsonResponse({ ok: false, error: '跨站請求已被安全機制拒絕。' }, 403);
    }
  }

  const { tokenSalt, grantSecret } = await getSecrets(db, env);

  if (method === 'GET' && pathname === '/api/public') {
    const [settings, classes, scheduleExceptions, noticeRes] = await Promise.all([
      loadSettings(db),
      loadClassesMap(db),
      loadExceptions(db),
      db.prepare('SELECT * FROM notices WHERE archived = 0 ORDER BY created_at_ms DESC').all(),
    ]);
    const notices = (noticeRes.results || []).map(mapNoticeRow);
    return jsonResponse({
      ok: true,
      serverTimeMs: nowMs,
      settings,
      classes,
      scheduleExceptions,
      notices,
    });
  }

  if (method === 'GET' && pathname === '/api/auth/me') {
    const session = await getAuthenticatedStaffSession(request, db, tokenSalt, isHttps, nowMs);
    return jsonResponse({
      ok: true,
      authenticated: Boolean(session),
      session: session ? publicSessionView(session) : null,
    });
  }

  if (method === 'POST' && pathname === '/api/auth/login') {
    const parsed = await readJsonBody(request);
    if (!parsed.ok) {
      return jsonResponse({ ok: false, error: parsed.error }, parsed.status);
    }
    const bucketKey = await getRateBucketKey('staff', request, tokenSalt, env);
    const lock = await checkRateLock(db, bucketKey, nowMs);
    if (lock) {
      return jsonResponse(
        {
          ok: false,
          error: `登入錯誤次數過多，系統已暫時鎖定，請於約 ${lock.minsLeft} 分鐘後再試。`,
          retryAfterMinutes: lock.minsLeft,
        },
        429,
      );
    }

    const normalized = normalizeCodeInput(parsed.data.code);
    if (!normalized) {
      const fail = await recordRateFailure(db, bucketKey, nowMs);
      if (fail.locked) {
        return jsonResponse(
          {
            ok: false,
            error: `登入錯誤次數過多，系統已暫時鎖定，請於約 ${fail.minsLeft} 分鐘後再試。`,
            retryAfterMinutes: fail.minsLeft,
          },
          429,
        );
      }
      return jsonResponse({ ok: false, error: '請輸入教職員或校務處通行碼。' }, 401);
    }

    const codeHash = await hashAuthCode(normalized, tokenSalt);
    const staffRow = await db
      .prepare('SELECT slot_id, role, scope, label FROM staff_codes WHERE code_hash = ?')
      .bind(codeHash)
      .first();

    if (!staffRow) {
      const fail = await recordRateFailure(db, bucketKey, nowMs);
      if (fail.locked) {
        return jsonResponse(
          {
            ok: false,
            error: `登入錯誤次數過多，系統已暫時鎖定，請於約 ${fail.minsLeft} 分鐘後再試。`,
            retryAfterMinutes: fail.minsLeft,
          },
          429,
        );
      }
      return jsonResponse(
        {
          ok: false,
          error: `通行碼不正確，請重新檢查（尚餘 ${fail.remaining} 次嘗試機會）。`,
        },
        401,
      );
    }

    await clearRateFailure(db, bucketKey);
    const rawSessionToken = randomHex(32);
    const sessionHash = await hashSessionToken(rawSessionToken, tokenSalt);
    const ttlMs = staffRow.role === 'admin' ? ADMIN_TTL_MS : TEACHER_TTL_MS;
    const expiresAtMs = nowMs + ttlMs;

    await db
      .prepare(
        `INSERT INTO sessions (session_hash, slot_id, role, scope, label, expires_at_ms, created_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(sessionHash, staffRow.slot_id, staffRow.role, staffRow.scope, staffRow.label, expiresAtMs, nowMs)
      .run();

    await writeAuditLog(db, staffRow.label, 'staff_login', `${staffRow.label} 登入工作台`, nowMs);

    const session = {
      slotId: staffRow.slot_id,
      role: staffRow.role,
      scope: staffRow.scope,
      label: staffRow.label,
      expiresAtMs,
    };

    return jsonResponse(
      { ok: true, session },
      200,
      { 'Set-Cookie': buildSessionCookie(rawSessionToken, ttlMs, isHttps) },
    );
  }

  if (method === 'POST' && pathname === '/api/auth/logout') {
    const rawToken = extractSessionToken(request, isHttps);
    if (rawToken) {
      const sessionHash = await hashSessionToken(rawToken, tokenSalt);
      await db.prepare('DELETE FROM sessions WHERE session_hash = ?').bind(sessionHash).run();
    }
    return jsonResponse({ ok: true }, 200, { 'Set-Cookie': buildClearCookie(isHttps) });
  }

  if (method === 'POST' && pathname === '/api/parent/bind') {
    const parsed = await readJsonBody(request);
    if (!parsed.ok) {
      return jsonResponse({ ok: false, error: parsed.error }, parsed.status);
    }
    const bucketKey = await getRateBucketKey('parent', request, tokenSalt, env);
    const lock = await checkRateLock(db, bucketKey, nowMs);
    if (lock) {
      return jsonResponse(
        {
          ok: false,
          error: `手冊家庭碼輸入錯誤次數過多，請於約 ${lock.minsLeft} 分鐘後再試。`,
          retryAfterMinutes: lock.minsLeft,
        },
        429,
      );
    }

    const normalized = normalizeCodeInput(parsed.data.seatCode);
    if (!normalized || normalized.length < 4) {
      const fail = await recordRateFailure(db, bucketKey, nowMs);
      if (fail.locked) {
        return jsonResponse(
          {
            ok: false,
            error: `手冊家庭碼輸入錯誤次數過多，請於約 ${fail.minsLeft} 分鐘後再試。`,
            retryAfterMinutes: fail.minsLeft,
          },
          429,
        );
      }
      return jsonResponse({ ok: false, error: '請輸入 6 位手冊家庭碼。' }, 401);
    }

    const tokenHash = await hashAuthCode(normalized, tokenSalt);
    const row = await db
      .prepare('SELECT seat_key, class_id, seat_no, token_hash FROM seat_tokens WHERE token_hash = ?')
      .bind(tokenHash)
      .first();

    if (!row) {
      const fail = await recordRateFailure(db, bucketKey, nowMs);
      if (fail.locked) {
        return jsonResponse(
          {
            ok: false,
            error: `手冊家庭碼輸入錯誤次數過多，請於約 ${fail.minsLeft} 分鐘後再試。`,
            retryAfterMinutes: fail.minsLeft,
          },
          429,
        );
      }
      return jsonResponse(
        {
          ok: false,
          error: `找不到此手冊家庭碼，請核對手冊內 6 位代碼（尚餘 ${fail.remaining} 次機會）。`,
        },
        401,
      );
    }

    const classRow = await db.prepare('SELECT * FROM classes WHERE class_id = ?').bind(row.class_id).first();
    const classConfig = classRow ? mapClassRow(classRow) : null;
    const seatNo = Number(row.seat_no);
    if (!isActiveSeatInClass(classConfig, seatNo)) {
      return jsonResponse(
        { ok: false, error: '此學號目前為空號或已停用，如有疑問請聯絡班主任或校務處。' },
        403,
      );
    }

    await clearRateFailure(db, bucketKey);
    const seatGrant = await signSeatGrant(row.seat_key, row.token_hash, grantSecret);
    return jsonResponse({
      ok: true,
      seat: {
        seatKey: row.seat_key,
        classId: row.class_id,
        seatNo,
        grade: classConfig.grade,
        seatGrant,
      },
    });
  }

  if (method === 'POST' && pathname === '/api/parent/my-replies') {
    const parsed = await readJsonBody(request);
    if (!parsed.ok) {
      return jsonResponse({ ok: false, error: parsed.error }, parsed.status);
    }
    const grants = parsed.data.seatGrants;
    if (!Array.isArray(grants)) {
      return jsonResponse({ ok: false, error: 'seatGrants 必須為陣列。' }, 400);
    }
    if (grants.length > 5) {
      return jsonResponse({ ok: false, error: '單一裝置最多只可同時查詢 5 名子女學號。' }, 400);
    }

    const classesMap = await loadClassesMap(db);
    const validSet = new Set();
    const invalidatedSet = new Set();
    const repliesBySeat = {};

    for (const grant of grants) {
      const verified = await verifySeatGrant(grant, db, grantSecret, classesMap);
      if (verified.ok) {
        validSet.add(verified.seatKey);
        repliesBySeat[verified.seatKey] = {};
      } else if (verified.seatKey) {
        invalidatedSet.add(verified.seatKey);
      }
    }

    const validSeatKeys = [...validSet];
    const invalidatedSeatKeys = [...invalidatedSet].filter((k) => !validSet.has(k));

    if (validSeatKeys.length > 0) {
      const placeholders = validSeatKeys.map(() => '?').join(', ');
      const replyRes = await db
        .prepare(`SELECT * FROM replies WHERE seat_key IN (${placeholders})`)
        .bind(...validSeatKeys)
        .all();
      for (const row of replyRes.results || []) {
        const rec = mapReplyRow(row);
        if (repliesBySeat[rec.seatKey]) {
          repliesBySeat[rec.seatKey][rec.noticeId] = rec;
        }
      }
    }

    return jsonResponse({
      ok: true,
      serverTimeMs: nowMs,
      validSeatKeys,
      invalidatedSeatKeys,
      repliesBySeat,
    });
  }

  if (method === 'POST' && pathname === '/api/parent/reply') {
    const parsed = await readJsonBody(request);
    if (!parsed.ok) {
      return jsonResponse({ ok: false, error: parsed.error }, parsed.status);
    }

    const { seatGrant, noticeId, optionIndex } = parsed.data;
    const verified = await verifySeatGrant(seatGrant, db, grantSecret);
    if (!verified.ok) {
      return jsonResponse(
        {
          ok: false,
          invalidated: true,
          seatKey: verified.seatKey,
          error: '手冊家庭碼已失效或已被校方重設，請重新輸入新手冊碼。',
        },
        401,
      );
    }

    const cleanNoticeId = typeof noticeId === 'string' ? noticeId.trim() : '';
    if (!cleanNoticeId) {
      return jsonResponse({ ok: false, error: '請指定要簽署的通告編號。' }, 400);
    }

    const noticeRow = await db.prepare('SELECT * FROM notices WHERE id = ?').bind(cleanNoticeId).first();
    if (!noticeRow) {
      return jsonResponse({ ok: false, error: '找不到此通告或通告已被移除。' }, 404);
    }
    const notice = mapNoticeRow(noticeRow);

    if (notice.archived) {
      return jsonResponse({ ok: false, error: '此通告已封存，無法提交或更改回條。' }, 400);
    }
    if (!notice.hasReply) {
      return jsonResponse({ ok: false, error: '此通告無須簽署回條。' }, 400);
    }
    if (!notice.targetClasses.includes(verified.classId)) {
      return jsonResponse({ ok: false, error: `此通告不適用於 ${verified.classId} 班。` }, 403);
    }
    if (notice.deadlineMs <= 0 || nowMs > notice.deadlineMs) {
      return jsonResponse(
        {
          ok: false,
          error: '此通告已過網上回條截止時間，系統已自動鎖定；如有需要請致電校務處 2776 8453。',
        },
        400,
      );
    }

    const optIdx = Number(optionIndex);
    if (!Number.isInteger(optIdx) || optIdx < 0 || optIdx >= notice.options.length) {
      return jsonResponse({ ok: false, error: '請選擇有效的回條選項。' }, 400);
    }

    await db
      .prepare(
        `INSERT INTO replies (notice_id, seat_key, class_id, seat_no, option_index, edit_count, updated_at_ms)
         VALUES (?, ?, ?, ?, ?, 1, ?)
         ON CONFLICT(notice_id, seat_key) DO UPDATE SET
           option_index = excluded.option_index,
           edit_count = replies.edit_count + 1,
           updated_at_ms = excluded.updated_at_ms`,
      )
      .bind(notice.id, verified.seatKey, verified.classId, verified.seatNo, optIdx, nowMs)
      .run();

    const savedRow = await db
      .prepare('SELECT * FROM replies WHERE notice_id = ? AND seat_key = ?')
      .bind(notice.id, verified.seatKey)
      .first();

    return jsonResponse({
      ok: true,
      serverTimeMs: nowMs,
      record: mapReplyRow(savedRow),
    });
  }

  if (pathname.startsWith('/api/staff/') || pathname.startsWith('/api/admin/')) {
    const session = await getAuthenticatedStaffSession(request, db, tokenSalt, isHttps, nowMs);
    if (!session) {
      return jsonResponse({ ok: false, error: '請先登入教職員或校務處工作台。' }, 401);
    }

    if (method === 'GET' && pathname === '/api/staff/dashboard') {
      const requestedClass = (url.searchParams.get('classId') || '').trim().toUpperCase();
      const [settings, allClasses, allExceptions, allNoticeRes] = await Promise.all([
        loadSettings(db),
        loadClassesMap(db),
        loadExceptions(db),
        db.prepare('SELECT * FROM notices ORDER BY created_at_ms DESC').all(),
      ]);
      const allNotices = (allNoticeRes.results || []).map(mapNoticeRow);

      if (session.role === 'teacher') {
        const isClassTeacher = CLASS_ID_SET.has(session.scope);
        const isTeamTeacher = TEAM_SCOPE_IDS.has(session.scope);

        if (isClassTeacher && requestedClass && requestedClass !== session.scope) {
          return jsonResponse(
            { ok: false, error: `權限不足：${session.scope} 班主任不可查閱 ${requestedClass} 班資料。` },
            403,
          );
        }

        if (isClassTeacher) {
          const scope = session.scope;
          const classes = allClasses[scope] ? { [scope]: allClasses[scope] } : {};
          const scheduleExceptions = allExceptions.filter(
            (ex) => ex.targetClasses.includes('ALL') || ex.targetClasses.includes(scope),
          );
          const notices = allNotices.filter(
            (n) =>
              n.authorScope === scope ||
              (!n.archived && n.targetClasses.includes(scope)) ||
              (n.archived && n.targetClasses.includes(scope) && n.hasReply),
          );
          const replyRes = await db
            .prepare('SELECT * FROM replies WHERE class_id = ?')
            .bind(scope)
            .all();
          const replies = (replyRes.results || []).map(mapReplyRow);

          return jsonResponse({
            ok: true,
            serverTimeMs: nowMs,
            staffSession: publicSessionView(session),
            settings,
            classes,
            scheduleExceptions,
            notices,
            replies,
          });
        }

        if (isTeamTeacher) {
          const scope = session.scope;
          const notices = allNotices.filter((n) => n.teamScope === scope || n.authorScope === scope);
          const noticeIds = notices.map((n) => n.id);
          let replies = [];
          if (noticeIds.length > 0) {
            const placeholders = noticeIds.map(() => '?').join(', ');
            const replyRes = await db
              .prepare(`SELECT * FROM replies WHERE notice_id IN (${placeholders})`)
              .bind(...noticeIds)
              .all();
            replies = (replyRes.results || []).map(mapReplyRow);
          }

          return jsonResponse({
            ok: true,
            serverTimeMs: nowMs,
            staffSession: publicSessionView(session),
            settings,
            classes: allClasses,
            scheduleExceptions: allExceptions,
            notices,
            replies,
          });
        }

        return jsonResponse({ ok: false, error: '權限不足。' }, 403);
      }

      const [replyRes, staffRes, auditRes] = await Promise.all([
        db.prepare('SELECT * FROM replies').all(),
        db.prepare('SELECT slot_id, role, scope, label, updated_at_ms FROM staff_codes').all(),
        db.prepare('SELECT id, actor_label, action, detail, created_at_ms FROM audit_logs ORDER BY id DESC LIMIT 50').all(),
      ]);

      const replies = (replyRes.results || []).map(mapReplyRow);
      const staffSlots = sortStaffSlots(staffRes.results || []).map((r) => ({
        slotId: r.slot_id,
        role: r.role,
        scope: r.scope,
        label: r.label,
        updatedAtMs: Number(r.updated_at_ms),
      }));
      const auditLogs = (auditRes.results || []).map((r) => ({
        id: Number(r.id),
        actorLabel: r.actor_label,
        action: r.action,
        detail: r.detail,
        createdAtMs: Number(r.created_at_ms),
      }));

      return jsonResponse({
        ok: true,
        serverTimeMs: nowMs,
        staffSession: publicSessionView(session),
        settings,
        classes: allClasses,
        scheduleExceptions: allExceptions,
        notices: allNotices,
        replies,
        staffSlots,
        auditLogs,
      });
    }

    if (method === 'POST' && pathname === '/api/staff/notices') {
      const parsed = await readJsonBody(request);
      if (!parsed.ok) {
        return jsonResponse({ ok: false, error: parsed.error }, parsed.status);
      }

      const body = { ...parsed.data };
      const authErr = checkTeacherNoticeAuthorization(session, body, null);
      if (authErr) {
        return jsonResponse({ ok: false, error: authErr }, 403);
      }

      if (body.targetClasses !== undefined) {
        body.targetClasses = normalizeTargetClassesInput(body.targetClasses);
      }
      if (!body.id) {
        body.id = `N-${nowMs}-${randomHex(4)}`;
      }

      const validated = validateNoticePayload(body, {
        actorRole: session.role,
        actorScope: session.scope,
        actorLabel: session.label,
        existingNotice: null,
        existingReplyCount: 0,
        nowMs,
      });

      if (!validated.ok) {
        return jsonResponse({ ok: false, error: validated.error }, 400);
      }

      const n = validated.notice;
      await db
        .prepare(
          `INSERT INTO notices (
            id, title, target_classes_json, team_scope, author_label, author_scope,
            category, body_text, pdf_url, has_reply, reply_mode, options_json,
            deadline_ms, archived, created_at_ms, updated_at_ms
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          n.id,
          n.title,
          JSON.stringify(n.targetClasses),
          n.teamScope,
          n.authorLabel,
          n.authorScope,
          n.category,
          n.bodyText,
          n.pdfUrl,
          n.hasReply ? 1 : 0,
          n.replyMode,
          JSON.stringify(n.options),
          n.deadlineMs,
          n.archived ? 1 : 0,
          n.createdAtMs,
          n.updatedAtMs,
        )
        .run();

      await writeAuditLog(db, session.label, 'notice_create', `發佈「${n.title}」(${n.id})`, nowMs);
      return jsonResponse({ ok: true, notice: n }, 201);
    }

    const noticeMatch = /^\/api\/staff\/notices\/([^/]+)$/.exec(pathname);
    if (noticeMatch) {
      let noticeId;
      try {
        noticeId = decodeURIComponent(noticeMatch[1]);
      } catch {
        return jsonResponse({ ok: false, error: '通告編號無效。' }, 400);
      }

      const existingRow = await db.prepare('SELECT * FROM notices WHERE id = ?').bind(noticeId).first();
      if (!existingRow) {
        return jsonResponse({ ok: false, error: '找不到指定通告。' }, 404);
      }
      const existingNotice = mapNoticeRow(existingRow);

      if (method === 'PATCH') {
        const parsed = await readJsonBody(request);
        if (!parsed.ok) {
          return jsonResponse({ ok: false, error: parsed.error }, parsed.status);
        }
        const body = { ...parsed.data };
        const authErr = checkTeacherNoticeAuthorization(session, body, existingNotice);
        if (authErr) {
          return jsonResponse({ ok: false, error: authErr }, 403);
        }
        if (body.targetClasses !== undefined) {
          body.targetClasses = normalizeTargetClassesInput(body.targetClasses);
        }

        const countRow = await db
          .prepare('SELECT COUNT(*) AS cnt FROM replies WHERE notice_id = ?')
          .bind(noticeId)
          .first();
        const existingReplyCount = Number(countRow?.cnt || 0);

        const validated = validateNoticePayload(body, {
          actorRole: session.role,
          actorScope: session.scope,
          actorLabel: session.label,
          existingNotice,
          existingReplyCount,
          nowMs,
        });

        if (!validated.ok) {
          return jsonResponse({ ok: false, error: validated.error }, 400);
        }

        const n = validated.notice;
        await db
          .prepare(
            `UPDATE notices SET
              title = ?, target_classes_json = ?, team_scope = ?, category = ?,
              body_text = ?, pdf_url = ?, has_reply = ?, reply_mode = ?,
              options_json = ?, deadline_ms = ?, archived = ?, updated_at_ms = ?
             WHERE id = ?`,
          )
          .bind(
            n.title,
            JSON.stringify(n.targetClasses),
            n.teamScope,
            n.category,
            n.bodyText,
            n.pdfUrl,
            n.hasReply ? 1 : 0,
            n.replyMode,
            JSON.stringify(n.options),
            n.deadlineMs,
            n.archived ? 1 : 0,
            n.updatedAtMs,
            n.id,
          )
          .run();

        await writeAuditLog(
          db,
          session.label,
          'notice_update',
          `修改「${n.title}」(${n.id}，封存=${n.archived ? '是' : '否'})`,
          nowMs,
        );
        return jsonResponse({ ok: true, notice: n });
      }

      if (method === 'DELETE') {
        const countRow = await db
          .prepare('SELECT COUNT(*) AS cnt FROM replies WHERE notice_id = ?')
          .bind(noticeId)
          .first();
        const replyCount = Number(countRow?.cnt || 0);

        if (session.role === 'teacher') {
          if (existingNotice.authorScope !== session.scope) {
            return jsonResponse({ ok: false, error: '權限不足：您只可刪除由本崗位發佈的事項。' }, 403);
          }
          if (replyCount > 0) {
            return jsonResponse(
              {
                ok: false,
                error: `此事項已有 ${replyCount} 份家長回條，班主任不可刪除，請改用「封存」以保留紀錄。`,
              },
              403,
            );
          }
        }

        await db.batch([
          db.prepare('DELETE FROM replies WHERE notice_id = ?').bind(noticeId),
          db.prepare('DELETE FROM notices WHERE id = ?').bind(noticeId),
        ]);

        await writeAuditLog(
          db,
          session.label,
          'notice_delete',
          `刪除「${existingNotice.title}」(${noticeId}，同時清除 ${replyCount} 份回條)`,
          nowMs,
        );
        return jsonResponse({ ok: true, deletedId: noticeId, deletedReplies: replyCount });
      }
    }

    if (method === 'POST' && pathname === '/api/staff/exceptions') {
      if (session.role !== 'admin') {
        return jsonResponse({ ok: false, error: '只限校務處管理員設定特別放學及衣著日。' }, 403);
      }
      const parsed = await readJsonBody(request);
      if (!parsed.ok) {
        return jsonResponse({ ok: false, error: parsed.error }, parsed.status);
      }

      const body = {
        ...parsed.data,
        targetClasses: normalizeTargetClassesInput(parsed.data.targetClasses),
        updatedAtMs: nowMs,
      };
      const validated = validateExceptionPayload(body);
      if (!validated.ok) {
        return jsonResponse({ ok: false, error: validated.error }, 400);
      }

      const ex = validated.exception;
      const targetsJson = JSON.stringify(ex.targetClasses);

      await db.batch([
        db
          .prepare('DELETE FROM schedule_exceptions WHERE date_str = ? AND target_classes_json = ? AND id != ?')
          .bind(ex.dateStr, targetsJson, ex.id),
        db
          .prepare(
            `INSERT INTO schedule_exceptions (id, date_str, target_classes_json, dismissal_time, uniform, note, updated_at_ms)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               date_str = excluded.date_str,
               target_classes_json = excluded.target_classes_json,
               dismissal_time = excluded.dismissal_time,
               uniform = excluded.uniform,
               note = excluded.note,
               updated_at_ms = excluded.updated_at_ms`,
          )
          .bind(ex.id, ex.dateStr, targetsJson, ex.dismissalTime, ex.uniform, ex.note, ex.updatedAtMs),
      ]);

      await writeAuditLog(
        db,
        session.label,
        'exception_upsert',
        `更新特別日 ${ex.dateStr}（${ex.dismissalTime}／${ex.uniform}）`,
        nowMs,
      );
      return jsonResponse({ ok: true, exception: ex });
    }

    const exMatch = /^\/api\/staff\/exceptions\/([^/]+)$/.exec(pathname);
    if (exMatch && method === 'DELETE') {
      if (session.role !== 'admin') {
        return jsonResponse({ ok: false, error: '只限校務處管理員刪除特別日安排。' }, 403);
      }
      let exId;
      try {
        exId = decodeURIComponent(exMatch[1]);
      } catch {
        return jsonResponse({ ok: false, error: '特別日編號無效。' }, 400);
      }
      await db.prepare('DELETE FROM schedule_exceptions WHERE id = ?').bind(exId).run();
      await writeAuditLog(db, session.label, 'exception_delete', `刪除特別日安排 (${exId})`, nowMs);
      return jsonResponse({ ok: true, deletedId: exId });
    }

    if (method === 'PATCH' && pathname === '/api/staff/settings') {
      if (session.role !== 'admin') {
        return jsonResponse({ ok: false, error: '只限校務處管理員修改學校設定。' }, 403);
      }
      const parsed = await readJsonBody(request);
      if (!parsed.ok) {
        return jsonResponse({ ok: false, error: parsed.error }, parsed.status);
      }

      const current = await loadSettings(db);
      const body = parsed.data;
      const showLogo = body.showLogo === undefined ? current.showLogo : Boolean(body.showLogo);
      const showDemoBadge = body.showDemoBadge === undefined ? current.showDemoBadge : Boolean(body.showDemoBadge);
      const nextSchedule = { ...current.regularSchedule };

      if (body.regularSchedule && typeof body.regularSchedule === 'object') {
        const allowedKeys = [
          'monToThu',
          'friday',
          'monToThuDismissal',
          'fridayDismissal',
          'weekendLabel',
          'uniformNote',
          'defaultNote',
        ];
        for (const key of allowedKeys) {
          if (body.regularSchedule[key] !== undefined) {
            const val = String(body.regularSchedule[key] ?? '').trim();
            if (!val || val.length > 120) {
              return jsonResponse({ ok: false, error: '常規時間及校服文字須為 1 至 120 字。' }, 400);
            }
            if (hasExternalLink(val)) {
              return jsonResponse({ ok: false, error: '設定文字不可包含外部網址或連結。' }, 400);
            }
            nextSchedule[key] = val;
          }
        }
      }

      await db
        .prepare(
          `INSERT INTO school_settings (id, show_logo, show_demo_badge, regular_schedule_json, updated_at_ms)
           VALUES (1, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             show_logo = excluded.show_logo,
             show_demo_badge = excluded.show_demo_badge,
             regular_schedule_json = excluded.regular_schedule_json,
             updated_at_ms = excluded.updated_at_ms`,
        )
        .bind(showLogo ? 1 : 0, showDemoBadge ? 1 : 0, JSON.stringify(nextSchedule), nowMs)
        .run();

      await writeAuditLog(db, session.label, 'settings_update', '更新學校基本設定及常規時間表', nowMs);
      return jsonResponse({
        ok: true,
        settings: {
          showLogo,
          showDemoBadge,
          regularSchedule: nextSchedule,
          updatedAtMs: nowMs,
        },
      });
    }

    const classMatch = /^\/api\/staff\/classes\/([^/]+)$/.exec(pathname);
    if (classMatch && method === 'PATCH') {
      if (session.role !== 'admin') {
        return jsonResponse({ ok: false, error: '只限校務處管理員修改班級尾號與空號設定。' }, 403);
      }
      let classId;
      try {
        classId = decodeURIComponent(classMatch[1]).trim().toUpperCase();
      } catch {
        return jsonResponse({ ok: false, error: '無效的班別代碼。' }, 400);
      }
      if (!CLASS_ID_SET.has(classId)) {
        return jsonResponse({ ok: false, error: '無效的班別代碼。' }, 400);
      }

      const parsed = await readJsonBody(request);
      if (!parsed.ok) {
        return jsonResponse({ ok: false, error: parsed.error }, parsed.status);
      }

      const existingRow = await db.prepare('SELECT * FROM classes WHERE class_id = ?').bind(classId).first();
      const current = existingRow
        ? mapClassRow(existingRow)
        : { classId, grade: classIdToGrade(classId), maxSeat: 26, skipSeats: [], updatedAtMs: nowMs };

      const maxSeat = parsed.data.maxSeat === undefined ? current.maxSeat : Number(parsed.data.maxSeat);
      if (!Number.isInteger(maxSeat) || maxSeat < 1 || maxSeat > 60) {
        return jsonResponse({ ok: false, error: '班級學號尾號須為 1 至 60 之整數。' }, 400);
      }

      let skipSeats = current.skipSeats;
      if (parsed.data.skipSeats !== undefined) {
        if (!Array.isArray(parsed.data.skipSeats)) {
          return jsonResponse({ ok: false, error: '空號清單格式無效。' }, 400);
        }
        const cleaned = [];
        for (const item of parsed.data.skipSeats) {
          const n = Number(item);
          if (!Number.isInteger(n) || n < 1 || n > maxSeat) {
            return jsonResponse({ ok: false, error: `空號必須為 1 至 ${maxSeat} 之整數。` }, 400);
          }
          cleaned.push(n);
        }
        skipSeats = [...new Set(cleaned)].sort((a, b) => a - b);
      } else {
        skipSeats = skipSeats.filter((n) => n <= maxSeat);
      }

      const nextConfig = {
        classId,
        grade: classIdToGrade(classId),
        maxSeat,
        skipSeats,
        updatedAtMs: nowMs,
      };
      if (getActiveSeats(nextConfig).length === 0) {
        return jsonResponse({ ok: false, error: '每班至少須保留 1 個有效學號。' }, 400);
      }

      await db
        .prepare(
          `INSERT INTO classes (class_id, grade, max_seat, skip_seats_json, updated_at_ms)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(class_id) DO UPDATE SET
             max_seat = excluded.max_seat,
             skip_seats_json = excluded.skip_seats_json,
             updated_at_ms = excluded.updated_at_ms`,
        )
        .bind(classId, nextConfig.grade, maxSeat, JSON.stringify(skipSeats), nowMs)
        .run();

      const existingTokens = (
        await db.prepare('SELECT seat_no FROM seat_tokens WHERE class_id = ?').bind(classId).all()
      ).results || [];
      const existingSeatNos = new Set(existingTokens.map((r) => Number(r.seat_no)));
      let createdSeatsCount = 0;

      for (let seatNo = 1; seatNo <= maxSeat; seatNo += 1) {
        if (!existingSeatNos.has(seatNo)) {
          const seatKey = formatSeatKey(classId, seatNo);
          const { hash } = await generateUniqueSeatCode(db, tokenSalt);
          await db
            .prepare(
              `INSERT OR IGNORE INTO seat_tokens (seat_key, class_id, seat_no, token_hash, updated_at_ms)
               VALUES (?, ?, ?, ?, ?)`,
            )
            .bind(seatKey, classId, seatNo, hash, nowMs)
            .run();
          createdSeatsCount += 1;
        }
      }

      await writeAuditLog(
        db,
        session.label,
        'class_config_update',
        `更新 ${classId} 班設定（尾號=${maxSeat}，空號=${skipSeats.join(',') || '無'}）`,
        nowMs,
      );
      return jsonResponse({ ok: true, classConfig: nextConfig, createdSeatsCount });
    }

    if (method === 'POST' && pathname === '/api/staff/seats/reset') {
      const parsed = await readJsonBody(request);
      if (!parsed.ok) {
        return jsonResponse({ ok: false, error: parsed.error }, parsed.status);
      }

      const classId = String(parsed.data.classId ?? '').trim().toUpperCase();
      const seatNo = Number(parsed.data.seatNo);
      if (!CLASS_ID_SET.has(classId) || !Number.isInteger(seatNo) || seatNo < 1) {
        return jsonResponse({ ok: false, error: '請提供有效的班別及學號。' }, 400);
      }
      if (session.role !== 'admin' && !(session.role === 'teacher' && session.scope === classId)) {
        return jsonResponse({ ok: false, error: `權限不足：不可重設 ${classId} 班學號手冊碼。` }, 403);
      }

      const classRow = await db.prepare('SELECT * FROM classes WHERE class_id = ?').bind(classId).first();
      const classConfig = classRow ? mapClassRow(classRow) : null;
      if (!isActiveSeatInClass(classConfig, seatNo)) {
        return jsonResponse({ ok: false, error: '該學號為空號或超出班級尾號，無法重設手冊碼。' }, 400);
      }

      const seatKey = formatSeatKey(classId, seatNo);
      const { code, hash } = await generateUniqueSeatCode(db, tokenSalt);
      await db
        .prepare(
          `INSERT INTO seat_tokens (seat_key, class_id, seat_no, token_hash, updated_at_ms)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(seat_key) DO UPDATE SET
             token_hash = excluded.token_hash,
             updated_at_ms = excluded.updated_at_ms`,
        )
        .bind(seatKey, classId, seatNo, hash, nowMs)
        .run();

      await writeAuditLog(db, session.label, 'seat_code_reset', `重設 ${seatKey} 手冊家庭碼（舊碼即時作廢）`, nowMs);
      return jsonResponse({ ok: true, seatKey, classId, seatNo, newCode: code });
    }

    if (method === 'POST' && pathname === '/api/staff/seats/batch-generate') {
      const parsed = await readJsonBody(request);
      if (!parsed.ok) {
        return jsonResponse({ ok: false, error: parsed.error }, parsed.status);
      }

      const classId = String(parsed.data.classId ?? '').trim().toUpperCase();
      if (!CLASS_ID_SET.has(classId)) {
        return jsonResponse({ ok: false, error: '請選擇有效的班別。' }, 400);
      }
      if (session.role !== 'admin' && !(session.role === 'teacher' && session.scope === classId)) {
        return jsonResponse({ ok: false, error: `權限不足：不可重新產生 ${classId} 班手冊碼。` }, 403);
      }

      const classRow = await db.prepare('SELECT * FROM classes WHERE class_id = ?').bind(classId).first();
      const classConfig = classRow ? mapClassRow(classRow) : null;
      if (!classConfig) {
        return jsonResponse({ ok: false, error: '找不到班級設定。' }, 404);
      }

      const activeSeats = getActiveSeats(classConfig);
      const slips = [];
      const usedHashes = new Set();
      const stmts = [];

      for (const seatNo of activeSeats) {
        const seatKey = formatSeatKey(classId, seatNo);
        let generated = null;
        for (let tries = 0; tries < 20; tries += 1) {
          const candidate = await generateUniqueSeatCode(db, tokenSalt);
          if (!usedHashes.has(candidate.hash)) {
            usedHashes.add(candidate.hash);
            generated = candidate;
            break;
          }
        }
        if (!generated) {
          throw new Error('Unable to allocate unique seat code');
        }
        slips.push({ seatKey, seatNo, code: generated.code });
        stmts.push(
          db
            .prepare(
              `INSERT INTO seat_tokens (seat_key, class_id, seat_no, token_hash, updated_at_ms)
               VALUES (?, ?, ?, ?, ?)
               ON CONFLICT(seat_key) DO UPDATE SET
                 token_hash = excluded.token_hash,
                 updated_at_ms = excluded.updated_at_ms`,
            )
            .bind(seatKey, classId, seatNo, generated.hash, nowMs),
        );
      }

      if (stmts.length > 0) {
        await db.batch(stmts);
      }

      await writeAuditLog(
        db,
        session.label,
        'seat_code_batch_generate',
        `重新產生 ${classId} 班全部 ${slips.length} 個有效學號手冊碼`,
        nowMs,
      );
      return jsonResponse({ ok: true, classId, slips });
    }

    if (method === 'POST' && pathname === '/api/staff/codes/reset') {
      if (session.role !== 'admin') {
        return jsonResponse({ ok: false, error: '只限校務處管理員重設教職員通行碼。' }, 403);
      }
      const parsed = await readJsonBody(request);
      if (!parsed.ok) {
        return jsonResponse({ ok: false, error: parsed.error }, parsed.status);
      }

      const slotId = String(parsed.data.slotId ?? '').trim();
      if (!slotId) {
        return jsonResponse({ ok: false, error: '請指定要重設的崗位編號。' }, 400);
      }

      const slotRow = await db
        .prepare('SELECT slot_id, role, scope, label FROM staff_codes WHERE slot_id = ?')
        .bind(slotId)
        .first();
      if (!slotRow) {
        return jsonResponse({ ok: false, error: '找不到指定的教職員崗位。' }, 404);
      }

      const codeLength = slotRow.role === 'admin' ? 12 : 9;
      const { code, hash } = await generateUniqueStaffCode(db, tokenSalt, codeLength);

      await db.batch([
        db
          .prepare('UPDATE staff_codes SET code_hash = ?, updated_at_ms = ? WHERE slot_id = ?')
          .bind(hash, nowMs, slotId),
        db.prepare('DELETE FROM sessions WHERE slot_id = ?').bind(slotId),
      ]);

      await writeAuditLog(
        db,
        session.label,
        'staff_code_reset',
        `重設「${slotRow.label}」(${slotId}) 通行碼並即時登出舊裝置`,
        nowMs,
      );

      const extraHeaders = slotRow.slot_id === session.slotId
        ? { 'Set-Cookie': buildClearCookie(isHttps) }
        : {};

      return jsonResponse(
        {
          ok: true,
          slotId: slotRow.slot_id,
          role: slotRow.role,
          scope: slotRow.scope,
          label: slotRow.label,
          newCode: code,
        },
        200,
        extraHeaders,
      );
    }

    if (method === 'GET' && pathname === '/api/admin/backup') {
      if (session.role !== 'admin') {
        return jsonResponse({ ok: false, error: '只限校務處管理員下載完整備份。' }, 403);
      }

      const [settings, classes, scheduleExceptions, noticeRes, replyRes, auditRes] = await Promise.all([
        loadSettings(db),
        loadClassesMap(db),
        loadExceptions(db),
        db.prepare('SELECT * FROM notices ORDER BY created_at_ms DESC').all(),
        db.prepare('SELECT * FROM replies ORDER BY notice_id ASC, class_id ASC, seat_no ASC').all(),
        db.prepare('SELECT id, actor_label, action, detail, created_at_ms FROM audit_logs ORDER BY id DESC').all(),
      ]);

      return jsonResponse({
        ok: true,
        version: 2,
        exportedAtMs: nowMs,
        settings,
        classes,
        scheduleExceptions,
        notices: (noticeRes.results || []).map(mapNoticeRow),
        replies: (replyRes.results || []).map(mapReplyRow),
        auditLogs: (auditRes.results || []).map((r) => ({
          id: Number(r.id),
          actorLabel: r.actor_label,
          action: r.action,
          detail: r.detail,
          createdAtMs: Number(r.created_at_ms),
        })),
      });
    }

    if (method === 'POST' && pathname === '/api/admin/wipe') {
      if (session.role !== 'admin') {
        return jsonResponse({ ok: false, error: '只限校務處管理員執行復常清空操作。' }, 403);
      }
      const parsed = await readJsonBody(request);
      if (!parsed.ok) {
        return jsonResponse({ ok: false, error: parsed.error }, parsed.status);
      }

      const confirmNormalized = normalizeCodeInput(parsed.data.confirmCode);
      if (!confirmNormalized) {
        return jsonResponse({ ok: false, error: '請再次輸入您的校務處管理碼以確認清空。' }, 400);
      }

      const adminRow = await db
        .prepare('SELECT code_hash FROM staff_codes WHERE slot_id = ?')
        .bind(session.slotId)
        .first();
      const confirmHash = await hashAuthCode(confirmNormalized, tokenSalt);
      if (!adminRow || !timingSafeEqualStr(confirmHash, adminRow.code_hash)) {
        return jsonResponse({ ok: false, error: '管理碼核對不符，已中止清空所有雲端紀錄。' }, 403);
      }

      await db.batch([
        db.prepare('DELETE FROM replies'),
        db.prepare('DELETE FROM notices'),
        db.prepare('DELETE FROM schedule_exceptions'),
        db.prepare('DELETE FROM audit_logs'),
      ]);

      const [cNotices, cReplies, cExceptions, cAudit] = await Promise.all([
        db.prepare('SELECT COUNT(*) AS cnt FROM notices').first(),
        db.prepare('SELECT COUNT(*) AS cnt FROM replies').first(),
        db.prepare('SELECT COUNT(*) AS cnt FROM schedule_exceptions').first(),
        db.prepare('SELECT COUNT(*) AS cnt FROM audit_logs').first(),
      ]);

      return jsonResponse({
        ok: true,
        serverTimeMs: nowMs,
        verification: {
          remainingNotices: Number(cNotices?.cnt || 0),
          remainingReplies: Number(cReplies?.cnt || 0),
          remainingExceptions: Number(cExceptions?.cnt || 0),
          remainingAuditLogs: Number(cAudit?.cnt || 0),
        },
      });
    }
  }

  return jsonResponse({ ok: false, error: '找不到指定的 API 路徑。' }, 404);
}

export default {
  async fetch(request, env, _ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      return handleApiRequest(request, env);
    }
    if (env?.ASSETS && typeof env.ASSETS.fetch === 'function') {
      const assetResponse = await env.ASSETS.fetch(request);
      return withSecurityHeaders(assetResponse, url.pathname);
    }
    return new Response('Not Found', {
      status: 404,
      headers: { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' },
    });
  },
};
