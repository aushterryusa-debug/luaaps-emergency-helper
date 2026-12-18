import fs from 'node:fs/promises';
import fssync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  CLASS_IDS,
  TEAM_SCOPES,
  DEFAULT_REGULAR_SCHEDULE,
  formatSeatKey,
  getActiveSeats,
} from '../dist/domain.js';
import { generateSafeCode, hashAuthCode, randomHex } from '../src/worker.js';
import { formatDemoCodesText, generateSeedBundle } from './seed-d1.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DEMO_CODES_PATH = path.join(ROOT_DIR, 'DEMO-CODES.local.txt');
const PROJECT_ID = 'elebuddy-tutor';
const PREFIX = 'luaaps_bcp_';
const CHUNK_SIZE = 400;

const COLLECTION_SUFFIXES = [
  'app_secrets',
  'school_settings',
  'classes',
  'staff_codes',
  'seat_tokens',
  'notices',
  'replies',
  'schedule_exceptions',
  'sessions',
  'login_attempts',
  'audit_logs',
];

function allocateUniqueCode(length, usedSet) {
  for (let i = 0; i < 100; i += 1) {
    const code = generateSafeCode(length);
    if (!usedSet.has(code)) {
      usedSet.add(code);
      return code;
    }
  }
  throw new Error('Failed to generate unique code');
}

export async function generateCleanProductionBundle(nowMs = Date.now()) {
  const baseMs = Math.trunc(Number(nowMs));
  const tokenSalt = randomHex(16);
  const grantSecret = randomHex(32);
  const usedStaffCodes = new Set();
  const usedSeatCodes = new Set();

  const classes = CLASS_IDS.map((cid) => ({
    classId: cid,
    grade: Number(cid[0]),
    maxSeat: 30,
    skipSeats: [],
  }));

  const staffSlots = [
    { slotId: 'ADMIN_A', role: 'admin', scope: 'OFFICE', label: '校務處 A', len: 12 },
    { slotId: 'ADMIN_B', role: 'admin', scope: 'OFFICE', label: '校務處 B', len: 12 },
    { slotId: 'ADMIN_PRINCIPAL', role: 'admin', scope: 'OFFICE', label: '校長備用', len: 12 },
    ...CLASS_IDS.map((cid) => ({
      slotId: `TEACHER_${cid}`,
      role: 'teacher',
      scope: cid,
      label: `${cid} 班老師`,
      len: 9,
    })),
    ...TEAM_SCOPES.map((t) => ({
      slotId: `TEAM_${t.scopeId}`,
      role: 'teacher',
      scope: t.scopeId,
      label: `${t.label}老師`,
      len: 9,
    })),
  ];

  const staffWithCodes = [];
  for (const slot of staffSlots) {
    const code = allocateUniqueCode(slot.len, usedStaffCodes);
    const codeHash = await hashAuthCode(code, tokenSalt);
    staffWithCodes.push({ ...slot, code, codeHash });
  }

  const seatsWithCodes = [];
  for (const cls of classes) {
    for (const seatNo of getActiveSeats(cls)) {
      const seatKey = formatSeatKey(cls.classId, seatNo);
      const code = allocateUniqueCode(6, usedSeatCodes);
      const tokenHash = await hashAuthCode(code, tokenSalt);
      seatsWithCodes.push({
        seatKey,
        classId: cls.classId,
        seatNo,
        code,
        tokenHash,
      });
    }
  }

  const staffBySlot = Object.fromEntries(staffWithCodes.map((s) => [s.slotId, s.code]));
  const seatByKey = Object.fromEntries(seatsWithCodes.map((s) => [s.seatKey, s.code]));

  return {
    data: {
      baseMs,
      minMs: 60 * 1000,
      tokenSalt,
      grantSecret,
      showDemoBadge: 0,
      regularSchedule: DEFAULT_REGULAR_SCHEDULE,
      classes,
      staffWithCodes,
      seatsWithCodes,
      notices: [],
      exceptions: [],
      replies: [],
      auditDetail: `初始化正式環境（0 份模擬通告、12 班共 ${seatsWithCodes.length} 組全新手冊碼）`,
    },
    codes: {
      staffSlots: staffWithCodes.map(({ slotId, role, scope, label, code }) => ({
        slotId,
        role,
        scope,
        label,
        code,
      })),
      seats: seatsWithCodes.map(({ seatKey, classId, seatNo, code }) => ({
        seatKey,
        classId,
        seatNo,
        code,
      })),
      staffBySlot,
      seatByKey,
    },
    stats: {
      classesCount: classes.length,
      staffCount: staffWithCodes.length,
      seatCodesCount: seatsWithCodes.length,
      noticesCount: 0,
      repliesCount: 0,
      exceptionsCount: 0,
    },
  };
}

function getFirebaseCliToken() {
  try {
    execSync('npx firebase-tools projects:list --json', {
      cwd: ROOT_DIR,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 25000,
    });
  } catch {}
  const cfgPath = path.join(os.homedir(), '.config', 'configstore', 'firebase-tools.json');
  if (!fssync.existsSync(cfgPath)) {
    throw new Error(`Firebase CLI config not found at ${cfgPath}`);
  }
  const parsed = JSON.parse(fssync.readFileSync(cfgPath, 'utf8'));
  const token = parsed?.tokens?.access_token;
  if (!token) {
    throw new Error('Firebase CLI access_token missing; run npx firebase-tools login');
  }
  return token;
}

function toFirestoreFields(obj) {
  const fields = {};
  for (const [key, val] of Object.entries(obj)) {
    if (typeof val === 'number') {
      fields[key] = { integerValue: String(Math.trunc(val)) };
    } else if (typeof val === 'boolean') {
      fields[key] = { booleanValue: val };
    } else if (val === null || val === undefined) {
      fields[key] = { nullValue: null };
    } else {
      fields[key] = { stringValue: String(val) };
    }
  }
  return fields;
}

function safeDocId(raw) {
  return encodeURIComponent(String(raw ?? ''));
}

async function listCollectionDocNames(baseUrl, colName, token) {
  const names = [];
  let pageToken = '';
  while (true) {
    const url = `${baseUrl}/${colName}?pageSize=300&mask.fieldPaths=__name__${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (res.status === 404) {
      break;
    }
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`Failed listing ${colName}: ${res.status} ${txt}`);
    }
    const json = await res.json();
    for (const doc of json.documents || []) {
      if (doc.name) names.push(doc.name);
    }
    if (!json.nextPageToken) {
      break;
    }
    pageToken = json.nextPageToken;
  }
  return names;
}

async function commitWrites(baseOrigin, writes, token) {
  for (let i = 0; i < writes.length; i += CHUNK_SIZE) {
    const slice = writes.slice(i, i + CHUNK_SIZE);
    const res = await fetch(`${baseOrigin}:commit`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ writes: slice }),
    });
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`Firestore commit failed (${res.status}): ${txt}`);
    }
  }
}

export function buildSeedDocuments(bundleData) {
  const {
    baseMs,
    minMs,
    tokenSalt,
    grantSecret,
    showDemoBadge = 1,
    regularSchedule,
    classes,
    staffWithCodes,
    seatsWithCodes,
    notices,
    exceptions,
    replies,
    auditDetail,
  } = bundleData;

  const docs = [];

  docs.push({
    col: `${PREFIX}app_secrets`,
    id: 'token_salt',
    data: { key: 'token_salt', value: tokenSalt },
  });
  docs.push({
    col: `${PREFIX}app_secrets`,
    id: 'grant_secret',
    data: { key: 'grant_secret', value: grantSecret },
  });

  docs.push({
    col: `${PREFIX}school_settings`,
    id: '1',
    data: {
      id: 1,
      show_logo: 1,
      show_demo_badge: showDemoBadge ? 1 : 0,
      regular_schedule_json: JSON.stringify(regularSchedule),
      updated_at_ms: baseMs,
    },
  });

  for (const cls of classes) {
    docs.push({
      col: `${PREFIX}classes`,
      id: safeDocId(cls.classId),
      data: {
        class_id: cls.classId,
        grade: cls.grade,
        max_seat: cls.maxSeat,
        skip_seats_json: JSON.stringify(cls.skipSeats),
        updated_at_ms: baseMs,
      },
    });
  }

  for (const st of staffWithCodes) {
    docs.push({
      col: `${PREFIX}staff_codes`,
      id: safeDocId(st.slotId),
      data: {
        slot_id: st.slotId,
        role: st.role,
        scope: st.scope,
        label: st.label,
        code_hash: st.codeHash,
        updated_at_ms: baseMs,
      },
    });
  }

  for (const seat of seatsWithCodes) {
    docs.push({
      col: `${PREFIX}seat_tokens`,
      id: safeDocId(seat.seatKey),
      data: {
        seat_key: seat.seatKey,
        class_id: seat.classId,
        seat_no: seat.seatNo,
        token_hash: seat.tokenHash,
        updated_at_ms: baseMs,
      },
    });
  }

  for (const ex of exceptions) {
    docs.push({
      col: `${PREFIX}schedule_exceptions`,
      id: safeDocId(ex.id),
      data: {
        id: ex.id,
        date_str: ex.dateStr,
        target_classes_json: JSON.stringify(ex.targetClasses),
        dismissal_time: ex.dismissalTime,
        uniform: ex.uniform,
        note: ex.note,
        updated_at_ms: ex.updatedAtMs,
      },
    });
  }

  for (const n of notices) {
    docs.push({
      col: `${PREFIX}notices`,
      id: safeDocId(n.id),
      data: {
        id: n.id,
        title: n.title,
        target_classes_json: JSON.stringify(n.targetClasses),
        team_scope: n.teamScope,
        author_label: n.authorLabel,
        author_scope: n.authorScope,
        category: n.category,
        body_text: n.bodyText,
        pdf_url: n.pdfUrl,
        has_reply: n.hasReply ? 1 : 0,
        reply_mode: n.replyMode,
        options_json: JSON.stringify(n.options),
        deadline_ms: n.deadlineMs,
        archived: n.archived ? 1 : 0,
        created_at_ms: n.createdAtMs,
        updated_at_ms: n.updatedAtMs,
      },
    });
  }

  for (const r of replies) {
    const seatKey = formatSeatKey(r.classId, r.seatNo);
    const updatedAtMs = baseMs - r.offsetMin * minMs;
    docs.push({
      col: `${PREFIX}replies`,
      id: `${safeDocId(r.noticeId)}__${safeDocId(seatKey)}`,
      data: {
        notice_id: r.noticeId,
        seat_key: seatKey,
        class_id: r.classId,
        seat_no: r.seatNo,
        option_index: r.optionIndex,
        edit_count: r.editCount,
        updated_at_ms: updatedAtMs,
      },
    });
  }

  const auditId = baseMs * 100 + 1;
  docs.push({
    col: `${PREFIX}audit_logs`,
    id: String(auditId).padStart(16, '0'),
    data: {
      id: auditId,
      actor_label: '系統',
      action: 'system_seed',
      detail:
        auditDetail ||
        `初始化模擬校務通告（${notices.length} 份）、12 班名額及 ${seatsWithCodes.length} 組無名手冊家庭碼`,
      created_at_ms: baseMs,
    },
  });

  return docs;
}

async function runCli() {
  const args = new Set(process.argv.slice(2));
  const useDemo = args.has('--demo');
  const token = getFirebaseCliToken();
  const baseOrigin = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents`;

  const deleteNames = [];
  for (const suffix of COLLECTION_SUFFIXES) {
    const colName = `${PREFIX}${suffix}`;
    const found = await listCollectionDocNames(baseOrigin, colName, token);
    deleteNames.push(...found);
  }

  if (deleteNames.length > 0) {
    await commitWrites(
      baseOrigin,
      deleteNames.map((name) => ({ delete: name })),
      token,
    );
  }

  const bundle = useDemo ? await generateSeedBundle(Date.now()) : await generateCleanProductionBundle(Date.now());
  const docs = buildSeedDocuments(bundle.data);
  const docRoot = `projects/${PROJECT_ID}/databases/(default)/documents`;
  const upsertWrites = docs.map((d) => ({
    update: {
      name: `${docRoot}/${d.col}/${d.id}`,
      fields: toFirestoreFields(d.data),
    },
  }));

  await commitWrites(baseOrigin, upsertWrites, token);
  await fs.writeFile(DEMO_CODES_PATH, formatDemoCodesText(bundle.codes), 'utf8');

  console.log(
    `Initialized Firestore (${PREFIX}*, mode=${useDemo ? 'demo' : 'clean'}): ${bundle.stats.classesCount} classes, ${bundle.stats.staffCount} staff slots, ${bundle.stats.seatCodesCount} active seat codes, ${bundle.stats.noticesCount} notices, ${bundle.stats.repliesCount} replies.`,
  );
  console.log(`Codes saved ONLY to gitignored ${DEMO_CODES_PATH}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  runCli().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
