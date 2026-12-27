import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, sessionStore } from './api.ts';

export type AuthMode = 'login' | 'signup';

/** Open whenever `asked` is set; the fan can still switch between the two forms. */
export function AuthDialog({ mode: asked, onClose }: { mode: AuthMode | null; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState<AuthMode>(asked ?? 'signup');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (asked) {
      setMode(asked);
      if (!ref.current?.open) ref.current?.showModal();
    } else ref.current?.close();
    setError('');
  }, [asked]);

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = Object.fromEntries(new FormData(e.currentTarget)) as { email: string; password: string; name: string };
    setBusy(true);
    setError('');
    try {
      sessionStore.set(await (mode === 'signup' ? api.signup(form) : api.login(form)));
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const label = mode === 'signup' ? 'Create account' : 'Log in';

  return (
    <dialog ref={ref} onClose={onClose} aria-labelledby="auth-title">
      <h2 id="auth-title">{label}</h2>
      <p className="hint">{mode === 'signup' ? 'Predict overs, chat with other fans and ask about the match.' : 'Your predictions and points are waiting.'}</p>
      <form onSubmit={submit}>
        {mode === 'signup' && <label>Name<input name="name" autoComplete="nickname" maxLength={40} required /></label>}
        <label>Email<input name="email" type="email" autoComplete="email" required /></label>
        <label>Password<input name="password" type="password" minLength={mode === 'signup' ? 6 : 1} autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} required /></label>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary wide" disabled={busy}>{busy ? 'One moment' : label}</button>
      </form>
      <button className="quiet wide" onClick={() => (setMode(mode === 'signup' ? 'login' : 'signup'), setError(''))}>
        {mode === 'signup' ? 'I already have an account' : 'I need an account'}
      </button>
      <button className="quiet wide" onClick={onClose}>Not now</button>
    </dialog>
  );
}
