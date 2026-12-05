// LLM providers for AI players and the DM.
// Primary: 阿里云百炼 (DashScope) via its OpenAI-compatible Chat Completions API.
// Fallback: the Workers AI binding (env.AI), so the table never goes silent.
// Keys are never logged, never returned to clients, never written into code/config.

import { cleanLLM } from './game.js';

export const BAILIAN_DEFAULT_BASE = 'https://dashscope.aliyuncs.com/compatible-mode/v1';
// Regions a host may pick for their own key in the lobby (keys are region-bound).
export const BAILIAN_REGIONS = {
  beijing: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  singapore: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
};
export const BAILIAN_DEFAULT_PLAYER_MODEL = 'qwen3.8-flash';
export const BAILIAN_DEFAULT_DM_MODEL = 'qwen3.7-plus';
export const MS_BASE = 'https://api-inference.modelscope.cn/v1';
export const MS_DEFAULT_MODEL = 'Qwen/Qwen3-235B-A22B-Instruct-2507';
export const CF_MODELS = ['@cf/qwen/qwen3.8-27b', '@cf/zai-org/glm-4.7-flash'];
export const PROVIDERS = ['bailian', 'modelscope', 'workers-ai'];
export const PROVIDER_LABEL = { bailian: '阿里云百炼', modelscope: '魔搭', 'workers-ai': 'Workers AI' };

const TIMEOUT = { player: 15000, dm: 20000 };

const str = (v) => (typeof v === 'string' ? v.trim() : '');

export function serverBailianBase(env) {
  const b = str(env && env.DASHSCOPE_BASE_URL);
  return (b || BAILIAN_DEFAULT_BASE).replace(/\/+$/, '');
}

// Which models / provider the server is configured for (no secrets).
export function serverAIInfo(env) {
  const hasKey = !!str(env && env.DASHSCOPE_API_KEY);
  let host = '';
  try { host = new URL(serverBailianBase(env)).host; } catch { host = 'invalid'; }
  return {
    provider: hasKey ? 'bailian' : 'workers-ai',
    bailian: {
      configured: hasKey,
      host,
      playerModel: str(env && env.BAILIAN_PLAYER_MODEL) || BAILIAN_DEFAULT_PLAYER_MODEL,
      dmModel: str(env && env.BAILIAN_DM_MODEL) || BAILIAN_DEFAULT_DM_MODEL,
    },
    fallback: { provider: 'workers-ai', models: CF_MODELS },
  };
}

// Resolve the remote (OpenAI-compatible) call for a room + role, or null for Workers AI only.
// roomLLM: { provider, key, model, region } as set by the host (key stays server-side).
export function resolveRemote(env, roomLLM = {}, role = 'player') {
  const provider = PROVIDERS.includes(roomLLM.provider) ? roomLLM.provider : 'bailian';
  if (provider === 'workers-ai') return null;
  if (provider === 'modelscope') {
    const key = str(roomLLM.key);
    if (!key) return null;
    return { provider, base: MS_BASE, key, model: str(roomLLM.model) || MS_DEFAULT_MODEL };
  }
  const info = serverAIInfo(env);
  const roomKey = str(roomLLM.key);
  const key = roomKey || str(env && env.DASHSCOPE_API_KEY);
  if (!key) return null;
  const base = roomKey && BAILIAN_REGIONS[roomLLM.region] ? BAILIAN_REGIONS[roomLLM.region] : serverBailianBase(env);
  const model = str(roomLLM.model) || (role === 'dm' ? info.bailian.dmModel : info.bailian.playerModel);
  return { provider, base, key, model, source: roomKey ? 'room' : 'server' };
}

// Human-readable label for the lobby chip (no secrets).
export function modelLabel(env, roomLLM = {}) {
  const r = resolveRemote(env, roomLLM, 'player');
  if (!r) {
    const why = (roomLLM.provider || 'bailian') === 'bailian' ? '（未配置百炼密钥）' : '';
    return 'Workers AI · ' + CF_MODELS[0].split('/').pop() + why;
  }
  if (r.provider === 'bailian') {
    const dm = resolveRemote(env, roomLLM, 'dm').model;
    return `阿里云百炼 · ${r.model}${dm !== r.model ? ' / DM ' + dm : ''}`;
  }
  return `${r.model}（魔搭）`;
}

async function callOpenAICompat(r, messages, maxTokens, timeoutMs, fetchImpl) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(r.base.replace(/\/+$/, '') + '/chat/completions', {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Authorization': 'Bearer ' + r.key, 'Content-Type': 'application/json' },
      // enable_thinking goes top-level for raw HTTP (DashScope docs); qwen3.8-* think by default.
      body: JSON.stringify({ model: r.model, messages, max_tokens: maxTokens, temperature: 0.8, stream: false, enable_thinking: false }),
    });
    if (!res.ok) {
      let code = '';
      try { const j = await res.json(); code = String((j.error && (j.error.code || j.error.type)) || j.code || '').slice(0, 60); } catch {}
      const e = new Error(`http ${res.status}${code ? ' ' + code : ''}`);
      e.status = res.status;
      throw e;
    }
    const j = await res.json();
    const t = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
    if (typeof t === 'string' && cleanLLM(t)) return t;
    throw new Error('empty');
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error('timeout');
    throw e;
  } finally { clearTimeout(timer); }
}

const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

// Returns { text, provider, model }. Throws only if every provider failed.
export async function generate({ env, roomLLM, role = 'player', system, user, maxTokens = 200, fetchImpl = fetch, log = console.log, timeoutMs }) {
  const messages = [{ role: 'system', content: system }, { role: 'user', content: user }];
  const r = resolveRemote(env, roomLLM, role);
  if (r) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const text = await callOpenAICompat(r, messages, maxTokens, timeoutMs || TIMEOUT[role] || TIMEOUT.player, fetchImpl);
        return { text, provider: r.provider, model: r.model };
      } catch (e) {
        // Only status / error code / model are logged — never the key or the prompt.
        log(`${r.provider} err`, role, r.model, String((e && e.message) || e).slice(0, 80));
        if (e && (e.status === 400 || e.status === 401 || e.status === 403 || e.status === 404)) break; // retry won't help
      }
    }
  }
  let lastErr;
  for (const model of CF_MODELS) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await withTimeout(env.AI.run(model, { messages, max_tokens: maxTokens + 60, temperature: 0.8, chat_template_kwargs: { enable_thinking: false } }), 30000);
        const t = res?.response ?? res?.choices?.[0]?.message?.content ?? res?.result?.response;
        const out = typeof t === 'string' ? t : JSON.stringify(t || '');
        if (cleanLLM(out)) return { text: out, provider: 'workers-ai', model };
        lastErr = new Error('empty');
      } catch (e) { lastErr = e; log('cf ai err', model, String((e && e.message) || e).slice(0, 80)); }
    }
  }
  throw lastErr || new Error('llm failed');
}
