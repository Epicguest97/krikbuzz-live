import { useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { api, sessionStore } from './api.ts';

interface Recognition {
  lang: string;
  onresult: (e: { results: { [i: number]: { [j: number]: { transcript: string } } } }) => void;
  onerror: (e: { error: string }) => void;
  onend: () => void;
  start(): void;
  stop(): void;
}
type SpeechWindow = { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
const Speech = (window as unknown as SpeechWindow).SpeechRecognition ?? (window as unknown as SpeechWindow).webkitSpeechRecognition;

const SUGGESTIONS = ['Who is the top scorer?', 'What do they need to win?', 'Who is the best bowler?', 'What happened in the last over?'];

export function Ask({ matchId, needLogin }: { matchId: string; needLogin: () => void }) {
  const session = useSyncExternalStore(sessionStore.subscribe, sessionStore.get);
  const [question, setQuestion] = useState('');
  const [log, setLog] = useState<{ q: string; a: string | null; failed?: boolean }[]>([]);
  const [listening, setListening] = useState(false);
  const [voiceError, setVoiceError] = useState('');
  const recognition = useRef<Recognition | null>(null);
  const busy = log[0]?.a === null;

  const ask = async (q: string, aloud = false) => {
    if (!session) return needLogin();
    if (!q.trim() || busy) return;
    setQuestion('');
    setLog((l) => [{ q, a: null }, ...l].slice(0, 20));
    const finish = (a: string, failed = false) => setLog((l) => [{ q, a, failed }, ...l.slice(1)]);
    try {
      const { answer } = await api.ask(matchId, q);
      finish(answer);
      if (aloud && 'speechSynthesis' in window) {
        const say = new SpeechSynthesisUtterance(answer);
        say.lang = 'en-IN';
        speechSynthesis.cancel();
        speechSynthesis.speak(say);
      }
    } catch (err) {
      finish((err as Error).message, true);
    }
  };

  const listen = () => {
    if (!session) return needLogin();
    if (listening) return recognition.current?.stop();
    setVoiceError('');
    const r = (recognition.current = new Speech!());
    r.lang = 'en-IN';
    r.onresult = (e) => void ask(e.results[0]![0]!.transcript, true);
    r.onerror = (e) =>
      setVoiceError(e.error === 'not-allowed' ? 'Allow the microphone in your browser settings to ask by voice.' : e.error === 'no-speech' ? "We didn't hear a question. Tap the microphone and try again." : 'Voice is not available right now. Type your question instead.');
    r.onend = () => setListening(false);
    r.start();
    setListening(true);
  };

  return (
    <div className="ask">
      <form className="composer" onSubmit={(e: FormEvent) => (e.preventDefault(), void ask(question))}>
        <label className="sr" htmlFor="ask-text">Question about this match</label>
        <input id="ask-text" value={question} maxLength={300} autoComplete="off" placeholder={listening ? 'Listening' : 'Ask about this match'} onChange={(e) => setQuestion(e.target.value)} />
        {Speech && (
          <button type="button" className={`mic ${listening ? 'mic-on' : ''}`} aria-pressed={listening} aria-label={listening ? 'Stop listening' : 'Ask by voice'} onClick={listen}>
            <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" d="M12 4a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V7a3 3 0 0 1 3-3ZM6 11.5a6 6 0 0 0 12 0M12 17.5V21" /></svg>
          </button>
        )}
        <button className="primary" disabled={busy || !question.trim()}>Ask</button>
      </form>
      {voiceError && <p className="error" role="alert">{voiceError}</p>}
      <ol className="answers" aria-live="polite" hidden={!log.length}>
        {log.map((l, i) => (
          <li key={log.length - i}>
            <p className="asked">{l.q}</p>
            <p className={l.failed ? 'error' : 'answer'}>{l.a ?? 'Checking the scorecard'}</p>
          </li>
        ))}
      </ol>
      <div className="suggestions">
        {SUGGESTIONS.map((s) => <button key={s} className="secondary" disabled={busy} onClick={() => ask(s)}>{s}</button>)}
      </div>
      <p className="hint">Answers come only from the balls recorded in this match.</p>
    </div>
  );
}
