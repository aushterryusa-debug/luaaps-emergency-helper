const BATCH_CHUNK_SIZE = 400;
const IN_QUERY_CHUNK_SIZE = 30;

function normalizeSql(sql) {
  return String(sql ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

function safeDocId(raw) {
  const encoded = encodeURIComponent(String(raw ?? ''));
  if (!encoded || encoded === '.' || encoded === '..' || /^__.*__$/.test(encoded)) {
    return `id_${Buffer.from(String(raw ?? ''), 'utf8').toString('hex')}`;
  }
  return encoded;
}

function replyDocId(noticeId, seatKey) {
  return `${safeDocId(noticeId)}__${safeDocId(seatKey)}`;
}

async function commitWriteOps(firestore, ops) {
  for (let i = 0; i < ops.length; i += BATCH_CHUNK_SIZE) {
    const slice = ops.slice(i, i + BATCH_CHUNK_SIZE);
    const batch = firestore.batch();
    for (const op of slice) {
      if (op.type === 'set') {
        batch.set(op.ref, op.data, op.options || {});
      } else if (op.type === 'update') {
        batch.update(op.ref, op.data);
      } else if (op.type === 'delete') {
        batch.delete(op.ref);
      }
    }
    await batch.commit();
  }
}

async function deleteAllInCollection(firestore, colRef) {
  const snap = await colRef.get();
  if (snap.empty) {
    return 0;
  }
  const ops = snap.docs.map((doc) => ({ type: 'delete', ref: doc.ref }));
  await commitWriteOps(firestore, ops);
  return ops.length;
}

async function queryWhereIn(colRef, field, values) {
  const unique = [...new Set(values.map((v) => String(v ?? '')).filter(Boolean))];
  if (unique.length === 0) {
    return [];
  }
  const rows = [];
  for (let i = 0; i < unique.length; i += IN_QUERY_CHUNK_SIZE) {
    const chunk = unique.slice(i, i + IN_QUERY_CHUNK_SIZE);
    const snap = await colRef.where(field, 'in', chunk).get();
    for (const doc of snap.docs) {
      rows.push(doc.data());
    }
  }
  return rows;
}

export function createFirestoreD1Adapter(firestore, { prefix = 'luaaps_bcp_' } = {}) {
  let auditSeq = 0;

  const cols = {
    secrets: () => firestore.collection(`${prefix}app_secrets`),
    settings: () => firestore.collection(`${prefix}school_settings`),
    classes: () => firestore.collection(`${prefix}classes`),
    staff: () => firestore.collection(`${prefix}staff_codes`),
    seats: () => firestore.collection(`${prefix}seat_tokens`),
    notices: () => firestore.collection(`${prefix}notices`),
    replies: () => firestore.collection(`${prefix}replies`),
    exceptions: () => firestore.collection(`${prefix}schedule_exceptions`),
    sessions: () => firestore.collection(`${prefix}sessions`),
    attempts: () => firestore.collection(`${prefix}login_attempts`),
    audits: () => firestore.collection(`${prefix}audit_logs`),
  };

  function nextAuditId(createdAtMs) {
    auditSeq = (auditSeq + 1) % 100;
    return Math.trunc(Number(createdAtMs)) * 100 + auditSeq;
  }

  async function executeStatement(normSql, params, mode) {
    if (normSql === "SELECT key, value FROM app_secrets WHERE key IN ('token_salt', 'grant_secret')") {
      const [saltSnap, grantSnap] = await Promise.all([
        cols.secrets().doc('token_salt').get(),
        cols.secrets().doc('grant_secret').get(),
      ]);
      const results = [];
      if (saltSnap.exists) results.push(saltSnap.data());
      if (grantSnap.exists) results.push(grantSnap.data());
      return mode === 'first' ? results[0] || null : { results };
    }

    const secretIgnoreMatch = /^INSERT OR IGNORE INTO app_secrets \(key, value\) VALUES \('(token_salt|grant_secret)', \?\)$/.exec(normSql);
    if (secretIgnoreMatch) {
      const key = secretIgnoreMatch[1];
      const ref = cols.secrets().doc(key);
      await firestore.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) {
          tx.set(ref, { key, value: String(params[0] ?? '') });
        }
      });
      return { success: true };
    }

    const secretGetMatch = /^SELECT value FROM app_secrets WHERE key = '(token_salt|grant_secret)'$/.exec(normSql);
    if (secretGetMatch) {
      const snap = await cols.secrets().doc(secretGetMatch[1]).get();
      return snap.exists ? snap.data() : null;
    }

    if (normSql === 'SELECT * FROM school_settings WHERE id = 1') {
      const snap = await cols.settings().doc('1').get();
      return snap.exists ? snap.data() : null;
    }

    if (normSql.startsWith('INSERT INTO school_settings (id, show_logo, show_demo_badge, regular_schedule_json, updated_at_ms)')) {
      const [showLogo, showDemoBadge, regularScheduleJson, updatedAtMs] = params;
      await cols.settings().doc('1').set({
        id: 1,
        show_logo: Number(showLogo),
        show_demo_badge: Number(showDemoBadge),
        regular_schedule_json: String(regularScheduleJson),
        updated_at_ms: Number(updatedAtMs),
      });
      return { success: true };
    }

    if (normSql === 'SELECT * FROM classes') {
      const snap = await cols.classes().get();
      return { results: snap.docs.map((d) => d.data()) };
    }

    if (normSql === 'SELECT * FROM classes WHERE class_id = ?') {
      const snap = await cols.classes().doc(safeDocId(params[0])).get();
      return snap.exists ? snap.data() : null;
    }

    if (normSql.startsWith('INSERT INTO classes (class_id, grade, max_seat, skip_seats_json, updated_at_ms)')) {
      const [classId, grade, maxSeat, skipSeatsJson, updatedAtMs] = params;
      await cols.classes().doc(safeDocId(classId)).set({
        class_id: String(classId),
        grade: Number(grade),
        max_seat: Number(maxSeat),
        skip_seats_json: String(skipSeatsJson),
        updated_at_ms: Number(updatedAtMs),
      });
      return { success: true };
    }

    if (normSql === 'SELECT * FROM schedule_exceptions ORDER BY date_str ASC, updated_at_ms DESC') {
      const snap = await cols.exceptions().get();
      const results = snap.docs
        .map((d) => d.data())
        .sort((a, b) => {
          const cmp = String(a.date_str).localeCompare(String(b.date_str));
          if (cmp !== 0) return cmp;
          return Number(b.updated_at_ms) - Number(a.updated_at_ms);
        });
      return { results };
    }

    if (normSql === 'DELETE FROM schedule_exceptions WHERE date_str = ? AND target_classes_json = ? AND id != ?') {
      const [dateStr, targetsJson, keepId] = params;
      const snap = await cols.exceptions().where('date_str', '==', String(dateStr)).get();
      const ops = [];
      for (const doc of snap.docs) {
        const d = doc.data();
        if (d.target_classes_json === String(targetsJson) && d.id !== String(keepId)) {
          ops.push({ type: 'delete', ref: doc.ref });
        }
      }
      if (ops.length > 0) {
        await commitWriteOps(firestore, ops);
      }
      return { success: true };
    }

    if (normSql.startsWith('INSERT INTO schedule_exceptions (id, date_str, target_classes_json, dismissal_time, uniform, note, updated_at_ms)')) {
      const [id, dateStr, targetsJson, dismissalTime, uniform, note, updatedAtMs] = params;
      await cols.exceptions().doc(safeDocId(id)).set({
        id: String(id),
        date_str: String(dateStr),
        target_classes_json: String(targetsJson),
        dismissal_time: String(dismissalTime),
        uniform: String(uniform),
        note: String(note),
        updated_at_ms: Number(updatedAtMs),
      });
      return { success: true };
    }

    if (normSql === 'DELETE FROM schedule_exceptions WHERE id = ?') {
      await cols.exceptions().doc(safeDocId(params[0])).delete();
      return { success: true };
    }

    if (normSql === 'DELETE FROM schedule_exceptions') {
      await deleteAllInCollection(firestore, cols.exceptions());
      return { success: true };
    }

    if (normSql === 'SELECT COUNT(*) AS cnt FROM schedule_exceptions') {
      const snap = await cols.exceptions().get();
      return { cnt: snap.size };
    }

    if (normSql === 'INSERT INTO audit_logs (actor_label, action, detail, created_at_ms) VALUES (?, ?, ?, ?)') {
      const [actorLabel, action, detail, createdAtMs] = params;
      const id = nextAuditId(createdAtMs);
      const docId = String(id).padStart(16, '0');
      await cols.audits().doc(docId).set({
        id,
        actor_label: String(actorLabel),
        action: String(action),
        detail: String(detail),
        created_at_ms: Number(createdAtMs),
      });
      return { success: true };
    }

    if (normSql === 'SELECT id, actor_label, action, detail, created_at_ms FROM audit_logs ORDER BY id DESC LIMIT 50') {
      const snap = await cols.audits().get();
      const results = snap.docs
        .map((d) => d.data())
        .sort((a, b) => Number(b.id) - Number(a.id))
        .slice(0, 50);
      return { results };
    }

    if (normSql === 'SELECT id, actor_label, action, detail, created_at_ms FROM audit_logs ORDER BY id DESC') {
      const snap = await cols.audits().get();
      const results = snap.docs
        .map((d) => d.data())
        .sort((a, b) => Number(b.id) - Number(a.id));
      return { results };
    }

    if (normSql === 'DELETE FROM audit_logs') {
      await deleteAllInCollection(firestore, cols.audits());
      return { success: true };
    }

    if (normSql === 'SELECT COUNT(*) AS cnt FROM audit_logs') {
      const snap = await cols.audits().get();
      return { cnt: snap.size };
    }

    if (normSql === 'SELECT * FROM login_attempts WHERE bucket_key = ?') {
      const snap = await cols.attempts().doc(safeDocId(params[0])).get();
      return snap.exists ? snap.data() : null;
    }

    if (normSql.startsWith('INSERT INTO login_attempts (bucket_key, fail_count, window_start_ms, locked_until_ms)')) {
      const [bucketKey, failCount, windowStartMs, lockedUntilMs] = params;
      await cols.attempts().doc(safeDocId(bucketKey)).set({
        bucket_key: String(bucketKey),
        fail_count: Number(failCount),
        window_start_ms: Number(windowStartMs),
        locked_until_ms: Number(lockedUntilMs),
      });
      return { success: true };
    }

    if (normSql === 'DELETE FROM login_attempts WHERE bucket_key = ?') {
      await cols.attempts().doc(safeDocId(params[0])).delete();
      return { success: true };
    }

    if (normSql === 'SELECT * FROM sessions WHERE session_hash = ?') {
      const snap = await cols.sessions().doc(safeDocId(params[0])).get();
      return snap.exists ? snap.data() : null;
    }

    if (normSql.startsWith('INSERT INTO sessions (session_hash, slot_id, role, scope, label, expires_at_ms, created_at_ms)')) {
      const [sessionHash, slotId, role, scope, label, expiresAtMs, createdAtMs] = params;
      await cols.sessions().doc(safeDocId(sessionHash)).set({
        session_hash: String(sessionHash),
        slot_id: String(slotId),
        role: String(role),
        scope: String(scope),
        label: String(label),
        expires_at_ms: Number(expiresAtMs),
        created_at_ms: Number(createdAtMs),
      });
      return { success: true };
    }

    if (normSql === 'DELETE FROM sessions WHERE session_hash = ?') {
      await cols.sessions().doc(safeDocId(params[0])).delete();
      return { success: true };
    }

    if (normSql === 'DELETE FROM sessions WHERE slot_id = ?') {
      const snap = await cols.sessions().where('slot_id', '==', String(params[0])).get();
      if (!snap.empty) {
        await commitWriteOps(
          firestore,
          snap.docs.map((d) => ({ type: 'delete', ref: d.ref })),
        );
      }
      return { success: true };
    }

    if (normSql === 'SELECT seat_key, class_id, seat_no, token_hash FROM seat_tokens WHERE seat_key = ?') {
      const snap = await cols.seats().doc(safeDocId(params[0])).get();
      return snap.exists ? snap.data() : null;
    }

    if (
      normSql === 'SELECT seat_key, class_id, seat_no, token_hash FROM seat_tokens WHERE token_hash = ?' ||
      normSql === 'SELECT seat_key FROM seat_tokens WHERE token_hash = ?'
    ) {
      const snap = await cols.seats().where('token_hash', '==', String(params[0])).limit(1).get();
      return snap.empty ? null : snap.docs[0].data();
    }

    if (normSql === 'SELECT seat_no FROM seat_tokens WHERE class_id = ?') {
      const snap = await cols.seats().where('class_id', '==', String(params[0])).get();
      return { results: snap.docs.map((d) => ({ seat_no: d.data().seat_no })) };
    }

    if (normSql.startsWith('INSERT OR IGNORE INTO seat_tokens (seat_key, class_id, seat_no, token_hash, updated_at_ms)')) {
      const [seatKey, classId, seatNo, tokenHash, updatedAtMs] = params;
      const ref = cols.seats().doc(safeDocId(seatKey));
      await firestore.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) {
          tx.set(ref, {
            seat_key: String(seatKey),
            class_id: String(classId),
            seat_no: Number(seatNo),
            token_hash: String(tokenHash),
            updated_at_ms: Number(updatedAtMs),
          });
        }
      });
      return { success: true };
    }

    if (normSql.startsWith('INSERT INTO seat_tokens (seat_key, class_id, seat_no, token_hash, updated_at_ms)')) {
      const [seatKey, classId, seatNo, tokenHash, updatedAtMs] = params;
      await cols.seats().doc(safeDocId(seatKey)).set({
        seat_key: String(seatKey),
        class_id: String(classId),
        seat_no: Number(seatNo),
        token_hash: String(tokenHash),
        updated_at_ms: Number(updatedAtMs),
      });
      return { success: true };
    }

    if (
      normSql === 'SELECT slot_id FROM staff_codes WHERE code_hash = ?' ||
      normSql === 'SELECT slot_id, role, scope, label FROM staff_codes WHERE code_hash = ?'
    ) {
      const snap = await cols.staff().where('code_hash', '==', String(params[0])).limit(1).get();
      return snap.empty ? null : snap.docs[0].data();
    }

    if (
      normSql === 'SELECT slot_id, role, scope, label FROM staff_codes WHERE slot_id = ?' ||
      normSql === 'SELECT code_hash FROM staff_codes WHERE slot_id = ?'
    ) {
      const snap = await cols.staff().doc(safeDocId(params[0])).get();
      return snap.exists ? snap.data() : null;
    }

    if (normSql === 'SELECT slot_id, role, scope, label, updated_at_ms FROM staff_codes') {
      const snap = await cols.staff().get();
      return { results: snap.docs.map((d) => d.data()) };
    }

    if (normSql === 'UPDATE staff_codes SET code_hash = ?, updated_at_ms = ? WHERE slot_id = ?') {
      const [codeHash, updatedAtMs, slotId] = params;
      await cols.staff().doc(safeDocId(slotId)).set(
        {
          code_hash: String(codeHash),
          updated_at_ms: Number(updatedAtMs),
        },
        { merge: true },
      );
      return { success: true };
    }

    if (normSql === 'SELECT * FROM notices WHERE archived = 0 ORDER BY created_at_ms DESC') {
      const snap = await cols.notices().where('archived', '==', 0).get();
      const results = snap.docs
        .map((d) => d.data())
        .sort((a, b) => Number(b.created_at_ms) - Number(a.created_at_ms));
      return { results };
    }

    if (normSql === 'SELECT * FROM notices ORDER BY created_at_ms DESC') {
      const snap = await cols.notices().get();
      const results = snap.docs
        .map((d) => d.data())
        .sort((a, b) => Number(b.created_at_ms) - Number(a.created_at_ms));
      return { results };
    }

    if (normSql === 'SELECT * FROM notices WHERE id = ?') {
      const snap = await cols.notices().doc(safeDocId(params[0])).get();
      return snap.exists ? snap.data() : null;
    }

    if (normSql.startsWith('INSERT INTO notices (')) {
      const [
        id,
        title,
        targetClassesJson,
        teamScope,
        authorLabel,
        authorScope,
        category,
        bodyText,
        pdfUrl,
        hasReply,
        replyMode,
        optionsJson,
        deadlineMs,
        archived,
        createdAtMs,
        updatedAtMs,
      ] = params;
      await cols.notices().doc(safeDocId(id)).set({
        id: String(id),
        title: String(title),
        target_classes_json: String(targetClassesJson),
        team_scope: String(teamScope),
        author_label: String(authorLabel),
        author_scope: String(authorScope),
        category: String(category),
        body_text: String(bodyText),
        pdf_url: String(pdfUrl),
        has_reply: Number(hasReply),
        reply_mode: String(replyMode),
        options_json: String(optionsJson),
        deadline_ms: Number(deadlineMs),
        archived: Number(archived),
        created_at_ms: Number(createdAtMs),
        updated_at_ms: Number(updatedAtMs),
      });
      return { success: true };
    }

    if (normSql.startsWith('UPDATE notices SET')) {
      const [
        title,
        targetClassesJson,
        teamScope,
        category,
        bodyText,
        pdfUrl,
        hasReply,
        replyMode,
        optionsJson,
        deadlineMs,
        archived,
        updatedAtMs,
        id,
      ] = params;
      await cols.notices().doc(safeDocId(id)).set(
        {
          title: String(title),
          target_classes_json: String(targetClassesJson),
          team_scope: String(teamScope),
          category: String(category),
          body_text: String(bodyText),
          pdf_url: String(pdfUrl),
          has_reply: Number(hasReply),
          reply_mode: String(replyMode),
          options_json: String(optionsJson),
          deadline_ms: Number(deadlineMs),
          archived: Number(archived),
          updated_at_ms: Number(updatedAtMs),
        },
        { merge: true },
      );
      return { success: true };
    }

    if (normSql === 'DELETE FROM notices WHERE id = ?') {
      await cols.notices().doc(safeDocId(params[0])).delete();
      return { success: true };
    }

    if (normSql === 'DELETE FROM notices') {
      await deleteAllInCollection(firestore, cols.notices());
      return { success: true };
    }

    if (normSql === 'SELECT COUNT(*) AS cnt FROM notices') {
      const snap = await cols.notices().get();
      return { cnt: snap.size };
    }

    if (/^SELECT \* FROM replies WHERE seat_key IN \([\s?,]+\)$/.test(normSql)) {
      const results = await queryWhereIn(cols.replies(), 'seat_key', params);
      return { results };
    }

    if (/^SELECT \* FROM replies WHERE notice_id IN \([\s?,]+\)$/.test(normSql)) {
      const results = await queryWhereIn(cols.replies(), 'notice_id', params);
      return { results };
    }

    if (
      normSql.startsWith('INSERT INTO replies (notice_id, seat_key, class_id, seat_no, option_index, edit_count, updated_at_ms)') &&
      normSql.includes('ON CONFLICT(notice_id, seat_key) DO UPDATE')
    ) {
      const [noticeId, seatKey, classId, seatNo, optionIndex, updatedAtMs] = params;
      const ref = cols.replies().doc(replyDocId(noticeId, seatKey));
      await firestore.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const prevCount = snap.exists ? Number(snap.data().edit_count || 0) : 0;
        tx.set(ref, {
          notice_id: String(noticeId),
          seat_key: String(seatKey),
          class_id: String(classId),
          seat_no: Number(seatNo),
          option_index: Number(optionIndex),
          edit_count: prevCount + 1,
          updated_at_ms: Number(updatedAtMs),
        });
      });
      return { success: true };
    }

    if (normSql.startsWith('INSERT INTO replies (notice_id, seat_key, class_id, seat_no, option_index, edit_count, updated_at_ms)')) {
      const [noticeId, seatKey, classId, seatNo, optionIndex, updatedAtMs] = params;
      await cols.replies().doc(replyDocId(noticeId, seatKey)).set({
        notice_id: String(noticeId),
        seat_key: String(seatKey),
        class_id: String(classId),
        seat_no: Number(seatNo),
        option_index: Number(optionIndex),
        edit_count: 1,
        updated_at_ms: Number(updatedAtMs),
      });
      return { success: true };
    }

    if (normSql === 'SELECT * FROM replies WHERE notice_id = ? AND seat_key = ?') {
      const snap = await cols.replies().doc(replyDocId(params[0], params[1])).get();
      return snap.exists ? snap.data() : null;
    }

    if (normSql === 'SELECT * FROM replies WHERE class_id = ?') {
      const snap = await cols.replies().where('class_id', '==', String(params[0])).get();
      return { results: snap.docs.map((d) => d.data()) };
    }

    if (normSql === 'SELECT * FROM replies') {
      const snap = await cols.replies().get();
      return { results: snap.docs.map((d) => d.data()) };
    }

    if (normSql === 'SELECT * FROM replies ORDER BY notice_id ASC, class_id ASC, seat_no ASC') {
      const snap = await cols.replies().get();
      const results = snap.docs
        .map((d) => d.data())
        .sort((a, b) => {
          const nCmp = String(a.notice_id).localeCompare(String(b.notice_id));
          if (nCmp !== 0) return nCmp;
          const cCmp = String(a.class_id).localeCompare(String(b.class_id));
          if (cCmp !== 0) return cCmp;
          return Number(a.seat_no) - Number(b.seat_no);
        });
      return { results };
    }

    if (normSql === 'SELECT COUNT(*) AS cnt FROM replies WHERE notice_id = ?') {
      const snap = await cols.replies().where('notice_id', '==', String(params[0])).get();
      return { cnt: snap.size };
    }

    if (normSql === 'DELETE FROM replies WHERE notice_id = ?') {
      const snap = await cols.replies().where('notice_id', '==', String(params[0])).get();
      if (!snap.empty) {
        await commitWriteOps(
          firestore,
          snap.docs.map((d) => ({ type: 'delete', ref: d.ref })),
        );
      }
      return { success: true };
    }

    if (normSql === 'DELETE FROM replies') {
      await deleteAllInCollection(firestore, cols.replies());
      return { success: true };
    }

    if (normSql === 'SELECT COUNT(*) AS cnt FROM replies') {
      const snap = await cols.replies().get();
      return { cnt: snap.size };
    }

    throw new Error(`Unsupported SQL in Firestore adapter: ${normSql}`);
  }

  function makePrepared(sql, params = []) {
    const normSql = normalizeSql(sql);
    return {
      _normSql: normSql,
      _params: params,
      bind(...nextParams) {
        return makePrepared(normSql, nextParams);
      },
      first() {
        return executeStatement(normSql, params, 'first');
      },
      all() {
        return executeStatement(normSql, params, 'all');
      },
      run() {
        return executeStatement(normSql, params, 'run');
      },
    };
  }

  async function batch(statements) {
    const fastOps = [];
    const results = [];
    for (const stmt of statements) {
      if (
        stmt._normSql.startsWith('INSERT INTO seat_tokens (seat_key, class_id, seat_no, token_hash, updated_at_ms)') &&
        !stmt._normSql.startsWith('INSERT OR IGNORE')
      ) {
        const [seatKey, classId, seatNo, tokenHash, updatedAtMs] = stmt._params;
        fastOps.push({
          type: 'set',
          ref: cols.seats().doc(safeDocId(seatKey)),
          data: {
            seat_key: String(seatKey),
            class_id: String(classId),
            seat_no: Number(seatNo),
            token_hash: String(tokenHash),
            updated_at_ms: Number(updatedAtMs),
          },
        });
      } else if (
        stmt._normSql.startsWith('INSERT INTO replies (notice_id, seat_key, class_id, seat_no, option_index, edit_count, updated_at_ms)') &&
        !stmt._normSql.includes('ON CONFLICT')
      ) {
        const [noticeId, seatKey, classId, seatNo, optionIndex, updatedAtMs] = stmt._params;
        fastOps.push({
          type: 'set',
          ref: cols.replies().doc(replyDocId(noticeId, seatKey)),
          data: {
            notice_id: String(noticeId),
            seat_key: String(seatKey),
            class_id: String(classId),
            seat_no: Number(seatNo),
            option_index: Number(optionIndex),
            edit_count: 1,
            updated_at_ms: Number(updatedAtMs),
          },
        });
      } else {
        if (fastOps.length > 0) {
          await commitWriteOps(firestore, fastOps.splice(0, fastOps.length));
        }
        results.push(await stmt.run());
      }
    }
    if (fastOps.length > 0) {
      await commitWriteOps(firestore, fastOps);
    }
    return results;
  }

  async function atomicRecordRateFailure(bucketKey, nowMs, windowMs, maxFails, lockMs) {
    const ref = cols.attempts().doc(safeDocId(bucketKey));
    return firestore.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const row = snap.exists ? snap.data() : null;
      let failCount = 1;
      let windowStart = nowMs;
      if (row) {
        const prevWindowStart = Number(row.window_start_ms);
        const prevLockedUntil = Number(row.locked_until_ms);
        if (prevLockedUntil <= nowMs && nowMs - prevWindowStart <= windowMs) {
          failCount = Number(row.fail_count) + 1;
          windowStart = prevWindowStart;
        }
      }
      const lockedUntil = failCount >= maxFails ? nowMs + lockMs : 0;
      tx.set(ref, {
        bucket_key: String(bucketKey),
        fail_count: failCount,
        window_start_ms: windowStart,
        locked_until_ms: lockedUntil,
      });
      if (lockedUntil > nowMs) {
        const minsLeft = Math.max(1, Math.ceil((lockedUntil - nowMs) / 60000));
        return { locked: true, minsLeft, remaining: 0 };
      }
      return { locked: false, minsLeft: 0, remaining: Math.max(0, maxFails - failCount) };
    });
  }

  return {
    prepare(sql) {
      return makePrepared(sql);
    },
    batch,
    atomicRecordRateFailure,
  };
}
