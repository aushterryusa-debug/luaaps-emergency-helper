const STORAGE_KEY = 'lingsiu_bcp_state_v1';
const CHANNEL_NAME = 'lingsiu_bcp_sync';

export const DEMO_PASSCODES = Object.freeze({
  teacherView: 'LUAAPS-VIEW',
  officePublish: 'LUAAPS-ADMIN-2026',
});

export const CLOUD_META = Object.freeze({
  projectId: 'lingsiu-bcp-helper',
  siteUrl: 'https://aushterryusa-debug.github.io/luaaps-emergency-helper/',
  cloudEnabled: false,
  storageLabel: '示範沙盒模式（本機瀏覽器即時儲存・零資料傳上雲端）',
});

function cloneState(value) {
  if (value === null || value === undefined) return value;
  return JSON.parse(JSON.stringify(value));
}

function normalizePasscode(passcode) {
  return typeof passcode === 'string' ? passcode.trim() : '';
}

function readLocalState() {
  try {
    if (typeof globalThis.localStorage === 'undefined') return null;
    const raw = globalThis.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && parsed.version === 1) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function writeLocalState(state) {
  try {
    if (typeof globalThis.localStorage !== 'undefined') {
      globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    }
  } catch {
    // Ignore storage quota / private-mode write failures; in-memory state still updates.
  }
}

function broadcastState(state) {
  try {
    if (typeof globalThis.BroadcastChannel !== 'undefined') {
      const ch = new globalThis.BroadcastChannel(CHANNEL_NAME);
      ch.postMessage({ type: 'state_updated', state: cloneState(state) });
      ch.close();
    }
  } catch {
    // Ignore BroadcastChannel errors in restricted contexts.
  }
}

function toFirestoreValue(val) {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (typeof val === 'string') return { stringValue: val };
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map(toFirestoreValue) } };
  }
  const fields = {};
  for (const [k, v] of Object.entries(val)) {
    fields[k] = toFirestoreValue(v);
  }
  return { mapValue: { fields } };
}

function fromFirestoreValue(val) {
  if (!val || typeof val !== 'object') return null;
  if ('nullValue' in val) return null;
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('stringValue' in val) return String(val.stringValue);
  if ('arrayValue' in val) {
    const arr = val.arrayValue && Array.isArray(val.arrayValue.values) ? val.arrayValue.values : [];
    return arr.map(fromFirestoreValue);
  }
  if ('mapValue' in val) {
    const out = {};
    const fields = (val.mapValue && val.mapValue.fields) || {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = fromFirestoreValue(v);
    }
    return out;
  }
  return null;
}

async function fetchFirestoreDocument(projectId, docPath) {
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/${docPath}`;
  const res = await fetch(url, { method: 'GET' });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Firestore read failed (${res.status})`);
  const json = await res.json();
  if (!json.fields) return null;
  return fromFirestoreValue({ mapValue: { fields: json.fields } });
}

async function fetchFirestoreCollection(projectId, collectionName) {
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/${collectionName}?pageSize=300`;
  const res = await fetch(url, { method: 'GET' });
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`Firestore list failed (${res.status})`);
  const json = await res.json();
  const docs = Array.isArray(json.documents) ? json.documents : [];
  return docs.map((doc) => ({
    id: doc.name.split('/').pop(),
    data: fromFirestoreValue({ mapValue: { fields: doc.fields || {} } }),
  }));
}

async function patchFirestoreDocument(projectId, docPath, data) {
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/${docPath}`;
  const res = await fetch(url, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: toFirestoreValue(data).mapValue.fields }),
  });
  if (!res.ok) {
    throw new Error(`Firestore write failed (${res.status})`);
  }
  return res.json();
}

export function createAppStore(createSeedFn) {
  if (typeof createSeedFn !== 'function') {
    throw new TypeError('createAppStore requires a createSeedFn function');
  }

  let memoryState = null;

  function verifyTeacherPasscode(passcode) {
    const code = normalizePasscode(passcode);
    return code === DEMO_PASSCODES.teacherView || code === DEMO_PASSCODES.officePublish;
  }

  function verifyPublisherPasscode(passcode) {
    return normalizePasscode(passcode) === DEMO_PASSCODES.officePublish;
  }

  function persistLocal(state) {
    const snapshot = cloneState(state);
    memoryState = snapshot;
    writeLocalState(snapshot);
    broadcastState(snapshot);
    return cloneState(snapshot);
  }

  async function loadState() {
    if (CLOUD_META.cloudEnabled && CLOUD_META.projectId) {
      try {
        const [configDoc, noticeDocs, replyDocs] = await Promise.all([
          fetchFirestoreDocument(CLOUD_META.projectId, 'bcp_state/config'),
          fetchFirestoreCollection(CLOUD_META.projectId, 'bcp_notices'),
          fetchFirestoreCollection(CLOUD_META.projectId, 'bcp_replies'),
        ]);
        if (configDoc) {
          const replies = {};
          for (const item of replyDocs) {
            if (item.data) replies[item.id] = item.data;
          }
          const notices = noticeDocs
            .map((item) => item.data)
            .filter(Boolean)
            .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
          const hydrated = {
            ...configDoc,
            notices,
            replies,
          };
          memoryState = cloneState(hydrated);
          writeLocalState(memoryState);
          return cloneState(memoryState);
        }
      } catch {
        // Fall through to local/seed state when cloud cannot be reached.
      }
    }

    const stored = readLocalState();
    if (stored) {
      memoryState = cloneState(stored);
      return cloneState(memoryState);
    }

    if (memoryState) {
      return cloneState(memoryState);
    }

    const seeded = cloneState(createSeedFn());
    memoryState = seeded;
    writeLocalState(seeded);
    return cloneState(seeded);
  }

  async function publishAdminState(nextState, passcode) {
    if (!verifyPublisherPasscode(passcode)) {
      return { ok: false, error: '校務處發佈碼不正確，未能儲存或發佈。' };
    }
    if (!nextState || typeof nextState !== 'object') {
      return { ok: false, error: '系統資料格式無效，未能儲存。' };
    }

    const saved = persistLocal(nextState);
    return { ok: true, state: saved };
  }

  async function submitParentReply(nextState, replyRecord, classCode) {
    if (!nextState || typeof nextState !== 'object' || !replyRecord || typeof replyRecord !== 'object') {
      return { ok: false, error: '回條紀錄資料不完整，請重試。' };
    }

    if (typeof classCode === 'string' && classCode.trim().length > 0 && replyRecord.classId) {
      const classCfg = nextState.classes && nextState.classes[replyRecord.classId];
      if (classCfg && classCfg.classCode) {
        if (classCode.trim().toUpperCase() !== String(classCfg.classCode).trim().toUpperCase()) {
          return { ok: false, error: '班別通行碼不正確，請重新核對。' };
        }
      }
    }

    if (CLOUD_META.cloudEnabled && CLOUD_META.projectId && replyRecord.noticeId && replyRecord.seatKey) {
      try {
        const replyKey = `${replyRecord.noticeId}__${replyRecord.seatKey}`;
        await patchFirestoreDocument(CLOUD_META.projectId, `bcp_replies/${encodeURIComponent(replyKey)}`, replyRecord);
      } catch {
        // Local persistence still preserves demo continuity when Firestore write is unavailable.
      }
    }

    const saved = persistLocal(nextState);
    return { ok: true, state: saved };
  }

  async function wipeAllRecords(passcode, cleanEmptyState) {
    if (!verifyPublisherPasscode(passcode)) {
      return { ok: false, error: '校務處發佈碼不正確，未能清空紀錄。' };
    }
    if (!cleanEmptyState || typeof cleanEmptyState !== 'object') {
      return { ok: false, error: '清空狀態資料無效，請重試。' };
    }

    const saved = persistLocal(cleanEmptyState);
    return { ok: true, state: saved };
  }

  async function resetDemoData() {
    const fresh = cloneState(createSeedFn());
    const saved = persistLocal(fresh);
    return { ok: true, state: saved };
  }

  function subscribe(onStateChange) {
    if (typeof onStateChange !== 'function') {
      return () => {};
    }

    let channel = null;
    if (typeof globalThis.BroadcastChannel !== 'undefined') {
      try {
        channel = new globalThis.BroadcastChannel(CHANNEL_NAME);
        channel.onmessage = (event) => {
          if (event && event.data && event.data.type === 'state_updated' && event.data.state) {
            memoryState = cloneState(event.data.state);
            onStateChange(cloneState(memoryState));
          }
        };
      } catch {
        channel = null;
      }
    }

    const onStorage = (event) => {
      if (!event || event.key !== STORAGE_KEY || !event.newValue) return;
      try {
        const parsed = JSON.parse(event.newValue);
        if (parsed && typeof parsed === 'object' && parsed.version === 1) {
          memoryState = cloneState(parsed);
          onStateChange(cloneState(memoryState));
        }
      } catch {
        // Ignore malformed storage payload.
      }
    };

    if (typeof globalThis.addEventListener === 'function') {
      globalThis.addEventListener('storage', onStorage);
    }

    return () => {
      if (channel) {
        try {
          channel.close();
        } catch {
          // Ignore close errors.
        }
      }
      if (typeof globalThis.removeEventListener === 'function') {
        globalThis.removeEventListener('storage', onStorage);
      }
    };
  }

  return {
    loadState,
    publishAdminState,
    submitParentReply,
    verifyTeacherPasscode,
    verifyPublisherPasscode,
    wipeAllRecords,
    resetDemoData,
    subscribe,
  };
}
