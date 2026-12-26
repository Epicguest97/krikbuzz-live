import { useEffect, useState } from 'react';
import { api, sessionStore } from './api.ts';

const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const toBytes = (key: string) => Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const STORAGE_KEY = 'krikbuzz.alerts';

export function AlertsButton({ matchId, needLogin }: { matchId: string; needLogin: () => void }) {
  const [on, setOn] = useState(false);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!supported) return;
    void navigator.serviceWorker.getRegistration().then(async (r) => setOn(!!(await r?.pushManager.getSubscription()) && localStorage.getItem(STORAGE_KEY) === matchId));
  }, [matchId]);
  if (!supported) return null;

  const toggle = async () => {
    if (!sessionStore.get()) return needLogin();
    setMessage('');
    setBusy(true);
    try {
      if (!on && (await Notification.requestPermission()) !== 'granted') return setMessage('Allow notifications in your browser settings to get wicket alerts.');
      const registration = await navigator.serviceWorker.getRegistration();
      if (!registration) return setMessage('Reload the page once, then turn alerts on.');
      const existing = await registration.pushManager.getSubscription();
      if (on) {
        if (existing) {
          await api.pushOff(existing.endpoint);
          await existing.unsubscribe();
        }
        localStorage.removeItem(STORAGE_KEY);
        setOn(false);
      } else {
        const { publicKey } = await api.pushKey();
        const sub = existing ?? (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toBytes(publicKey) }));
        await api.pushOn(matchId, sub.toJSON());
        localStorage.setItem(STORAGE_KEY, matchId);
        setOn(true);
      }
    } catch (err) {
      setMessage(`Alerts could not be changed. ${(err as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <span className="alerts">
      <button className="quiet" aria-pressed={on} disabled={busy} onClick={toggle}>{on ? 'Wicket alerts on' : 'Get wicket alerts'}</button>
      {message && <span className="alerts-message" role="alert">{message}</span>}
    </span>
  );
}
