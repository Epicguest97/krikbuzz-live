import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { api, sessionStore } from './api.ts';
import type { MatchView } from './matchStore.ts';

export function Chat({ view, needLogin }: { view: MatchView; needLogin: () => void }) {
  const session = useSyncExternalStore(sessionStore.subscribe, sessionStore.get);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const list = useRef<HTMLOListElement>(null);
  const pinned = useRef(true);

  // Follow new messages only while the fan is already at the bottom.
  useEffect(() => {
    const el = list.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [view.chat]);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim() || busy) return;
    const sent = text;
    setBusy(true);
    setError('');
    // Clear now, not on success, or anything typed while sending would be lost.
    setText('');
    pinned.current = true;
    try {
      await api.say(view.match!.id, sent);
    } catch (err) {
      setText((typed) => typed || sent);
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="chat">
      {view.chat.length ? (
        <ol ref={list} className="chat-list" role="log" aria-label="Fan chat" tabIndex={0}
          onScroll={(e) => (pinned.current = e.currentTarget.scrollHeight - e.currentTarget.scrollTop - e.currentTarget.clientHeight < 60)}>
          {view.chat.map((m) => (
            <li key={m.id} className={m.userId === session?.user.id ? 'mine' : undefined}>
              <b>{m.name}</b>
              <p>{m.text}</p>
            </li>
          ))}
        </ol>
      ) : (
        <div className="empty"><h3>Nobody has said anything yet</h3><p>Start the conversation about this match.</p></div>
      )}
      {session ? (
        <form className="composer" onSubmit={send}>
          <label className="sr" htmlFor="chat-text">Message</label>
          <input id="chat-text" value={text} maxLength={300} autoComplete="off" placeholder="Say something about the match" onChange={(e) => setText(e.target.value)} />
          <button className="primary" disabled={busy || !text.trim()}>{busy ? 'Sending' : 'Send'}</button>
        </form>
      ) : (
        <button className="primary wide" onClick={needLogin}>Log in to chat</button>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  );
}
