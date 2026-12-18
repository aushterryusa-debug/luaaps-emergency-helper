import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const WRANGLER_TOML_PATH = path.join(ROOT_DIR, 'wrangler.toml');
const DB_NAME = 'luaaps-bcp-db';
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

const WRANGLER_BIN = path.join(ROOT_DIR, 'node_modules', 'wrangler', 'bin', 'wrangler.js');

function runCmd(cmd, args, { capture = false } = {}) {
  const result = spawnSync(cmd, args, {
    cwd: ROOT_DIR,
    stdio: capture ? ['inherit', 'pipe', 'pipe'] : 'inherit',
    encoding: 'utf8',
    shell: false,
  });
  if (result.error) {
    throw result.error;
  }
  return result;
}

function runWrangler(args, opts = {}) {
  return runCmd(process.execPath, [WRANGLER_BIN, ...args], opts);
}

async function patchWranglerTomlDatabaseId(databaseId) {
  const current = await fs.readFile(WRANGLER_TOML_PATH, 'utf8');
  const next = current.replace(
    /database_id\s*=\s*"[^"]*"/,
    `database_id = "${databaseId}"`,
  );
  if (next === current && !current.includes(`database_id = "${databaseId}"`)) {
    throw new Error('Could not find database_id line in wrangler.toml');
  }
  await fs.writeFile(WRANGLER_TOML_PATH, next, 'utf8');
}

async function ensureD1Database() {
  const listRes = runWrangler(['d1', 'list', '--json'], { capture: true });
  if (listRes.status !== 0) {
    throw new Error(`wrangler d1 list failed:\n${listRes.stderr || listRes.stdout}`);
  }
  let existingId = '';
  try {
    const parsed = JSON.parse(listRes.stdout || '[]');
    if (Array.isArray(parsed)) {
      const match = parsed.find((item) => item?.name === DB_NAME);
      if (match?.uuid) {
        existingId = String(match.uuid);
      }
    }
  } catch {}

  if (existingId) {
    console.log(`Found existing Cloudflare D1 database "${DB_NAME}": ${existingId}`);
    return existingId;
  }

  console.log(`Creating Cloudflare D1 database "${DB_NAME}"...`);
  const createRes = runWrangler(['d1', 'create', DB_NAME], { capture: true });
  if (createRes.status !== 0) {
    throw new Error(`wrangler d1 create failed:\n${createRes.stderr || createRes.stdout}`);
  }
  const combined = `${createRes.stdout || ''}\n${createRes.stderr || ''}`;
  const idMatch = /database_id\s*=\s*"([^"]+)"/i.exec(combined) || UUID_RE.exec(combined);
  if (!idMatch) {
    throw new Error(`Created D1 database but could not parse database_id from output:\n${combined}`);
  }
  const createdId = idMatch[1] || idMatch[0];
  console.log(`Created Cloudflare D1 database "${DB_NAME}": ${createdId}`);
  return createdId;
}

async function main() {
  console.log('1/5 Checking Cloudflare authentication (`npx wrangler whoami`)...');
  const whoami = runWrangler(['whoami'], { capture: true });
  if (whoami.status !== 0) {
    console.error(whoami.stdout || '');
    console.error(whoami.stderr || '');
    console.error('Cloudflare auth required. Run `npx wrangler login` or set CLOUDFLARE_API_TOKEN first.');
    process.exitCode = 1;
    return;
  }

  console.log('2/5 Ensuring Cloudflare D1 database `luaaps-bcp-db` exists and updating wrangler.toml...');
  const databaseId = await ensureD1Database();
  await patchWranglerTomlDatabaseId(databaseId);

  console.log('3/5 Applying migrations/0001_init.sql to remote D1...');
  const migrate = runWrangler([
    'd1',
    'execute',
    DB_NAME,
    '--remote',
    '--yes',
    '--file=migrations/0001_init.sql',
  ]);
  if (migrate.status !== 0) {
    process.exitCode = migrate.status || 1;
    return;
  }

  console.log('4/5 Seeding remote D1 and writing local gitignored DEMO-CODES.local.txt...');
  const seed = runCmd(process.execPath, [path.join(ROOT_DIR, 'scripts', 'seed-d1.mjs'), '--remote']);
  if (seed.status !== 0) {
    process.exitCode = seed.status || 1;
    return;
  }

  console.log('5/5 Deploying Cloudflare Worker + static dist/ assets...');
  const deploy = runWrangler(['deploy']);
  if (deploy.status !== 0) {
    process.exitCode = deploy.status || 1;
    return;
  }

  console.log('Cloudflare Workers + D1 deployment complete.');
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
