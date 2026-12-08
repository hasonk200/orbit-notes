import { initializeApp, type FirebaseApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithCredential, signInWithPopup, signInWithRedirect, signOut, type Auth } from 'firebase/auth';
import { initializeFirestore, type Firestore } from 'firebase/firestore';
import { desktopGoogleSignIn, isCapacitor, isTauri, startAndroidGoogleSignIn, takeAndroidAuthToken, WEB_APP_URL } from '../lib/native';
import { useSync } from './state';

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

/** Finish a sign-in with a Google access token obtained elsewhere (desktop loopback, Android app link). */
export async function signInWithAccessToken(accessToken: string) {
  await signInWithCredential(fb().auth, GoogleAuthProvider.credential(null, accessToken));
}

/** Android app: the browser came back with a token through the app link (see startAndroidGoogleSignIn). */
export async function finishAndroidSignIn(url: string) {
  const accessToken = takeAndroidAuthToken(url);
  if (!accessToken) {
    useSync.setState({ signInPending: false, signInError: 'This sign-in link has expired. Tap Sign in with Google again.' });
    return;
  }
  try {
    await signInWithAccessToken(accessToken);
    useSync.setState({ signInPending: false, signInError: null });
  } catch (err: any) {
    useSync.setState({ signInPending: false, signInError: err?.message ?? String(err) });
  }
}

/** Main sign-in: Google's account window, the system browser on desktop and in the Android app. */
export async function signInWithGoogle() {
  if (isTauri()) {
    await signInWithAccessToken(await desktopGoogleSignIn(DESKTOP_AUTH_ORIGIN));
    return;
  }
  if (isCapacitor()) {
    // Firebase's redirect sign-in can't return to the app (it ends on https://localhost in the browser),
    // so the phone's browser signs in on Orbit's website and hands the token back through an app link.
    useSync.setState({ signInPending: true, signInError: null });
    startAndroidGoogleSignIn(WEB_APP_URL);
    return;
  }
  if (!googleClientId) return signInWithFirebasePopup();
  const accessToken = await requestGoogleAccessToken();
  await signInWithCredential(fb().auth, GoogleAuthProvider.credential(null, accessToken));
}

/** Alternative: Firebase's built-in popup (falls back to redirect if popups are blocked). */
export async function signInWithFirebasePopup() {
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
