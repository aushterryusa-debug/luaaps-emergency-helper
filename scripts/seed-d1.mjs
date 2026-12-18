import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import {
  CLASS_IDS,
  TEAM_SCOPES,
  DEFAULT_REGULAR_SCHEDULE,
  formatSeatKey,
  getActiveSeats,
} from '../dist/domain.js';
import { generateSafeCode, hashAuthCode, randomHex } from '../src/worker.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const MIGRATION_PATH = path.join(ROOT_DIR, 'migrations', '0001_init.sql');
const DEFAULT_LOCAL_DB_PATH = path.join(ROOT_DIR, 'data', 'dev.sqlite');
const DEMO_CODES_PATH = path.join(ROOT_DIR, 'DEMO-CODES.local.txt');

export const SEED_CLASSES = Object.freeze([
  { classId: '1A', grade: 1, maxSeat: 26, skipSeats: [] },
  { classId: '1B', grade: 1, maxSeat: 26, skipSeats: [] },
  { classId: '2A', grade: 2, maxSeat: 27, skipSeats: [] },
  { classId: '2B', grade: 2, maxSeat: 27, skipSeats: [11] },
  { classId: '3A', grade: 3, maxSeat: 28, skipSeats: [] },
  { classId: '3B', grade: 3, maxSeat: 27, skipSeats: [9] },
  { classId: '4A', grade: 4, maxSeat: 28, skipSeats: [] },
  { classId: '4B', grade: 4, maxSeat: 26, skipSeats: [] },
  { classId: '5A', grade: 5, maxSeat: 29, skipSeats: [14] },
  { classId: '5B', grade: 5, maxSeat: 28, skipSeats: [] },
  { classId: '6A', grade: 6, maxSeat: 25, skipSeats: [] },
  { classId: '6B', grade: 6, maxSeat: 26, skipSeats: [] },
]);

function sqlQuote(val) {
  if (val === null || val === undefined) {
    return 'NULL';
  }
  if (typeof val === 'number') {
    return String(Math.trunc(val));
  }
  return `'${String(val).replace(/'/g, "''")}'`;
}

function allocateUniqueCode(length, usedSet) {
  for (let i = 0; i < 100; i += 1) {
    const code = generateSafeCode(length);
    if (!usedSet.has(code)) {
      usedSet.add(code);
      return code;
    }
  }
  throw new Error('Failed to generate unique evaluation code');
}

export async function generateSeedBundle(nowMs = Date.now()) {
  const baseMs = Math.trunc(Number(nowMs));
  const hourMs = 60 * 60 * 1000;
  const minMs = 60 * 1000;

  const tokenSalt = randomHex(16);
  const grantSecret = randomHex(32);

  const usedStaffCodes = new Set();
  const usedSeatCodes = new Set();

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
  for (const cls of SEED_CLASSES) {
    const activeSeats = getActiveSeats(cls);
    for (const seatNo of activeSeats) {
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

  const notices = [
    {
      id: 'N-20261215',
      title: '吳校長致家長信：eClass 臨時停機期間彈性校務安排及防騙提醒（模擬通告）',
      targetClasses: [...CLASS_IDS],
      teamScope: '',
      authorLabel: '校務處 A',
      authorScope: 'OFFICE',
      category: 'notice',
      bodyText:
        '因應 eClass 系統臨時故障，本校現啟用臨時應急校務頁供家長查閱每日放學時間、衣著安排及最新通告。停機期間校務及回條安排一律彈性處理，本頁絕不收集姓名電話，亦絕不收費。如有查詢請致電校務處 2776 8453。',
      pdfUrl: 'https://www.luaaps.edu.hk/',
      hasReply: false,
      replyMode: 'none',
      options: [],
      deadlineMs: 0,
      archived: false,
      createdAtMs: baseMs - 48 * hourMs,
      updatedAtMs: baseMs - 48 * hourMs,
    },
    {
      id: 'N-20261218',
      title: '12月18日聖誕聯歡會及上午10時45分提早放學回條（模擬通告）',
      targetClasses: [...CLASS_IDS],
      teamScope: '',
      authorLabel: '校務處 A',
      authorScope: 'OFFICE',
      category: 'notice',
      bodyText:
        '12月18日（星期五）舉行聖誕聯歡會，全校穿便服，上午10時45分提早放學。請家長於截止前點選回條選項；如有食物敏感或特別接送安排，請寫於學生手冊或致電校務處 2776 8453。',
      pdfUrl: 'https://www.luaaps.edu.hk/',
      hasReply: true,
      replyMode: 'mandatory',
      options: ['已知悉並參加（家長接回）', '已知悉並參加（照搭校車）', '已知悉，不參加'],
      deadlineMs: baseMs + 72 * hourMs,
      archived: false,
      createdAtMs: baseMs - 24 * hourMs,
      updatedAtMs: baseMs - 24 * hourMs,
    },
    {
      id: 'N-20261219-P2',
      title: '小二年級戶外學習日意向回條（模擬通告）',
      targetClasses: ['2A', '2B'],
      teamScope: '',
      authorLabel: '校務處 A',
      authorScope: 'OFFICE',
      category: 'notice',
      bodyText:
        '本通告只適用於小二（2A、2B 班）。請家長於截止前點選是否參加戶外學習日，以便校方預留旅遊巴座位。',
      pdfUrl: 'https://www.luaaps.edu.hk/',
      hasReply: true,
      replyMode: 'mandatory',
      options: ['參加活動', '不參加活動'],
      deadlineMs: baseMs + 96 * hourMs,
      archived: false,
      createdAtMs: baseMs - 12 * hourMs,
      updatedAtMs: baseMs - 12 * hourMs,
    },
    {
      id: 'N-20261218-2B-HW',
      title: '2B 班功課及帶備提醒：明日中文默書與視藝用品（模擬班務）',
      targetClasses: ['2B'],
      teamScope: '',
      authorLabel: '2B 班老師',
      authorScope: '2B',
      category: 'homework',
      bodyText:
        '1. 明日中文課默書範圍：課文第八課詞語。\n2. 視藝堂請帶備木顏色及安全剪刀。\n3. 本提醒無須簽回條，如有疑問請於手冊留言。',
      pdfUrl: '',
      hasReply: false,
      replyMode: 'none',
      options: [],
      deadlineMs: 0,
      archived: false,
      createdAtMs: baseMs - 6 * hourMs,
      updatedAtMs: baseMs - 6 * hourMs,
    },
    {
      id: 'N-20261220-CHOIR',
      title: '學校合唱團假期加練出席回條（自由報名模擬）',
      targetClasses: ['3A', '3B', '4A', '4B', '5A', '5B', '6A', '6B'],
      teamScope: 'CHOIR',
      authorLabel: '學校合唱團老師',
      authorScope: 'CHOIR',
      category: 'notice',
      bodyText:
        '只限小三至小六合唱團成員填寫，非團員無須回覆。請團員帶備樂譜及水樽，於音樂室集合。',
      pdfUrl: 'https://www.luaaps.edu.hk/',
      hasReply: true,
      replyMode: 'opt_in',
      options: ['團員出席練習', '團員請假'],
      deadlineMs: baseMs + 96 * hourMs,
      archived: false,
      createdAtMs: baseMs - 3 * hourMs,
      updatedAtMs: baseMs - 3 * hourMs,
    },
  ];

  const exceptions = [
    {
      id: 'EX-20261218-ALL',
      dateStr: '2026-12-18',
      targetClasses: [...CLASS_IDS],
      dismissalTime: '10:45 提早放學',
      uniform: '穿便服',
      note: '聖誕聯歡會（模擬示範）',
      updatedAtMs: baseMs - 24 * hourMs,
    },
  ];

  const replies = [
    { noticeId: 'N-20261218', classId: '1A', seatNo: 1, optionIndex: 0, editCount: 1, offsetMin: 210 },
    { noticeId: 'N-20261218', classId: '1A', seatNo: 2, optionIndex: 1, editCount: 1, offsetMin: 195 },
    { noticeId: 'N-20261218', classId: '1B', seatNo: 3, optionIndex: 0, editCount: 1, offsetMin: 190 },
    { noticeId: 'N-20261218', classId: '2A', seatNo: 1, optionIndex: 0, editCount: 1, offsetMin: 185 },
    { noticeId: 'N-20261218', classId: '2A', seatNo: 6, optionIndex: 1, editCount: 1, offsetMin: 175 },
    { noticeId: 'N-20261218', classId: '2B', seatNo: 1, optionIndex: 0, editCount: 1, offsetMin: 170 },
    { noticeId: 'N-20261218', classId: '2B', seatNo: 2, optionIndex: 1, editCount: 1, offsetMin: 160 },
    { noticeId: 'N-20261218', classId: '2B', seatNo: 4, optionIndex: 0, editCount: 1, offsetMin: 140 },
    { noticeId: 'N-20261218', classId: '2B', seatNo: 5, optionIndex: 0, editCount: 2, offsetMin: 95 },
    { noticeId: 'N-20261218', classId: '2B', seatNo: 8, optionIndex: 2, editCount: 1, offsetMin: 80 },
    { noticeId: 'N-20261218', classId: '2B', seatNo: 12, optionIndex: 1, editCount: 1, offsetMin: 60 },
    { noticeId: 'N-20261218', classId: '2B', seatNo: 20, optionIndex: 0, editCount: 1, offsetMin: 25 },
    { noticeId: 'N-20261219-P2', classId: '2B', seatNo: 5, optionIndex: 0, editCount: 1, offsetMin: 50 },
    { noticeId: 'N-20261220-CHOIR', classId: '3A', seatNo: 4, optionIndex: 0, editCount: 1, offsetMin: 75 },
    { noticeId: 'N-20261220-CHOIR', classId: '5A', seatNo: 8, optionIndex: 1, editCount: 1, offsetMin: 35 },
  ];

  const lines = [
    'DELETE FROM replies;',
    'DELETE FROM notices;',
    'DELETE FROM schedule_exceptions;',
    'DELETE FROM audit_logs;',
    'DELETE FROM sessions;',
    'DELETE FROM login_attempts;',
    'DELETE FROM seat_tokens;',
    'DELETE FROM staff_codes;',
    'DELETE FROM classes;',
    'DELETE FROM school_settings;',
    'DELETE FROM app_secrets;',
    `INSERT INTO app_secrets (key, value) VALUES ('token_salt', ${sqlQuote(tokenSalt)});`,
    `INSERT INTO app_secrets (key, value) VALUES ('grant_secret', ${sqlQuote(grantSecret)});`,
    `INSERT INTO school_settings (id, show_logo, show_demo_badge, regular_schedule_json, updated_at_ms) VALUES (1, 1, 1, ${sqlQuote(JSON.stringify(DEFAULT_REGULAR_SCHEDULE))}, ${baseMs});`,
  ];

  for (const cls of SEED_CLASSES) {
    lines.push(
      `INSERT INTO classes (class_id, grade, max_seat, skip_seats_json, updated_at_ms) VALUES (${sqlQuote(cls.classId)}, ${cls.grade}, ${cls.maxSeat}, ${sqlQuote(JSON.stringify(cls.skipSeats))}, ${baseMs});`,
    );
  }

  for (const st of staffWithCodes) {
    lines.push(
      `INSERT INTO staff_codes (slot_id, role, scope, label, code_hash, updated_at_ms) VALUES (${sqlQuote(st.slotId)}, ${sqlQuote(st.role)}, ${sqlQuote(st.scope)}, ${sqlQuote(st.label)}, ${sqlQuote(st.codeHash)}, ${baseMs});`,
    );
  }

  for (const seat of seatsWithCodes) {
    lines.push(
      `INSERT INTO seat_tokens (seat_key, class_id, seat_no, token_hash, updated_at_ms) VALUES (${sqlQuote(seat.seatKey)}, ${sqlQuote(seat.classId)}, ${seat.seatNo}, ${sqlQuote(seat.tokenHash)}, ${baseMs});`,
    );
  }

  for (const ex of exceptions) {
    lines.push(
      `INSERT INTO schedule_exceptions (id, date_str, target_classes_json, dismissal_time, uniform, note, updated_at_ms) VALUES (${sqlQuote(ex.id)}, ${sqlQuote(ex.dateStr)}, ${sqlQuote(JSON.stringify(ex.targetClasses))}, ${sqlQuote(ex.dismissalTime)}, ${sqlQuote(ex.uniform)}, ${sqlQuote(ex.note)}, ${ex.updatedAtMs});`,
    );
  }

  for (const n of notices) {
    lines.push(
      `INSERT INTO notices (id, title, target_classes_json, team_scope, author_label, author_scope, category, body_text, pdf_url, has_reply, reply_mode, options_json, deadline_ms, archived, created_at_ms, updated_at_ms) VALUES (${sqlQuote(n.id)}, ${sqlQuote(n.title)}, ${sqlQuote(JSON.stringify(n.targetClasses))}, ${sqlQuote(n.teamScope)}, ${sqlQuote(n.authorLabel)}, ${sqlQuote(n.authorScope)}, ${sqlQuote(n.category)}, ${sqlQuote(n.bodyText)}, ${sqlQuote(n.pdfUrl)}, ${n.hasReply ? 1 : 0}, ${sqlQuote(n.replyMode)}, ${sqlQuote(JSON.stringify(n.options))}, ${n.deadlineMs}, ${n.archived ? 1 : 0}, ${n.createdAtMs}, ${n.updatedAtMs});`,
    );
  }

  for (const r of replies) {
    const seatKey = formatSeatKey(r.classId, r.seatNo);
    const updatedAtMs = baseMs - r.offsetMin * minMs;
    lines.push(
      `INSERT INTO replies (notice_id, seat_key, class_id, seat_no, option_index, edit_count, updated_at_ms) VALUES (${sqlQuote(r.noticeId)}, ${sqlQuote(seatKey)}, ${sqlQuote(r.classId)}, ${r.seatNo}, ${r.optionIndex}, ${r.editCount}, ${updatedAtMs});`,
    );
  }

  lines.push(
    `INSERT INTO audit_logs (actor_label, action, detail, created_at_ms) VALUES ('校務處 A', 'system_seed', ${sqlQuote(`初始化模擬校務通告（${notices.length} 份）、12 班名額及 ${seatsWithCodes.length} 組無名手冊家庭碼`)}, ${baseMs});`,
  );

  const staffBySlot = Object.fromEntries(staffWithCodes.map((s) => [s.slotId, s.code]));
  const seatByKey = Object.fromEntries(seatsWithCodes.map((s) => [s.seatKey, s.code]));

  return {
    sql: `${lines.join('\n')}\n`,
    data: {
      baseMs,
      minMs,
      tokenSalt,
      grantSecret,
      regularSchedule: DEFAULT_REGULAR_SCHEDULE,
      classes: SEED_CLASSES,
      staffWithCodes,
      seatsWithCodes,
      notices,
      exceptions,
      replies,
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
      classesCount: SEED_CLASSES.length,
      staffCount: staffWithCodes.length,
      seatCodesCount: seatsWithCodes.length,
      noticesCount: notices.length,
      repliesCount: replies.length,
      exceptionsCount: exceptions.length,
    },
  };
}

export function formatDemoCodesText(codes, generatedIso = new Date().toISOString()) {
  const admins = codes.staffSlots.filter((s) => s.role === 'admin');
  const classTeachers = codes.staffSlots.filter((s) => s.role === 'teacher' && CLASS_IDS.includes(s.scope));
  const teamTeachers = codes.staffSlots.filter((s) => s.role === 'teacher' && !CLASS_IDS.includes(s.scope));

  const out = [
    '# LUAAPS Emergency Helper: Local Evaluation Codes (GITIGNORED, DO NOT COMMIT)',
    `# Generated: ${generatedIso}`,
    `# Totals: ${admins.length} Admins, ${classTeachers.length} Class Teachers, ${teamTeachers.length} Team Teachers, ${codes.seats.length} Active Seat Codes`,
    '',
    '[ADMIN]',
    ...admins.map((s) => `${s.slotId} | ${s.label} | ${s.code}`),
    '',
    '[CLASS_TEACHERS]',
    ...classTeachers.map((s) => `${s.slotId} | ${s.label} | ${s.code}`),
    '',
    '[TEAM_TEACHERS]',
    ...teamTeachers.map((s) => `${s.slotId} | ${s.label} | ${s.code}`),
    '',
    '[QUICK_TEST_SEATS]',
    `2B-15 | ${codes.seatByKey['2B-15']}`,
    `2B-14 | ${codes.seatByKey['2B-14']}`,
    `2B-05 | ${codes.seatByKey['2B-05']}`,
    `5A-08 | ${codes.seatByKey['5A-08']}`,
    '',
    '[ALL_SEAT_CODES]',
    ...codes.seats.map((s) => `${s.seatKey} | ${s.code}`),
    '',
  ];
  return out.join('\n');
}

export async function seedSqliteDatabase(sqliteDb, { nowMs = Date.now(), writeLocalCodesFile = false } = {}) {
  const schemaSql = await fs.readFile(MIGRATION_PATH, 'utf8');
  sqliteDb.exec(schemaSql);
  const bundle = await generateSeedBundle(nowMs);
  sqliteDb.exec('BEGIN');
  try {
    sqliteDb.exec(bundle.sql);
    sqliteDb.exec('COMMIT');
  } catch (err) {
    try {
      sqliteDb.exec('ROLLBACK');
    } catch {}
    throw err;
  }

  if (writeLocalCodesFile) {
    await fs.writeFile(DEMO_CODES_PATH, formatDemoCodesText(bundle.codes), 'utf8');
  }
  return bundle;
}

async function runCli() {
  const args = new Set(process.argv.slice(2));
  const isRemote = args.has('--remote');

  if (isRemote) {
    const bundle = await generateSeedBundle(Date.now());
    const tmpDir = path.join(ROOT_DIR, '.wrangler');
    await fs.mkdir(tmpDir, { recursive: true });
    const tmpFileName = `seed-${Date.now()}.sql`;
    const tmpSqlPath = path.join(tmpDir, tmpFileName);
    const relSqlPath = path.posix.join('.wrangler', tmpFileName);
    await fs.writeFile(tmpSqlPath, bundle.sql, 'utf8');

    try {
      const wranglerBin = path.join(ROOT_DIR, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
      const result = spawnSync(
        process.execPath,
        [wranglerBin, 'd1', 'execute', 'luaaps-bcp-db', '--remote', '--yes', `--file=${relSqlPath}`],
        { cwd: ROOT_DIR, stdio: 'inherit', shell: false },
      );
      if (result.status !== 0) {
        process.exitCode = result.status || 1;
        return;
      }
      await fs.writeFile(DEMO_CODES_PATH, formatDemoCodesText(bundle.codes), 'utf8');
      console.log(
        `Seeded remote Cloudflare D1 (luaaps-bcp-db): ${bundle.stats.classesCount} classes, ${bundle.stats.staffCount} staff slots, ${bundle.stats.seatCodesCount} active seat codes, ${bundle.stats.noticesCount} notices, ${bundle.stats.repliesCount} sample replies.`,
      );
      console.log(`Evaluation codes written ONLY to gitignored ${DEMO_CODES_PATH}`);
    } finally {
      await fs.rm(tmpSqlPath, { force: true });
    }
    return;
  }

  await fs.mkdir(path.dirname(DEFAULT_LOCAL_DB_PATH), { recursive: true });
  const sqliteDb = new DatabaseSync(DEFAULT_LOCAL_DB_PATH);
  try {
    const bundle = await seedSqliteDatabase(sqliteDb, { writeLocalCodesFile: true });
    console.log(
      `Seeded local SQLite (${DEFAULT_LOCAL_DB_PATH}): ${bundle.stats.classesCount} classes, ${bundle.stats.staffCount} staff slots, ${bundle.stats.seatCodesCount} active seat codes, ${bundle.stats.noticesCount} notices, ${bundle.stats.repliesCount} sample replies.`,
    );
    console.log(`Evaluation codes written ONLY to gitignored ${DEMO_CODES_PATH}`);
  } finally {
    sqliteDb.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  runCli().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
