import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { handleApiRequest, SECURITY_HEADERS } from '../src/worker.js';
import { seedSqliteDatabase } from './seed-d1.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const MIGRATION_PATH = path.join(ROOT_DIR, 'migrations', '0001_init.sql');
const DEFAULT_DB_PATH = path.join(ROOT_DIR, 'data', 'dev.sqlite');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
};

function cloneRow(row) {
  return row ? { ...row } : null;
}

export function createSqliteD1Adapter(sqliteDb) {
  function makeStatement(sql, params = []) {
    return {
      sql,
      params,
      bind(...nextParams) {
        return makeStatement(sql, nextParams);
      },
      async first(colName) {
        const stmt = sqliteDb.prepare(sql);
        const row = cloneRow(stmt.get(...params));
        if (!row) {
          return null;
        }
        return colName ? row[colName] : row;
      },
      async all() {
        const stmt = sqliteDb.prepare(sql);
        const rows = stmt.all(...params).map((r) => ({ ...r }));
        return { results: rows, success: true, meta: {} };
      },
      async run() {
        const stmt = sqliteDb.prepare(sql);
        const info = stmt.run(...params);
        return {
          success: true,
          meta: {
            changes: Number(info?.changes ?? 0),
            last_row_id: Number(info?.lastInsertRowid ?? 0),
          },
        };
      },
    };
  }

  return {
    prepare(sql) {
      return makeStatement(sql, []);
    },
    async batch(statements) {
      const results = [];
      sqliteDb.exec('BEGIN');
      try {
        for (const st of statements) {
          const stmt = sqliteDb.prepare(st.sql);
          if (/^\s*SELECT\b/i.test(st.sql)) {
            const rows = stmt.all(...st.params).map((r) => ({ ...r }));
            results.push({ results: rows, success: true, meta: {} });
          } else {
            const info = stmt.run(...st.params);
            results.push({
              success: true,
              meta: {
                changes: Number(info?.changes ?? 0),
                last_row_id: Number(info?.lastInsertRowid ?? 0),
              },
            });
          }
        }
        sqliteDb.exec('COMMIT');
        return results;
      } catch (err) {
        try {
          sqliteDb.exec('ROLLBACK');
        } catch {}
        throw err;
      }
    },
    async exec(sql) {
      sqliteDb.exec(sql);
      return { count: 1, duration: 0 };
    },
  };
}

export async function applyMigrations(sqliteDb) {
  const schemaSql = await fs.readFile(MIGRATION_PATH, 'utf8');
  sqliteDb.exec(schemaSql);
}

function resolveSafeFilePath(urlPathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPathname);
  } catch {
    return { status: 400, filePath: null };
  }
  if (decoded.includes('\0') || decoded.includes('\\')) {
    return { status: 400, filePath: null };
  }
  if (decoded.split('/').includes('..')) {
    return { status: 403, filePath: null };
  }
  const normalized = path.posix.normalize(decoded);
  if (normalized.startsWith('..') || normalized.includes('/../')) {
    return { status: 403, filePath: null };
  }
  const relativePath = normalized === '/' ? 'index.html' : normalized.replace(/^\/+/, '');
  const resolved = path.resolve(DIST_DIR, relativePath);
  const distPrefix = DIST_DIR.endsWith(path.sep) ? DIST_DIR : `${DIST_DIR}${path.sep}`;
  if (resolved !== DIST_DIR && !resolved.startsWith(distPrefix)) {
    return { status: 403, filePath: null };
  }
  return { status: 200, filePath: resolved };
}

async function readNodeRequestBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks);
}

async function sendWebResponse(res, webResponse, method) {
  const headerObj = {};
  const setCookies = typeof webResponse.headers.getSetCookie === 'function'
    ? webResponse.headers.getSetCookie()
    : [];

  for (const [key, value] of webResponse.headers.entries()) {
    if (key.toLowerCase() === 'set-cookie') {
      continue;
    }
    headerObj[key] = value;
  }
  if (setCookies.length > 0) {
    headerObj['set-cookie'] = setCookies;
  }

  const arrayBuf = await webResponse.arrayBuffer();
  const bodyBuf = Buffer.from(arrayBuf);
  headerObj['content-length'] = String(bodyBuf.length);
  res.writeHead(webResponse.status, headerObj);
  if (method === 'HEAD') {
    res.end();
  } else {
    res.end(bodyBuf);
  }
}

export async function startLocalServer({
  host = process.env.HOST || '127.0.0.1',
  port = Number(process.env.PORT ?? 4188),
  dbPath = process.env.DB_PATH || DEFAULT_DB_PATH,
  autoSeed = true,
} = {}) {
  if (dbPath !== ':memory:') {
    await fs.mkdir(path.dirname(dbPath), { recursive: true });
  }
  const sqliteDb = new DatabaseSync(dbPath);
  await applyMigrations(sqliteDb);

  if (autoSeed) {
    const classCountRow = sqliteDb.prepare('SELECT COUNT(*) AS cnt FROM classes').get();
    if (!classCountRow || Number(classCountRow.cnt) === 0) {
      await seedSqliteDatabase(sqliteDb, { writeLocalCodesFile: dbPath !== ':memory:' });
    }
  }

  const d1 = createSqliteD1Adapter(sqliteDb);

  const server = http.createServer(async (req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    const rawUrl = req.url || '/';
    const rawPath = rawUrl.split('?')[0].split('#')[0];

    if (rawPath.startsWith('/api/')) {
      try {
        const hostHeader = req.headers.host || `${host}:${port}`;
        const fullUrl = `http://${hostHeader}${rawUrl}`;
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) {
          if (v === undefined) continue;
          if (Array.isArray(v)) {
            for (const item of v) headers.append(k, item);
          } else {
            headers.set(k, v);
          }
        }
        const remoteAddr = req.socket?.remoteAddress;
        if (remoteAddr && !headers.has('x-forwarded-for')) {
          headers.set('x-forwarded-for', remoteAddr);
        }

        const init = { method, headers };
        if (method !== 'GET' && method !== 'HEAD') {
          const bodyBuf = await readNodeRequestBody(req);
          if (bodyBuf.length > 0) {
            init.body = bodyBuf;
          }
        }

        const webRequest = new Request(fullUrl, init);
        const webResponse = await handleApiRequest(webRequest, { DB: d1 });
        await sendWebResponse(res, webResponse, method);
      } catch (err) {
        const body = JSON.stringify({ ok: false, error: '本機開發伺服器處理請求時發生錯誤。' });
        res.writeHead(500, {
          ...SECURITY_HEADERS,
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Length': String(Buffer.byteLength(body)),
        });
        res.end(body);
        console.error(err);
      }
      return;
    }

    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }

    const { status, filePath } = resolveSafeFilePath(rawPath);
    if (status !== 200 || !filePath) {
      res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(status === 400 ? 'Bad Request' : 'Forbidden');
      return;
    }

    let targetPath = filePath;
    try {
      const stat = await fs.stat(targetPath);
      if (stat.isDirectory()) {
        targetPath = path.join(targetPath, 'index.html');
      }
      const content = await fs.readFile(targetPath);
      const ext = path.extname(targetPath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      const headers = {
        ...SECURITY_HEADERS,
        'Content-Type': contentType,
        'Content-Length': String(content.length),
      };
      if (ext === '.html' || ext === '.js' || ext === '.css' || rawPath === '/') {
        headers['Cache-Control'] = 'no-cache';
      }
      res.writeHead(200, headers);
      if (method === 'HEAD') {
        res.end();
      } else {
        res.end(content);
      }
    } catch (err) {
      const code = err && err.code === 'ENOENT' ? 404 : 500;
      res.writeHead(code, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(code === 404 ? 'Not Found' : 'Internal Server Error');
    }
  });

  await new Promise((resolve) => server.listen(port, host, resolve));
  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;

  return {
    server,
    host,
    port: actualPort,
    sqliteDb,
    d1,
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          sqliteDb.close();
          resolve();
        });
      }),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  startLocalServer()
    .then(({ host, port }) => {
      console.log(`LUAAPS Emergency Helper full-stack server running at http://${host}:${port}`);
    })
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    });
}
