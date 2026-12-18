export class ApiError extends Error {
  constructor(message, status = 0, data = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

async function requestJson(url, { method = 'GET', body } = {}) {
  const init = {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: {
      Accept: 'application/json',
    },
  };

  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }

  let response;
  try {
    response = await fetch(url, init);
  } catch {
    throw new ApiError('無法連接伺服器，請檢查網絡連線後再試。', 0, null);
  }

  let data = null;
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    try {
      data = await response.json();
    } catch {
      data = null;
    }
  }

  if (!response.ok || (data && data.ok === false)) {
    const message =
      (data && typeof data.error === 'string' && data.error) ||
      (response.status === 401
        ? '登入狀態已過期或通行碼不正確，請重新輸入。'
        : response.status === 403
          ? '權限不足，無法執行此操作。'
          : response.status === 429
            ? '嘗試次數過多，請稍後再試。'
            : '伺服器暫時未能處理請求，請稍後再試。');
    throw new ApiError(message, response.status, data);
  }

  return data;
}

export const api = Object.freeze({
  getPublic() {
    return requestJson('/api/public');
  },

  getSession() {
    return requestJson('/api/auth/me');
  },

  loginStaff(codeOrPayload) {
    const body =
      typeof codeOrPayload === 'string'
        ? { code: codeOrPayload }
        : { code: codeOrPayload?.code ?? '' };
    return requestJson('/api/auth/login', { method: 'POST', body });
  },

  logoutStaff() {
    return requestJson('/api/auth/logout', { method: 'POST', body: {} });
  },

  bindParentSeat(seatCodeOrPayload) {
    const body =
      typeof seatCodeOrPayload === 'string'
        ? { seatCode: seatCodeOrPayload }
        : { seatCode: seatCodeOrPayload?.seatCode ?? '' };
    return requestJson('/api/parent/bind', { method: 'POST', body });
  },

  getMyReplies(seatGrantsOrPayload) {
    const body = Array.isArray(seatGrantsOrPayload)
      ? { seatGrants: seatGrantsOrPayload }
      : { seatGrants: seatGrantsOrPayload?.seatGrants ?? [] };
    return requestJson('/api/parent/my-replies', { method: 'POST', body });
  },

  submitReply(seatGrantOrPayload, noticeId, optionIndex) {
    const body =
      seatGrantOrPayload && typeof seatGrantOrPayload === 'object'
        ? seatGrantOrPayload
        : { seatGrant: seatGrantOrPayload, noticeId, optionIndex };
    return requestJson('/api/parent/reply', { method: 'POST', body });
  },

  getStaffDashboard(params) {
    const classId = typeof params === 'string' ? params : params?.classId;
    const qs = classId ? `?classId=${encodeURIComponent(classId)}` : '';
    return requestJson(`/api/staff/dashboard${qs}`);
  },

  createNotice(payload) {
    return requestJson('/api/staff/notices', { method: 'POST', body: payload });
  },

  updateNotice(idOrPayload, payload) {
    const isObj = idOrPayload && typeof idOrPayload === 'object';
    const id = isObj ? idOrPayload.id : idOrPayload;
    const body = isObj ? idOrPayload : (payload ?? {});
    return requestJson(`/api/staff/notices/${encodeURIComponent(String(id ?? ''))}`, {
      method: 'PATCH',
      body,
    });
  },

  deleteNotice(idOrPayload) {
    const id = idOrPayload && typeof idOrPayload === 'object' ? idOrPayload.id : idOrPayload;
    return requestJson(`/api/staff/notices/${encodeURIComponent(String(id ?? ''))}`, {
      method: 'DELETE',
    });
  },

  upsertException(payload) {
    return requestJson('/api/staff/exceptions', { method: 'POST', body: payload });
  },

  deleteException(idOrPayload) {
    const id = idOrPayload && typeof idOrPayload === 'object' ? idOrPayload.id : idOrPayload;
    return requestJson(`/api/staff/exceptions/${encodeURIComponent(String(id ?? ''))}`, {
      method: 'DELETE',
    });
  },

  updateSettings(payload) {
    return requestJson('/api/staff/settings', { method: 'PATCH', body: payload });
  },

  updateClassConfig(classIdOrPayload, payload) {
    const isObj = classIdOrPayload && typeof classIdOrPayload === 'object';
    const classId = isObj ? classIdOrPayload.classId : classIdOrPayload;
    const body = isObj ? classIdOrPayload : (payload ?? {});
    return requestJson(`/api/staff/classes/${encodeURIComponent(String(classId ?? ''))}`, {
      method: 'PATCH',
      body,
    });
  },

  resetSingleSeatCode(classIdOrPayload, seatNo) {
    const body =
      classIdOrPayload && typeof classIdOrPayload === 'object'
        ? classIdOrPayload
        : { classId: classIdOrPayload, seatNo };
    return requestJson('/api/staff/seats/reset', { method: 'POST', body });
  },

  generateClassSeatSlips(classIdOrPayload) {
    const body =
      typeof classIdOrPayload === 'string'
        ? { classId: classIdOrPayload }
        : { classId: classIdOrPayload?.classId ?? '' };
    return requestJson('/api/staff/seats/batch-generate', { method: 'POST', body });
  },

  resetStaffCode(slotIdOrPayload) {
    const body =
      typeof slotIdOrPayload === 'string'
        ? { slotId: slotIdOrPayload }
        : { slotId: slotIdOrPayload?.slotId ?? '' };
    return requestJson('/api/staff/codes/reset', { method: 'POST', body });
  },

  exportBackup() {
    return requestJson('/api/admin/backup');
  },

  wipeAll(confirmCodeOrPayload) {
    const body =
      typeof confirmCodeOrPayload === 'string'
        ? { confirmCode: confirmCodeOrPayload }
        : { confirmCode: confirmCodeOrPayload?.confirmCode ?? '' };
    return requestJson('/api/admin/wipe', { method: 'POST', body });
  },
});
