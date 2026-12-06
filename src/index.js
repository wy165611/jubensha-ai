import { SCRIPTS, scriptSummary } from './game.js';
import { serverAIInfo, generate } from './llm.js';
import { ttsInfo, ttsModel, speechChunks, synthesize, sha256hex } from './tts.js';
import INDEX_HTML from './static/index.html';
import APP_CSS from './static/app.css';
import APP_JS from './static/app.js.txt';
const STATIC = {
  '/app.css': [APP_CSS, 'text/css; charset=utf-8'],
  '/app.js': [APP_JS, 'application/javascript; charset=utf-8'],
};
export { Room } from './room.js';

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const makeCode = () => Array.from({ length: 5 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const p = url.pathname;
    if (p === '/api/scripts') {
      return Response.json(Object.values(SCRIPTS).sort((a, b) => a.players - b.players).map(scriptSummary));
    }
    if (p === '/api/rooms' && req.method === 'POST') {
      const body = await req.json().catch(() => ({}));
      for (let i = 0; i < 5; i++) {
        const code = makeCode();
        const stub = env.ROOM.get(env.ROOM.idFromName(code));
        const r = await stub.fetch('https://room/init', { method: 'POST', body: JSON.stringify({ ...body, code }) });
        if (r.status === 409) continue;
        const j = await r.json();
        if (!j.ok) return Response.json(j, { status: 400 });
        return Response.json({ ok: true, code });
      }
      return Response.json({ ok: false, error: '创建失败，请重试' }, { status: 500 });
    }
    let m = p.match(/^\/api\/rooms\/([A-Z0-9]{5})(\/debug)?$/);
    if (m) {
      const stub = env.ROOM.get(env.ROOM.idFromName(m[1]));
      return stub.fetch('https://room/' + (m[2] ? 'debug' : 'info') + url.search);
    }
    m = p.match(/^\/ws\/([A-Z0-9]{5})$/);
    if (m) {
      const stub = env.ROOM.get(env.ROOM.idFromName(m[1]));
      return stub.fetch(req);
    }
    if (p === '/api/health') return Response.json({ ok: true, scripts: Object.keys(SCRIPTS).length, ai: serverAIInfo(env), tts: ttsInfo(env) });
    if (p === '/api/tts') return handleTTS(req, env, url, ctx);
    m = p.match(/^\/api\/tts\/a\/([0-9a-f]{64})\.wav$/);
    if (m) {
      const hit = await caches.default.match(new Request(url.origin + p)).catch(() => null);
      return hit || new Response('not cached', { status: 404 });
    }
    if (p === '/api/aitest' && env.DEBUG_KEY && url.searchParams.get('key') === env.DEBUG_KEY && url.searchParams.get('provider')) {
      // end-to-end check of the provider chain (bailian → workers-ai fallback); returns which one answered
      const role = url.searchParams.get('role') === 'dm' ? 'dm' : 'player';
      const t0 = Date.now();
      try {
        const r = await generate({ env, roomLLM: { provider: url.searchParams.get('provider') }, role, system: '你是剧本杀玩家，扮演民国管家，简短回答。', user: '你昨晚十点半在哪里？', maxTokens: 120 });
        return Response.json({ ms: Date.now() - t0, provider: r.provider, model: r.model, text: r.text });
      } catch (e) { return Response.json({ ms: Date.now() - t0, error: String(e && e.message || e) }); }
    }
    if (p === '/api/aitest' && env.DEBUG_KEY && url.searchParams.get('key') === env.DEBUG_KEY) {
      const model = url.searchParams.get('model') || '@cf/qwen/qwen3-30b-a3b-fp8';
      const t0 = Date.now();
      try {
        const r = await env.AI.run(model, { messages: [{ role: 'system', content: '你是剧本杀玩家，扮演民国管家，简短回答。' }, { role: 'user', content: '你昨晚十点半在哪里？ /no_think' }], max_tokens: 200, ...JSON.parse(url.searchParams.get('extra') || '{}') });
        return Response.json({ ms: Date.now() - t0, r });
      } catch (e) { return Response.json({ ms: Date.now() - t0, error: String(e) }); }
    }
    if (STATIC[p]) return new Response(STATIC[p][0], { headers: { 'content-type': STATIC[p][1], 'cache-control': 'public, max-age=60' } });
    return new Response(INDEX_HTML, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' } });
  }
};

// POST /api/tts {code, id} → { ok, provider: 'bailian', voice, parts: [url…] }
// Only messages that appeared in that room (AI seats / DM) can be voiced; the room picks the voice.
// Without a key, or on any failure, answers { ok:false, provider:'browser', reason } and the client speaks with Web Speech.
const TTS_HEADERS = { 'cache-control': 'no-store' };
const browserFallback = (reason, message, status = 200) => Response.json({ ok: false, provider: 'browser', reason, message }, { status, headers: TTS_HEADERS });
async function handleTTS(req, env, url, ctx) {
  const info = ttsInfo(env);
  if (req.method === 'GET') return Response.json({ ok: true, ...info, usage: 'POST {code, id} with the id of an AI/DM chat message in that room' }, { headers: TTS_HEADERS });
  if (req.method !== 'POST') return new Response('method not allowed', { status: 405 });
  if (info.provider !== 'bailian') return browserFallback('no_key', '服务器未配置百炼密钥（DASHSCOPE_API_KEY），请使用浏览器语音');
  const body = await req.json().catch(() => ({}));
  const code = String(body.code || '').toUpperCase(), id = String(body.id || '');
  if (!/^[A-Z0-9]{5}$/.test(code) || !/^[a-z0-9]{1,16}$/.test(id)) return browserFallback('bad_request', '需要房间号与消息 id', 400);
  const stub = env.ROOM.get(env.ROOM.idFromName(code));
  const r = await stub.fetch('https://room/tts?id=' + id);
  const j = await r.json().catch(() => ({}));
  if (!j.ok) return browserFallback(j.reason || 'denied', j.reason === 'budget' ? '本房间语音额度已用完，改用浏览器语音' : '这条消息不能合成语音', r.status === 200 ? 400 : r.status);
  const chunks = speechChunks(j.text);
  if (!chunks.length) return Response.json({ ok: true, provider: 'bailian', voice: j.voice, parts: [] }, { headers: TTS_HEADERS });
  const model = ttsModel(env);
  try {
    const parts = await Promise.all(chunks.map(async (text) => {
      const key = await sha256hex(`${model}|${j.voice}|${text}`);
      const local = `${url.origin}/api/tts/a/${key}.wav`;
      const hit = await caches.default.match(new Request(local)).catch(() => null);
      if (hit) return `/api/tts/a/${key}.wav`;
      const s = await synthesize(env, text, j.voice);
      // keep a copy in the edge cache so replays and other rooms with the same text cost nothing
      ctx && ctx.waitUntil((async () => {
        try {
          const a = await fetch(s.url);
          if (!a.ok) return;
          await caches.default.put(new Request(local), new Response(a.body, { headers: { 'content-type': 'audio/wav', 'cache-control': 'public, max-age=604800' } }));
        } catch {}
      })());
      return s.url.replace(/^http:\/\//, 'https://');   // temporary OSS URL (24 h) for this first play
    }));
    return Response.json({ ok: true, provider: 'bailian', model, voice: j.voice, parts }, { headers: TTS_HEADERS });
  } catch (e) {
    console.log('tts err', model, String((e && e.message) || e).slice(0, 80));   // never the key
    return browserFallback('tts_failed', '百炼语音合成失败，改用浏览器语音', 502);
  }
}
