import { initializeApp, type FirebaseApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithCredential, signInWithPopup, signInWithRedirect, signOut, type Auth } from 'firebase/auth';
import { initializeFirestore, type Firestore } from 'firebase/firestore';
import { desktopGoogleSignIn, isCapacitor, isTauri, mobileGoogleSignIn, WEB_APP_URL } from '../lib/native';

import { firebaseConfig as config, firebaseConfigured, googleClientId, googleDirectAvailable } from './config';
export { firebaseConfigured, googleDirectAvailable };

let app: FirebaseApp | null = null;
let auth: Auth | null = null;
let fs: Firestore | null = null;

export function fb() {
  if (!firebaseConfigured) throw new Error('Firebase is not configured (.env.local is missing).');
  if (!app) {
    app = initializeApp(config as Record<string, string>);
    auth = getAuth(app);
    fs = initializeFirestore(app, {});
  }
  return { app: app!, auth: auth!, fs: fs! };
}

// ---------- Google Identity Services: Google's own sign-in window, no third-party cookies needed ----------

let gisLoading: Promise<void> | null = null;
function loadGis() {
  if ((window as any).google?.accounts?.oauth2) return Promise.resolve();
  gisLoading ??= new Promise<void>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      gisLoading = null;
      reject(new Error('Could not load Google sign-in. Check your connection or ad blocker.'));
    };
    document.head.appendChild(s);
  });
  return gisLoading;
}

const DESKTOP_AUTH_ORIGIN = WEB_APP_URL;

/** Request an OAuth access token via Google Identity Services. */
export async function requestGoogleAccessToken(): Promise<string> {
  if (!googleClientId) throw new Error('Google sign-in is not configured for this build.');
  await loadGis();
  return new Promise<string>((resolve, reject) => {
    const client = (window as any).google.accounts.oauth2.initTokenClient({
      client_id: googleClientId,
      scope: 'openid email profile',
      prompt: 'select_account',
      callback: (resp: any) =>
        resp?.access_token ? resolve(resp.access_token) : reject(new Error(resp?.error_description || resp?.error || 'Sign-in was cancelled.')),
      error_callback: (err: any) =>
        reject(Object.assign(new Error(err?.message || 'Sign-in window was closed.'), { code: err?.type === 'popup_closed' ? 'auth/popup-closed-by-user' : err?.type })),
    });
    client.requestAccessToken();
  });
}

/**
 * Phone app: a redirect inside the app ends up in Chrome at the app's internal address, which can't load,
 * so the Orbit website signs in in the system browser and opens the app again with the token.
 */
async function signInOnPhone() {
  const accessToken = await mobileGoogleSignIn(WEB_APP_URL);
  await signInWithCredential(fb().auth, GoogleAuthProvider.credential(null, accessToken));
}

/** Main sign-in: Google's account window, system browser loopback on desktop, or the website hand-off on phones. */
export async function signInWithGoogle() {
  if (isTauri()) {
    const accessToken = await desktopGoogleSignIn(DESKTOP_AUTH_ORIGIN);
    await signInWithCredential(fb().auth, GoogleAuthProvider.credential(null, accessToken));
    return;
  }
  if (isCapacitor()) return signInOnPhone();
  if (!googleClientId) return signInWithFirebasePopup();
  const accessToken = await requestGoogleAccessToken();
  await signInWithCredential(fb().auth, GoogleAuthProvider.credential(null, accessToken));
}

/** Alternative: Firebase's built-in popup (falls back to redirect if popups are blocked). */
export async function signInWithFirebasePopup() {
  if (isCapacitor()) return signInOnPhone();
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    await signInWithPopup(fb().auth, provider);
  } catch (err: any) {
    if (err?.code === 'auth/popup-blocked') {
      await signInWithRedirect(fb().auth, provider);
      return;
    }
    throw err;
  }
}

export async function signOutOfCloud() {
  await signOut(fb().auth);
}
