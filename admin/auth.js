// Sign-in for the admin section. This is the public Firebase web configuration
// (the same one every Firebase web app ships with); it is not a secret and it
// grants nothing on its own. Every read is checked on the server.

import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.5/firebase-app.js';
import {
  getAuth,
  onAuthStateChanged,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  setPersistence,
  browserLocalPersistence,
  signOut
} from 'https://www.gstatic.com/firebasejs/10.12.5/firebase-auth.js';

const config = {
  apiKey: 'AIzaSyD5YGz5K5Cu5ecRQMnwXUpxlaTj3nwx9-g',
  authDomain: 'wacherapp.firebaseapp.com',
  projectId: 'wacherapp'
};

const app = initializeApp(config);
export const auth = getAuth(app);

// Stay signed in between visits; this is the admin's own browser.
setPersistence(auth, browserLocalPersistence).catch(() => {});

export function watchUser(callback) {
  return onAuthStateChanged(auth, callback);
}

// A popup is the normal path. A browser that blocks it falls back to a
// full-page redirect, which comes back through getRedirectResult below.
export async function signIn() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    await signInWithPopup(auth, provider);
  } catch (e) {
    const code = String((e && e.code) || '');
    if (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment') {
      await signInWithRedirect(auth, provider);
      return;
    }
    throw e;
  }
}

export async function finishRedirect() {
  try { await getRedirectResult(auth); } catch (e) { return e; }
  return null;
}

export function signOutNow() {
  return signOut(auth);
}

// What the page should say for a sign-in that did not go through.
export function signInMessage(e) {
  const code = String((e && e.code) || '');
  if (code === 'auth/unauthorized-domain') {
    return {
      title: 'الدومين ده مش مسجّل في Firebase',
      body: 'افتح Firebase → Authentication → Settings → Authorized domains وضيف wacher-app.vercel.app، وبعدها جرّب تاني.'
    };
  }
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return { title: 'اتقفلت نافذة الدخول', body: 'جرّب زرار الدخول تاني.' };
  }
  if (code === 'auth/operation-not-allowed') {
    return {
      title: 'الدخول بجوجل مش مفعّل',
      body: 'افتح Firebase → Authentication → Sign-in method وفعّل Google.'
    };
  }
  if (code === 'auth/network-request-failed') {
    return { title: 'مشكلة في الشبكة', body: 'الطلب ما وصلش. جرّب تاني.' };
  }
  return { title: 'الدخول ما تمّش', body: code || String((e && e.message) || e) };
}
