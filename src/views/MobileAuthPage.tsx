import { useEffect, useState } from 'react';
import { ArrowLeftRight, Check, LogIn } from 'lucide-react';
import { mobileAuthCallbackUrl, parseMobileAuthParams } from '../lib/native';
import { requestGoogleAccessToken } from '../sync/firebase';
import { useT } from '../store/uiStore';

const home = import.meta.env.BASE_URL;

/**
 * Web sign-in bridge for the Orbit phone app (Capacitor): Google won't sign in inside the app,
 * so the app opens this page in the system browser. It signs in with Google here, then opens
 * the app again through its custom link with the access token.
 */
export function MobileAuthPage() {
  const tr = useT();
  const [authParams] = useState(() => (typeof window === 'undefined' ? null : parseMobileAuthParams(window.location.search)));
  const [busy, setBusy] = useState(false);
  const [returnUrl, setReturnUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const prev = document.title;
    document.title = tr('Sign in to the Orbit app');
    return () => {
      document.title = prev;
    };
  }, [tr]);

  const startSignIn = async () => {
    if (!authParams || busy) return;
    setBusy(true);
    setError(null);
    try {
      const accessToken = await requestGoogleAccessToken();
      const url = mobileAuthCallbackUrl(authParams.state, accessToken);
      setReturnUrl(url);
      window.location.href = url;
    } catch (e: any) {
      const code = e?.code as string | undefined;
      if (code !== 'auth/popup-closed-by-user') setError(e?.message ?? String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="connect-page">
      <div className="connect-card">
        <div className="connect-logos" aria-hidden="true">
          <img className="connect-logo" src={home + 'icons/icon-192.png'} alt="" />
        </div>
        {!authParams ? (
          <>
            <h1>{tr('Invalid sign-in link')}</h1>
            <p className="muted">{tr('Close this page and tap Sign in with Google inside the Orbit app again.')}</p>
          </>
        ) : returnUrl ? (
          <>
            <h1>
              <Check size={18} /> {tr('Signed in')}
            </h1>
            <p className="muted">{tr('If the Orbit app didn’t open by itself, tap the button below.')}</p>
            <div className="btn-row">
              <a className="btn primary" href={returnUrl}>
                <ArrowLeftRight size={15} /> {tr('Back to the Orbit app')}
              </a>
            </div>
          </>
        ) : (
          <>
            <h1>{tr('Sign in to the Orbit app')}</h1>
            <p className="muted">{tr('Choose your Google account in this browser to turn on cloud sync in the Orbit app.')}</p>
            <div className="btn-row">
              <button type="button" className="btn primary" disabled={busy} onClick={() => void startSignIn()}>
                <LogIn size={15} /> {tr('Sign in with Google')}
              </button>
            </div>
            {error && <div className="banner warn">{error}</div>}
          </>
        )}
      </div>
    </main>
  );
}
