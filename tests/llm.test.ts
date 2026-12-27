import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../server/config.ts';
import { LlmClient } from '../server/ai/llm.ts';

const reply = (content: string) => Response.json({ choices: [{ message: { content } }] });
const client = () => new LlmClient(loadConfig({ GROQ_API_KEY: 'g', GROQ_MODEL: 'one-model', GEMINI_API_KEY: 'm' }));
afterEach(() => vi.unstubAllGlobals());

describe('LlmClient', () => {
  it('parses JSON, with or without a code fence', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply('```json\n{"allow": true}\n```')));
    expect(await client().json('s', {}, 1000)).toEqual({ allow: true });
  });
  it('moves to the next provider on 429 and rests the first', async () => {
    const fetch = vi.fn(async (url: string) => (url.includes('groq') ? new Response('', { status: 429, headers: { 'retry-after': '60' } }) : reply('{"ok":1}')));
    vi.stubGlobal('fetch', fetch);
    const llm = client();
    expect(await llm.json('s', {}, 1000)).toEqual({ ok: 1 });
    expect(await llm.json('s', {}, 1000)).toEqual({ ok: 1 });
    expect(fetch.mock.calls.filter(([u]) => u.includes('groq'))).toHaveLength(1);
  });
  it('returns null instead of throwing when everything fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url.includes('groq') ? reply('not json') : Promise.reject(new Error('down')))));
    expect(await client().json('s', {}, 1000)).toBeNull();
  });
  it('stops background calls at the daily budget, resets it at midnight UTC, and keeps serving fans', async () => {
    vi.useFakeTimers({ now: new Date('2026-01-01T23:59:00Z'), toFake: ['Date'] });
    try {
      vi.stubGlobal('fetch', vi.fn(async () => reply('{"ok":1}')));
      const llm = new LlmClient(loadConfig({ OPENROUTER_API_KEY: 'o', LLM_BACKGROUND_CALLS_PER_DAY: '1' }));
      const background = () => llm.json('s', {}, 1000, { background: true });
      expect(await background()).toEqual({ ok: 1 });
      expect(await background()).toBeNull();
      expect(await llm.json('s', {}, 1000)).toEqual({ ok: 1 });
      vi.setSystemTime(new Date('2026-01-02T00:00:01Z'));
      expect(await background()).toEqual({ ok: 1 });
    } finally {
      vi.useRealTimers();
    }
  });
  it('is unavailable without a key', () => expect(new LlmClient(loadConfig({})).available).toBe(false));
});

describe('config', () => {
  it('reads TRUST_PROXY as a switch or a number of proxies', () => {
    expect(['', 'false', '0', 'true', '1', '2'].map((v) => loadConfig({ TRUST_PROXY: v }).TRUST_PROXY)).toEqual([0, 0, 0, 1, 1, 2]);
    expect(() => loadConfig({ TRUST_PROXY: 'yes' })).toThrow();
  });
  it('refuses to start in production without a strong secret', () => {
    expect(() => loadConfig({ NODE_ENV: 'production' })).toThrow(/JWT_SECRET/);
    expect(() => loadConfig({ NODE_ENV: 'production', JWT_SECRET: 'short' })).toThrow(/JWT_SECRET/);
  });
});
