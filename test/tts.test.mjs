// Voice (TTS): casting, Markdown stripping, sentence splitting, the room's "only text that appeared here" gate,
// and the /api/tts no-key answer.
import { build } from 'esbuild';
import { writeFileSync, readFileSync, readdirSync } from 'fs';
import * as T from '../src/tts.js';

let checks = 0, fails = 0;
const ok = (c, ...a) => { checks++; if (!c) { fails++; console.log('FAIL', ...a); } };
const len = (s) => [...s].length;

// ---- voice assignment ----
const scripts = readdirSync('src/scripts').filter(f => f.endsWith('.json')).map(f => JSON.parse(readFileSync('src/scripts/' + f, 'utf8')));
for (const s of scripts) {
  const v = T.assignVoices(s);
  const v2 = T.assignVoices(JSON.parse(JSON.stringify(s)));
  ok(JSON.stringify(v) === JSON.stringify(v2), s.id, 'casting not deterministic');
  ok(v.dm.voice === T.DM_VOICE, s.id, 'dm voice');
  const voices = s.characters.map(c => v[c.id].voice);
  ok(new Set(voices).size === voices.length, s.id, 'duplicate voices', voices.join());
  ok(!voices.includes(T.DM_VOICE), s.id, 'character shares the narrator voice');
  for (const c of s.characters) {
    ok(T.ALL_VOICES.includes(v[c.id].voice), s.id, c.name, 'unknown voice', v[c.id].voice);
    const b = v[c.id].browser;
    ok(b.pitch >= 0.5 && b.pitch <= 1.8 && b.rate >= 0.8 && b.rate <= 1.2, s.id, c.name, 'browser params out of range', JSON.stringify(b));
    const g = T.genderOf(c);
    if (c.gender === '女') ok(g === 'f' && [...T.VOICE_POOLS['f-young'], ...T.VOICE_POOLS['f-adult'], ...T.VOICE_POOLS['f-old']].includes(v[c.id].voice), s.id, c.name, 'female got', v[c.id].voice);
    if (c.gender === '男') ok(g === 'm' && [...T.VOICE_POOLS['m-young'], ...T.VOICE_POOLS['m-adult'], ...T.VOICE_POOLS['m-old']].includes(v[c.id].voice), s.id, c.name, 'male got', v[c.id].voice);
  }
}
// age bands steer the pool: an old man gets an old voice when one is free
const oldMan = T.assignVoices({ id: 'x', characters: [{ id: 'a', name: '钱福', gender: '男', age: 55, card: '' }] });
ok(T.VOICE_POOLS['m-old'].includes(oldMan.a.voice), 'old man voice', oldMan.a.voice);
const girl = T.assignVoices({ id: 'x', characters: [{ id: 'a', name: '沈清婉', gender: '女', age: 19, card: '' }] });
ok(T.VOICE_POOLS['f-young'].includes(girl.a.voice), 'young woman voice', girl.a.voice);
ok(T.genderOf({ card: '主人侄女' }) === 'f' && T.genderOf({ card: '旅馆司机' }) === '', 'gender guess from public card');
// more characters than one pool: still distinct
const many = T.assignVoices({ id: 'big', characters: Array.from({ length: 8 }, (_, i) => ({ id: 'c' + i, name: 'N' + i, gender: '男', age: 30 })) });
ok(new Set(Object.values(many).map(x => x.voice)).size === 9, 'eight men + DM not distinct');

// ---- markdown stripping ----
const mdIn = '## 第一幕\n\n**沈先生**说：`今晚` 去了 [书房](http://x)。\n\n- 第一条\n- 第二条\n\n| 时间 | 地点 |\n|---|---|\n| 20:00 | 花园 |\n\n> 引用一句\n\n![图](a.svg)\n---';
const plain = T.stripMarkdown(mdIn);
ok(!/[#*`|>\[\]]/.test(plain), 'markdown left over:', plain);
ok(plain.includes('第一幕') && plain.includes('沈先生说：今晚 去了 书房。') && plain.includes('第二条') && plain.includes('20:00，花园') && plain.includes('引用一句'), 'markdown content lost:', plain);
ok(!plain.includes('http') && !plain.includes('a.svg'), 'urls spoken');

// ---- splitting ----
ok(T.splitText('').length === 0, 'empty split');
ok(JSON.stringify(T.splitText('你好。再见！')) === JSON.stringify(['你好。再见！']), 'short text one chunk');
const sentence = '这是一个测试句子，用来检查切分是否在句号处断开。';
const long = sentence.repeat(60);  // ~1500 chars
const parts = T.splitText(long, 500);
ok(parts.length >= 3 && parts.every(p => len(p) <= 500), 'chunks over limit', parts.map(len));
ok(parts.every(p => p.endsWith('。')), 'chunk not cut at sentence end');
ok(parts.join('') === long, 'split lost text');
const runon = '甲'.repeat(1300);
const rp = T.splitText(runon, 500);
ok(rp.every(p => len(p) <= 500) && rp.join('') === runon, 'run-on hard cut', rp.map(len));
const commas = ('一二三四五六七八九十，').repeat(120);
const cp = T.splitText(commas, 500);
ok(cp.every(p => len(p) <= 500 && p.endsWith('，')) && cp.join('') === commas, 'comma fallback', cp.map(len));
const sc = T.speechChunks('# 标题\n' + long + long);
ok(sc.every(p => len(p) <= T.TTS_MAX_CHARS) && len(sc.join('')) <= T.TTS_MSG_CAP + 2, 'message cap', len(sc.join('')));

// ---- provider info ----
ok(T.ttsInfo({}).provider === 'browser' && T.ttsInfo({ DASHSCOPE_API_KEY: 'sk-x' }).provider === 'bailian', 'ttsInfo');
ok(T.ttsModel({ BAILIAN_TTS_MODEL: 'qwen-tts' }) === 'qwen-tts' && T.ttsModel({}) === 'qwen3-tts-flash', 'model override');
ok(T.ttsEndpoint({}) === 'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation', 'endpoint');
ok(T.ttsEndpoint({ DASHSCOPE_BASE_URL: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1' }).startsWith('https://dashscope-intl.aliyuncs.com/api/v1/'), 'intl endpoint');

// ---- synthesize: request shape, response parsing, key never in errors ----
let seen = null;
const fakeOk = async (u, o) => { seen = { u, o: JSON.parse(o.body), auth: o.headers.Authorization }; return new Response(JSON.stringify({ output: { audio: { url: 'http://oss/x.wav', expires_at: 1 } } }), { status: 200 }); };
const r1 = await T.synthesize({ DASHSCOPE_API_KEY: 'sk-secret' }, '你好', 'Cherry', { fetchImpl: fakeOk });
ok(r1.url === 'http://oss/x.wav' && seen.o.model === 'qwen3-tts-flash' && seen.o.input.voice === 'Cherry' && seen.o.input.language_type === 'Chinese' && seen.auth === 'Bearer sk-secret', 'synth request', JSON.stringify(seen && seen.o));
try { await T.synthesize({ DASHSCOPE_API_KEY: 'sk-secret' }, '你好', 'Cherry', { fetchImpl: async () => new Response(JSON.stringify({ code: 'InvalidApiKey' }), { status: 401 }) }); ok(false, 'no throw'); }
catch (e) { ok(e.status === 401 && !String(e.message).includes('sk-secret'), 'synth error', e.message); }

// ---- room gate + worker endpoint (bundled like the flow test) ----
const rb = await build({ entryPoints: ['src/index.js'], bundle: true, format: 'esm', write: false, platform: 'node', loader: { '.html': 'text', '.css': 'text', '.txt': 'text' } });
writeFileSync('/tmp/index-tts.bundle.mjs', rb.outputFiles[0].text);
const W = await import('/tmp/index-tts.bundle.mjs');
const fakeCtx = () => ({ blockConcurrencyWhile: (f) => f(), storage: { get: async () => null, put: async () => {} } });
const room = new W.Room(fakeCtx(), {});
await new Promise(r => setTimeout(r, 0));
room.st = { code: 'ABCDE', scriptId: 'shenfu', humans: 1, fast: true, createdAt: 0, phase: 'lobby', phaseStartedAt: 0, phaseEndsAt: 0, players: [
  { seat: 0, token: 't', nick: 'H', isAI: false, charId: 'c1' }, { seat: 1, token: null, nick: 'AI', isAI: true, charId: scripts.find(s => s.id === 'shenfu').characters[1].id }],
  messages: [], pms: [], clues: {}, votes: {}, voteAnswers: {}, introOrder: [], introIdx: 0, llm: { provider: 'workers-ai' }, aiStats: {}, aiChain: 0, lastPublicAt: 0, nudged: {}, result: null, aiSearchDone: {} };
const mAI = room.addMsg(1, 'AI 的发言。'), mH = room.addMsg(0, '真人的发言。'), mD = room.dm('## 主持人\n开场。'), mP = room.addMsg(-1, '只对你说', 'private', { to: 0 }), mS = room.sys('系统');
const q = async (id) => { const r = await room.fetch(new Request('https://room/tts?id=' + id)); return { status: r.status, j: await r.json() }; };
let a = await q(mAI.id); ok(a.status === 200 && a.j.text === 'AI 的发言。' && a.j.voice === T.assignVoices(scripts.find(s => s.id === 'shenfu'))[room.st.players[1].charId].voice, 'AI message speakable', JSON.stringify(a));
a = await q(mD.id); ok(a.status === 200 && a.j.voice === T.DM_VOICE, 'DM message speakable');
for (const [m, why] of [[mH, 'human'], [mP, 'private'], [mS, 'system']]) { a = await q(m.id); ok(a.status === 403, why, 'should not be speakable', a.status); }
a = await q('nope'); ok(a.status === 404, 'unknown id');
room.st.ttsChars = T.TTS_ROOM_BUDGET; const mAI2 = room.addMsg(1, '再说一句。');
a = await q(mAI2.id); ok(a.status === 429 && a.j.reason === 'budget', 'budget');
a = await q(mAI.id); ok(a.status === 200, 'already-paid message replays after budget');
const v = room.view(0); ok(v.tts === 'browser' && v.voices && v.voices.dm.voice === T.DM_VOICE, 'view carries voices + provider');

// worker: no key → clear browser answer, not a 500; health reports provider
const env = { ROOM: { idFromName: (x) => x, get: () => ({ fetch: (u, o) => room.fetch(typeof u === 'string' ? new Request(u, o) : u) }) } };
let res = await W.default.fetch(new Request('https://h/api/tts', { method: 'POST', body: JSON.stringify({ code: 'ABCDE', id: mAI.id }) }), env, {});
let j = await res.json();
ok(res.status === 200 && j.ok === false && j.provider === 'browser' && j.reason === 'no_key', 'no-key answer', res.status, JSON.stringify(j));
res = await W.default.fetch(new Request('https://h/api/health'), env, {}); j = await res.json();
ok(j.tts && j.tts.provider === 'browser', 'health tts');
// with a key: the endpoint only voices room messages and returns playable URLs
globalThis.caches = { default: { match: async () => null, put: async () => {} } };
const realFetch = globalThis.fetch; let calls = 0;
globalThis.fetch = async (u, o) => { calls++; if (String(u).includes('multimodal-generation')) return new Response(JSON.stringify({ output: { audio: { url: 'http://oss/' + calls + '.wav', expires_at: 1 } } })); return new Response('wav'); };
const envK = { ...env, DASHSCOPE_API_KEY: 'sk-test' };
res = await W.default.fetch(new Request('https://h/api/tts', { method: 'POST', body: JSON.stringify({ code: 'ABCDE', id: mD.id }) }), envK, { waitUntil: () => {} }); j = await res.json();
ok(res.status === 200 && j.ok && j.provider === 'bailian' && j.parts.length === 1 && j.parts[0].startsWith('https://oss/'), 'bailian parts', JSON.stringify(j));
res = await W.default.fetch(new Request('https://h/api/tts', { method: 'POST', body: JSON.stringify({ code: 'ABCDE', id: mH.id }) }), envK, {}); j = await res.json();
ok(res.status === 403 && !j.ok && j.provider === 'browser', 'human message refused', res.status);
globalThis.fetch = async () => new Response(JSON.stringify({ code: 'Throttling' }), { status: 429 });
res = await W.default.fetch(new Request('https://h/api/tts', { method: 'POST', body: JSON.stringify({ code: 'ABCDE', id: mAI.id }) }), envK, {}); j = await res.json();
ok(res.status === 502 && j.provider === 'browser' && j.reason === 'tts_failed', 'upstream failure → browser', res.status);
globalThis.fetch = realFetch;

console.log(`tts: ${checks} checks, ${fails} failed`);
process.exit(fails ? 1 : 0);
