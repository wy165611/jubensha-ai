// Provider tests: 百炼 request shape, model defaults/overrides, retry + Workers AI fallback,
// and that no API key ever reaches logs, client state, or /api/health.
import { build } from 'esbuild';
import { writeFileSync } from 'fs';

const bundle = async (entry, out) => {
  const r = await build({ entryPoints: [entry], bundle: true, format: 'esm', write: false, platform: 'node', loader: { '.html': 'text', '.css': 'text', '.txt': 'text' } });
  writeFileSync(out, r.outputFiles[0].text);
  return import(out);
};
const L = await bundle('src/llm.js', '/tmp/llm.bundle.mjs');
const R = await bundle('src/room.js', '/tmp/room.bundle.mjs');

let checks = 0, fails = 0;
const ok = (cond, msg) => { checks++; if (!cond) { fails++; console.log('FAIL', msg); } };
const SERVER_KEY = 'sk-SERVERSECRET-1234567890', ROOM_KEY = 'sk-ROOMSECRET-0987654321';
const logs = [];
const log = (...a) => logs.push(a.join(' '));
const fakeAI = { calls: 0, async run(model) { this.calls++; return { response: '我那会儿在后院锁门，没听见什么动静。' }; } };
const okBody = (text) => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: text } }] }) });
const errBody = (status) => ({ ok: false, status, json: async () => ({ error: { code: 'X' + status, message: 'nope ' + SERVER_KEY.slice(0, 0) } }) });
const P = { system: '你是剧本杀玩家。', user: '你昨晚在哪？' };

// 1) no key → Workers AI
{
  fakeAI.calls = 0;
  const env = { AI: fakeAI };
  ok(L.resolveRemote(env, {}, 'player') === null, 'no key resolves to null');
  const r = await L.generate({ env, roomLLM: {}, ...P, fetchImpl: async () => { throw new Error('should not fetch'); }, log });
  ok(r.provider === 'workers-ai' && fakeAI.calls === 1, 'no key uses Workers AI');
  ok(L.serverAIInfo(env).provider === 'workers-ai', 'health says workers-ai without key');
}
// 2) server key → request shape + default models
{
  const env = { AI: fakeAI, DASHSCOPE_API_KEY: SERVER_KEY };
  const seen = [];
  const fetchImpl = async (url, init) => { seen.push({ url, init, body: JSON.parse(init.body) }); return okBody('我在书房看账本。'); };
  const a = await L.generate({ env, roomLLM: {}, role: 'player', ...P, fetchImpl, log });
  const b = await L.generate({ env, roomLLM: {}, role: 'dm', ...P, fetchImpl, log });
  ok(a.provider === 'bailian' && b.provider === 'bailian', 'bailian answers');
  ok(seen[0].url === 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions', 'default Beijing URL');
  ok(seen[0].body.model === 'qwen3.8-flash' && seen[1].body.model === 'qwen3.7-plus', 'default player/dm models');
  ok(seen.every(s => s.body.enable_thinking === false && s.body.stream === false), 'enable_thinking=false top-level, non-stream');
  ok(seen[0].init.headers.Authorization === 'Bearer ' + SERVER_KEY, 'bearer server key');
  const info = L.serverAIInfo(env);
  ok(info.provider === 'bailian' && info.bailian.configured && info.bailian.host === 'dashscope.aliyuncs.com', 'health says bailian');
  ok(!JSON.stringify(info).includes('SECRET'), 'health has no key');
}
// 3) env overrides
{
  const env = { AI: fakeAI, DASHSCOPE_API_KEY: SERVER_KEY, DASHSCOPE_BASE_URL: 'https://ws123.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/', BAILIAN_PLAYER_MODEL: 'qwen3.7-flash', BAILIAN_DM_MODEL: 'qwen3.8-max' };
  const seen = [];
  const fetchImpl = async (url, init) => { seen.push({ url, body: JSON.parse(init.body) }); return okBody('好的。我在花园。'); };
  await L.generate({ env, roomLLM: {}, role: 'player', ...P, fetchImpl, log });
  await L.generate({ env, roomLLM: {}, role: 'dm', ...P, fetchImpl, log });
  ok(seen[0].url === 'https://ws123.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions', 'DASHSCOPE_BASE_URL honored');
  ok(seen[0].body.model === 'qwen3.7-flash' && seen[1].body.model === 'qwen3.8-max', 'model env overrides');
}
// 4) errors → one retry then fallback; auth errors don't retry
{
  const env = { AI: fakeAI, DASHSCOPE_API_KEY: SERVER_KEY };
  let n = 0; fakeAI.calls = 0;
  const r = await L.generate({ env, roomLLM: {}, ...P, fetchImpl: async () => { n++; return errBody(500); }, log });
  ok(n === 2 && r.provider === 'workers-ai' && fakeAI.calls === 1, '500 → retry once → Workers AI');
  n = 0;
  const r2 = await L.generate({ env, roomLLM: {}, ...P, fetchImpl: async () => { n++; return errBody(401); }, log });
  ok(n === 1 && r2.provider === 'workers-ai', '401 → no retry → Workers AI');
  n = 0;
  const hang = (url, init) => new Promise((_, rej) => { n++; init.signal.addEventListener('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; rej(e); }); });
  const r3 = await L.generate({ env, roomLLM: {}, ...P, fetchImpl: hang, log, timeoutMs: 50 });
  ok(n === 2 && r3.provider === 'workers-ai', 'timeout → retry once → Workers AI');
  n = 0;
  const r4 = await L.generate({ env, roomLLM: {}, ...P, fetchImpl: async () => { n++; if (n === 1) throw new Error('network'); return okBody('第二次成功了。'); }, log });
  ok(n === 2 && r4.provider === 'bailian', 'network error → retry succeeds');
}
// 5) room key/model/region override server; workers-ai choice skips remote
{
  const env = { AI: fakeAI, DASHSCOPE_API_KEY: SERVER_KEY };
  const seen = [];
  const fetchImpl = async (url, init) => { seen.push({ url, init, body: JSON.parse(init.body) }); return okBody('嗯，我在。'); };
  await L.generate({ env, roomLLM: { provider: 'bailian', key: ROOM_KEY, model: 'qwen3.8-max', region: 'singapore' }, role: 'dm', ...P, fetchImpl, log });
  ok(seen[0].init.headers.Authorization === 'Bearer ' + ROOM_KEY, 'room key overrides server key');
  ok(seen[0].url.startsWith('https://dashscope-intl.aliyuncs.com/'), 'room region singapore');
  ok(seen[0].body.model === 'qwen3.8-max', 'room model overrides');
  ok(L.resolveRemote(env, { provider: 'workers-ai' }) === null, 'workers-ai choice → no remote');
  ok(L.resolveRemote({ AI: fakeAI }, { provider: 'bailian', key: ROOM_KEY }).base === 'https://dashscope.aliyuncs.com/compatible-mode/v1', 'room key without server key works');
  ok(!L.modelLabel(env, { provider: 'bailian', key: ROOM_KEY }).includes('SECRET'), 'label has no key');
}
// 6) Room: key set via setModel never appears in any client state; logs clean
{
  const storage = new Map();
  const ctx = { blockConcurrencyWhile: async (f) => f(), storage: { get: async (k) => storage.get(k), put: async (k, v) => storage.set(k, v) } };
  const env = { AI: fakeAI, DASHSCOPE_API_KEY: SERVER_KEY };
  const room = new R.Room(ctx, env);
  await new Promise(r => setTimeout(r, 5));
  const scriptId = 'shenfu';
  await room.fetch(new Request('https://room/init', { method: 'POST', body: JSON.stringify({ code: 'ABCDE', scriptId, humans: 2 }) }));
  const sent = [];
  const ws = { send: (x) => sent.push(x) };
  const conn = { seat: null };
  room.sockets.set(ws, conn);
  await room.onMessage(ws, conn, JSON.stringify({ t: 'join', nick: '房主' }));
  await room.onMessage(ws, conn, JSON.stringify({ t: 'setModel', provider: 'bailian', token: ROOM_KEY, model: 'qwen3.8-max' }));
  ok(room.st.llm.key === ROOM_KEY && room.st.llm.provider === 'bailian', 'room stores key server-side');
  const v = JSON.stringify([room.view(0), room.view(null), room.view(1)]);
  await new Promise(r => setTimeout(r, 120));
  const all = v + sent.join('');
  ok(!all.includes('SECRET'), 'no key in client state / ws messages');
  ok(room.view(0).hasCustomModel === true && room.view(0).llmProvider === 'bailian', 'view exposes only provider + flag');
  // legacy ModelScope room migrates
  room.st.llm = { msToken: 'ms-OLDSECRET', msModel: '' };
  ok(room.roomLLM().provider === 'modelscope' && !JSON.stringify(room.view(0)).includes('SECRET'), 'legacy room migrates, no key leak');
  clearTimeout(room.bcTimer); clearTimeout(room.saveTimer); clearInterval(room.ticker);
}
ok(!logs.join('\n').includes('SECRET'), 'no key in logs');
console.log(`llm checks: ${checks}, failures: ${fails}`);
process.exit(fails ? 1 : 0);
