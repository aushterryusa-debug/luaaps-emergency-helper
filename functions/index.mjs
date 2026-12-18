import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { onRequest } from 'firebase-functions/v2/https';
import { handleApiRequest } from './_bundle/worker.js';
import { createFirestoreD1Adapter } from './_bundle/firestore-d1-adapter.js';

if (getApps().length === 0) {
  initializeApp();
}

const firestoreDb = getFirestore();
const d1Adapter = createFirestoreD1Adapter(firestoreDb, { prefix: 'luaaps_bcp_' });

export const luaapsBcpApi = onRequest(
  {
    region: 'asia-east2',
    serviceAccount: 'luaaps-bcp-sa@elebuddy-tutor.iam.gserviceaccount.com',
    memory: '256MiB',
    maxInstances: 10,
    timeoutSeconds: 30,
  },
  async (req, res) => {
    try {
      const forwardedHostRaw = String(req.headers['x-forwarded-host'] || '').trim();
      const directHostRaw = String(req.headers.host || '').trim().toLowerCase();
      if (
        !forwardedHostRaw &&
        (directHostRaw.endsWith('.a.run.app') || directHostRaw.endsWith('.cloudfunctions.net'))
      ) {
        res.status(403).setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ ok: false, error: '請經由正式網址存取。' }));
        return;
      }

      const proto =
        String(req.headers['x-forwarded-proto'] || 'https')
          .split(',')[0]
          .trim() || 'https';
      const host =
        (forwardedHostRaw || directHostRaw || 'luaaps-bcp-helper.web.app')
          .split(',')[0]
          .trim() || 'luaaps-bcp-helper.web.app';
      const rawPath = req.originalUrl || req.url || '/';
      const cleanPath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
      const fullUrl = `${proto}://${host}${cleanPath}`;

      const headers = new Headers();
      for (const [key, val] of Object.entries(req.headers)) {
        if (val === undefined) continue;
        const lowerKey = key.toLowerCase();
        if (lowerKey === 'cf-connecting-ip') continue;
        if (Array.isArray(val)) {
          headers.set(key, val.join(', '));
        } else {
          headers.set(key, String(val));
        }
      }

      const method = String(req.method || 'GET').toUpperCase();
      let bodyInit;
      if (method !== 'GET' && method !== 'HEAD') {
        if (req.rawBody) {
          bodyInit = req.rawBody;
        } else if (typeof req.body === 'string') {
          bodyInit = req.body;
        } else if (req.body && typeof req.body === 'object') {
          bodyInit = JSON.stringify(req.body);
        }
      }

      const webReq = new Request(fullUrl, {
        method,
        headers,
        body: bodyInit,
      });

      const webRes = await handleApiRequest(webReq, { DB: d1Adapter });
      res.status(webRes.status);
      webRes.headers.forEach((value, key) => {
        res.setHeader(key, value);
      });
      const buf = Buffer.from(await webRes.arrayBuffer());
      res.end(buf);
    } catch (err) {
      console.error('luaapsBcpApi error:', err);
      res.status(500).setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ ok: false, error: '伺服器暫時繁忙，請稍後再試。' }));
    }
  },
);
