// The one module that touches data. Pages import from here and never speak to
// Firestore or GitHub themselves: every call carries the signed-in ID token to
// /api/admin, and the server decides what comes back.

import { auth } from './auth.js';

async function call(action, params) {
  const user = auth.currentUser;
  if (!user) {
    const e = new Error('signed_out');
    e.code = 'signed_out';
    throw e;
  }

  const idToken = await user.getIdToken();
  const res = await fetch('/api/admin', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({ a: action, idToken: idToken }, params || {}))
  });

  let data = null;
  try { data = await res.json(); } catch (e) { data = null; }

  if (!res.ok || !data || data.ok !== true) {
    const err = new Error((data && data.message) || ('HTTP ' + res.status));
    err.code = (data && data.code) || ('http_' + res.status);
    err.status = res.status;
    throw err;
  }
  return data;
}

export const db = {
  overview() { return call('overview'); },
  users(page, size) { return call('users', { page: page, size: size }); },
  user(uid) { return call('user', { uid: uid }); },
  errors(filters) { return call('errors', filters || {}); }
};

export { call };
