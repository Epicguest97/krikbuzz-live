import type { Config } from '../config.ts';

interface Provider {
  name: string;
  url: string;
  key: string;
  model: string;
  extra: Record<string, unknown>;
  /** Skipped until this time after a failure. */
  restUntil: number;
}

export interface Llm {
  readonly available: boolean;
  /**
   * Returns the parsed JSON object, or null if no provider answered in time.
   * `background` calls (no fan is waiting) are the first to stop when quota is short.
   */
  json(system: string, input: unknown, timeoutMs: number, opts?: { background?: boolean }): Promise<Record<string, unknown> | null>;
}

/**
 * Groq, Gemini and OpenRouter all speak the OpenAI chat format, so one small client
 * covers them. They are tried in order, and one that is out of quota is rested.
 * Callers must always have an answer ready for null.
 */
export class LlmClient implements Llm {
  private providers: Provider[] = [];
  private background = { day: '', used: 0, max: 0 };

  constructor(c: Config) {
    this.background.max = c.LLM_BACKGROUND_CALLS_PER_DAY;
    const add = (name: string, url: string, key: string | undefined, model: string, extra: Record<string, unknown>) => {
      // Free quotas are counted per model, so a comma-separated list adds them up.
      if (key) for (const m of model.split(',')) this.providers.push({ name, url, key, model: m.trim(), extra: m.includes('gpt-oss') && name === 'groq' ? { reasoning_effort: 'low' } : extra, restUntil: 0 });
    };
    add('groq', 'https://api.groq.com/openai/v1', c.GROQ_API_KEY, c.GROQ_MODEL, {});
    add('gemini', 'https://generativelanguage.googleapis.com/v1beta/openai', c.GEMINI_API_KEY, c.GEMINI_MODEL, {});
    add('openrouter', 'https://openrouter.ai/api/v1', c.OPENROUTER_API_KEY, c.OPENROUTER_MODEL, { reasoning: { enabled: false } }); // thinking doubles the wait
  }

  get available() {
    return this.providers.some((p) => p.restUntil < Date.now());
  }

  get providerNames() {
    return this.providers.map((p) => p.name);
  }

  /** Free quotas reset at midnight UTC, so the day is counted in UTC. */
  private spendBackground() {
    const day = new Date().toISOString().slice(0, 10);
    if (this.background.day !== day) this.background = { ...this.background, day, used: 0 };
    return this.background.used++ < this.background.max;
  }

  async json(system: string, input: unknown, timeoutMs: number, opts: { background?: boolean } = {}) {
    if (opts.background && (!this.available || !this.spendBackground())) return null;
    // Commentary keeps to Gemini when it is there, so it cannot use up the fast, small Groq quota fans rely on.
    const gemini = this.providers.filter((p) => p.name === 'gemini');
    const providers = opts.background && gemini.length ? gemini : this.providers;
    const deadline = Date.now() + timeoutMs;
    for (const p of providers) {
      const left = deadline - Date.now();
      if (p.restUntil > Date.now() || left < 200) continue;
      try {
        const res = await fetch(`${p.url}/chat/completions`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${p.key}`, 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(left),
          body: JSON.stringify({
            model: p.model,
            messages: [
              { role: 'system', content: system },
              { role: 'user', content: JSON.stringify(input) },
            ],
            response_format: { type: 'json_object' },
            max_tokens: 2000,
            ...p.extra,
          }),
        });
        if (!res.ok) {
          const retry = Number(res.headers.get('retry-after')) * 1000;
          p.restUntil = Date.now() + (res.status === 429 ? Math.min(retry || 30_000, 600_000) : res.status < 500 ? 300_000 : 10_000);
          console.warn(`llm: ${p.name} returned ${res.status}, resting it`);
          continue;
        }
        const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
        const text = body.choices?.[0]?.message?.content ?? '';
        const parsed: unknown = JSON.parse(text.replace(/^\s*```(?:json)?|```\s*$/g, ''));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
      } catch (err) {
        console.warn(`llm: ${p.name} failed: ${(err as Error).message}`);
      }
    }
    return null;
  }
}
