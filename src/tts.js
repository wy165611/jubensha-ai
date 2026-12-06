// Voice (TTS) for AI players and the DM.
// Primary: 阿里云百炼 qwen3-tts-flash (non-realtime HTTP). Fallback: the browser's Web Speech API (client side).
// Pure helpers (voice assignment, Markdown stripping, splitting) are exported for tests.
// The key is never logged or returned; only status codes / error codes are logged.

export const TTS_DEFAULT_MODEL = 'qwen3-tts-flash';
export const TTS_PATH = '/api/v1/services/aigc/multimodal-generation/generation';
export const TTS_MAX_CHARS = 600;          // API limit per request (help.aliyun.com/zh/model-studio/qwen-tts-api)
export const TTS_CHUNK = 500;              // we pack sentences up to this, leaving headroom
export const TTS_MSG_CAP = 2400;           // longest message we will voice (longer text is truncated)
export const TTS_ROOM_BUDGET = 60000;      // characters of fresh synthesis per room (≈ 4.8 元 at 0.8 元/万字符)

// Mandarin system voices for qwen3-tts-flash (help.aliyun.com/zh/model-studio/qwen-tts-voice-list, checked 2026-12-06).
// Dialect voices (Jada, Dylan, Li, Marcus, Roy, Peter, Sunny, Eric, Rocky, Kiki), foreign-persona voices and child voices are
// left out so a 民国/现代 cast sounds like it belongs together.
export const DM_VOICE = 'Neil';            // 阿闻：平直、字正腔圆的新闻主持人
export const VOICE_POOLS = {
  'f-young': ['Cherry', 'Serena', 'Chelsie', 'Mia', 'Stella', 'Vivian', 'Momo'],
  'f-adult': ['Maia', 'Katerina', 'Elias', 'Bellona', 'Seren'],
  'f-old':   ['Katerina', 'Elias', 'Maia'],
  'm-young': ['Ethan', 'Moon', 'Nofish', 'Ryan'],
  'm-adult': ['Kai', 'Andre', 'Ryan', 'Moon'],
  'm-old':   ['Eldric Sage', 'Arthur', 'Vincent'],
};
export const ALL_VOICES = [...new Set(Object.values(VOICE_POOLS).flat().concat(DM_VOICE))];

function hash32(s) { let h = 2166136261; for (const c of String(s)) { h ^= c.codePointAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }

// Gender: the script's field, else a cautious guess from the public card / intro wording (never from private text).
export function genderOf(c) {
  const g = String(c.gender || '');
  if (/女/.test(g)) return 'f';
  if (/男/.test(g)) return 'm';
  const t = `${c.card || ''} ${c.intro || ''}`;
  if (/(女士|小姐|太太|夫人|侄女|女儿|姐|妹|娘|妈|婆|嫂|姑|姨|女)/.test(t)) return 'f';
  if (/(先生|少爷|老爷|侄子|儿子|哥|弟|叔|伯|爷|公子|男)/.test(t)) return 'm';
  return '';
}
export function ageBand(c) {
  const a = parseInt(c.age, 10);
  if (a) return a < 26 ? 'young' : a < 45 ? 'adult' : 'old';
  const t = `${c.card || ''} ${c.intro || ''}`;
  if (/(老|爷|婆|伯|长辈)/.test(t)) return 'old';
  if (/(少|学生|侄|小)/.test(t)) return 'young';
  return 'adult';
}

// Browser fallback colour per character: pitch/rate in the Web Speech ranges, plus a gender hint for picking a zh-CN voice.
function browserParams(g, band, h) {
  const base = { f: { young: 1.3, adult: 1.15, old: 1.0 }, m: { young: 0.95, adult: 0.85, old: 0.7 }, '': { young: 1.15, adult: 1.0, old: 0.85 } }[g][band];
  const jitter = ((h % 7) - 3) * 0.03;
  return { pitch: +Math.max(0.5, Math.min(1.8, base + jitter)).toFixed(2), rate: +(1.0 + (((h >>> 3) % 5) - 2) * 0.04).toFixed(2), gender: g };
}

// Deterministic, distinct-where-possible voice per character. Same script → same casting, every room, every client.
export function assignVoices(script) {
  const used = new Set([DM_VOICE]);
  const out = { dm: { voice: DM_VOICE, browser: { pitch: 1.0, rate: 1.0, gender: 'm', narrator: true } } };
  for (const c of script.characters || []) {
    const g = genderOf(c), band = ageBand(c);
    const h = hash32(`${script.id}:${c.id}`);
    const sexes = g ? [g, g === 'f' ? 'm' : 'f'] : (h & 1 ? ['f', 'm'] : ['m', 'f']);
    const bands = [band, ...['young', 'adult', 'old'].filter(b => b !== band)];
    const prefs = [];
    for (const sx of sexes) for (const b of bands) {
      const pool = VOICE_POOLS[`${sx}-${b}`]; const k = h % pool.length;
      prefs.push(...pool.slice(k), ...pool.slice(0, k));
    }
    const voice = prefs.find(v => !used.has(v)) || prefs[0];
    used.add(voice);
    out[c.id] = { voice, browser: browserParams(g, band, h) };
  }
  return out;
}

// Markdown → speakable plain text (headings, emphasis, links, images, tables, code, list markers, HTML).
export function stripMarkdown(src) {
  let t = String(src || '').replace(/\r/g, '');
  t = t.replace(/```[\s\S]*?```/g, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s*\|?[\s\-:|]+\|[\s\-:|]*$/gm, '')        // table separator rows
    .replace(/^\s*\|(.*)\|\s*$/gm, (m, row) => row.split('|').map(x => x.trim()).filter(Boolean).join('，') + '。')
    .replace(/^\s{0,3}#{1,6}\s+(.*)$/gm, '$1。')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*([-*+]|\d+[.、)])\s+/gm, '')
    .replace(/^\s*(-{3,}|\*{3,}|_{3,})\s*$/gm, '')
    .replace(/(\*\*|__)(.+?)\1/g, '$2').replace(/(\*|_)([^*_\n]+?)\1/g, '$2')
    .replace(/`([^`]+)`/g, '$1').replace(/~~(.+?)~~/g, '$1')
    .replace(/[#*`>|]/g, '');
  return t.split('\n').map(l => l.trim()).filter(Boolean).join('\n').replace(/([。！？!?])。/g, '$1').replace(/[ \t]+/g, ' ').trim();
}

// Split into chunks of at most `max` characters, at sentence ends where possible.
export function splitText(text, max = TTS_CHUNK) {
  const s = String(text || '').trim();
  if (!s) return [];
  const sentences = s.match(/[^。！？!?；;…\n]+[。！？!?；;…]*[”」』"']?|\n+/g) || [s];
  const out = []; let cur = '';
  const pushHard = (x) => { for (let i = 0; i < x.length; i += max) out.push(x.slice(i, i + max)); };
  for (let sen of sentences) {
    sen = sen.replace(/\n+/g, ' ');
    if (!sen.trim()) continue;
    if ([...cur].length + [...sen].length <= max) { cur += sen; continue; }
    if (cur.trim()) out.push(cur.trim());
    cur = '';
    if ([...sen].length > max) {
      // a run-on sentence: break at commas first, then hard-cut
      const parts = sen.match(/[^，,、：:]+[，,、：:]*/g) || [sen];
      for (const p of parts) {
        if ([...cur].length + [...p].length <= max) { cur += p; continue; }
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        if ([...p].length > max) pushHard(p); else cur = p;
      }
    } else cur = sen;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

// Prepare a chat message for speech: strip Markdown, cap length, split.
export function speechChunks(text, { cap = TTS_MSG_CAP, max = TTS_CHUNK } = {}) {
  let plain = stripMarkdown(text);
  if ([...plain].length > cap) plain = [...plain].slice(0, cap).join('') + '…';
  return splitText(plain, max);
}

export function ttsInfo(env) {
  const hasKey = !!(env && typeof env.DASHSCOPE_API_KEY === 'string' && env.DASHSCOPE_API_KEY.trim());
  return { provider: hasKey ? 'bailian' : 'browser', model: hasKey ? ttsModel(env) : null, fallback: 'browser' };
}
export function ttsModel(env) { return (env && typeof env.BAILIAN_TTS_MODEL === 'string' && env.BAILIAN_TTS_MODEL.trim()) || TTS_DEFAULT_MODEL; }
// Same host as the chat base URL (Beijing by default; Singapore if DASHSCOPE_BASE_URL points there).
export function ttsEndpoint(env) {
  let host = 'dashscope.aliyuncs.com';
  try { if (env && env.DASHSCOPE_BASE_URL) host = new URL(env.DASHSCOPE_BASE_URL).host; } catch {}
  return `https://${host}${TTS_PATH}`;
}

export async function sha256hex(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}

// One synthesis call → { url, expiresAt }. Throws Error with .status on failure.
export async function synthesize(env, text, voice, { fetchImpl = fetch, timeoutMs = 20000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(ttsEndpoint(env), {
      method: 'POST', signal: ctrl.signal,
      headers: { 'Authorization': 'Bearer ' + env.DASHSCOPE_API_KEY.trim(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: ttsModel(env), input: { text, voice, language_type: 'Chinese' } }),
    });
    let j = null; try { j = await res.json(); } catch {}
    const url = j && j.output && j.output.audio && j.output.audio.url;
    if (!res.ok || !url) {
      const e = new Error(`http ${res.status}${j && j.code ? ' ' + String(j.code).slice(0, 60) : ''}`);
      e.status = res.status; throw e;
    }
    return { url, expiresAt: (j.output.audio.expires_at || 0) * 1000 };
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error('timeout');
    throw e;
  } finally { clearTimeout(timer); }
}
