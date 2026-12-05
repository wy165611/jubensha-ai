import { SCRIPTS, scriptSummary } from './game.js';
import { serverAIInfo, generate } from './llm.js';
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
  async fetch(req, env) {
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
    if (p === '/api/health') return Response.json({ ok: true, scripts: Object.keys(SCRIPTS).length, ai: serverAIInfo(env) });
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
