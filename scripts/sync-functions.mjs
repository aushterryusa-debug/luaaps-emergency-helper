import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const BUNDLE_DIR = path.join(ROOT_DIR, 'functions', '_bundle');

async function main() {
  await fs.mkdir(BUNDLE_DIR, { recursive: true });

  const domainSrc = await fs.readFile(path.join(ROOT_DIR, 'dist', 'domain.js'), 'utf8');
  await fs.writeFile(path.join(BUNDLE_DIR, 'domain.js'), domainSrc, 'utf8');

  const workerSrc = await fs.readFile(path.join(ROOT_DIR, 'src', 'worker.js'), 'utf8');
  const rewrittenWorker = workerSrc.replace("from '../dist/domain.js';", "from './domain.js';");
  await fs.writeFile(path.join(BUNDLE_DIR, 'worker.js'), rewrittenWorker, 'utf8');

  const adapterSrc = await fs.readFile(path.join(ROOT_DIR, 'src', 'firestore-d1-adapter.js'), 'utf8');
  await fs.writeFile(path.join(BUNDLE_DIR, 'firestore-d1-adapter.js'), adapterSrc, 'utf8');
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
