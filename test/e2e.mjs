// End-to-end test against a deployed instance: 2 human clients + AI fill, full flow to 复盘.
// usage: node test/e2e.mjs https://host [scriptId] [humans] [DEBUG_KEY]
import WebSocket from 'ws';
const BASE = process.argv[2] || 'http://localhost:8787';
const SCRIPT = process.argv[3] || 'shenfu';
const HUMANS = +(process.argv[4] || 2);
const KEY = process.argv[5] || '';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const r = await fetch(BASE + '/api/rooms', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scriptId: SCRIPT, humans: HUMANS, fast: true }) }).then(r => r.json());
log('room', r);
const code = r.code;

function client(nick, token) {
  return new Promise((res) => {
    const c = { nick, state: null, token, events: [] };
    const ws = new WebSocket(BASE.replace('http', 'ws') + '/ws/' + code + (token ? '?token=' + token : ''));
    c.ws = ws;
    c.send = (o) => ws.send(JSON.stringify(o));
    ws.on('message', (d) => {
      const m = JSON.parse(d);
      if (m.t === 'state') c.state = m.s;
      else if (m.t === 'welcome') c.token = m.token;
      else c.events.push(m);
      if (m.t === 'error') log(nick, 'ERROR', m.msg);
    });
    ws.on('open', () => res(c));
  });
}
const waitFor = async (fn, ms = 60000, label = '') => { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return true; await sleep(300); } log('TIMEOUT waiting', label); return false; };

const A = await client('小王');
A.send({ t: 'join', nick: '小王' });
await waitFor(() => A.token && A.state && A.state.me, 10000, 'A join');
let B = await client('小李');
B.send({ t: 'join', nick: '小李' });
await waitFor(() => B.token && B.state && B.state.me, 10000, 'B join');
log('joined; A host=', A.state.me.isHost, 'players=', A.state.players.length);

// reconnect test: drop B and reconnect with token
const bTok = B.token; B.ws.close(); await sleep(800);
B = await client('小李', bTok);
await waitFor(() => B.state && B.state.me && B.state.me.seat === 1, 10000, 'B reconnect');
log('B reconnected seat', B.state.me.seat);

A.send({ t: 'start' });
await waitFor(() => A.state.phase === 'draw', 10000, 'draw');
A.send({ t: 'draw' }); await sleep(300); B.send({ t: 'draw' });
await waitFor(() => A.state.phase === 'act1', 15000, 'act1');
log('act1. A is', A.state.myChar.name, '| B is', B.state.myChar.name, '| AI:', A.state.players.filter(p => p.isAI).map(p => p.name).join(','));
log('A sees acts:', A.state.myChar.acts.length, 'B view of A char secret?', JSON.stringify(B.state).includes(A.state.myChar.acts[0].text.slice(0, 20)));

const readyBoth = () => { A.send({ t: 'ready', value: true }); B.send({ t: 'ready', value: true }); };
await sleep(1500); readyBoth();
await waitFor(() => A.state.phase === 'intro', 15000, 'intro');
log('intro started');
// humans introduce when it's their turn
const introDone = await waitFor(() => {
  for (const c of [A, B]) {
    const s = c.state; if (s.phase !== 'intro' || !s.intro) continue;
    const cur = s.intro.order[s.intro.idx];
    if (cur === s.me.seat && !c._intro) { c._intro = true; c.send({ t: 'chat', text: `大家好，我是${s.myChar.name}。${s.myChar.card}` }); }
  }
  return A.state.phase !== 'intro';
}, 240000, 'intro done');
log('phase now', A.state.phase);
const pubMsgs = () => A.state.messages.filter(m => m.kind === 'public');
log('public msgs so far:', pubMsgs().length);
for (const m of pubMsgs()) log('  ', A.state.players.find(p => p.seat === m.from)?.name + '：' + m.text);

// discuss1: human talks, mentions an AI, and PMs an AI
const ai = A.state.players.find(p => p.isAI);
A.send({ t: 'chat', text: `${ai.name}，你今晚案发前后在哪里？` });
A.send({ t: 'pm', to: ai.seat, text: '私下说，你觉得谁最可疑？' });
B.send({ t: 'chat', text: '@DM 搜证的时候线索要怎么公开？' });
await sleep(30000);
log('discuss1 public msgs:', pubMsgs().length, 'A pms:', A.state.pms.length);
for (const m of A.state.pms) log('  PM', A.state.players.find(p => p.seat === m.from)?.name + '：' + m.text);
log('B sees A pm?', B.state.pms.some(m => m.text.includes('私下说')));
for (const m of A.state.messages.filter(m => m.kind === 'dm').slice(-3)) log('  DM：' + m.text);
readyBoth();
await waitFor(() => A.state.phase === 'search1', 20000, 'search1');
// search
for (const c of [A, B]) {
  for (let i = 0; i < 3; i++) {
    const locs = c.state.locations.filter(l => l.left);
    if (!locs.length || !c.state.me.searchesLeft) break;
    c.send({ t: 'search', location: locs[i % locs.length].id }); await sleep(700);
  }
}
await sleep(1500);
const myClue = A.state.clues.find(c => c.mine);
if (myClue) A.send({ t: 'publish', clueId: myClue.id });
await sleep(20000);
log('search1: A clues', A.state.clues.length, 'public', A.state.clues.filter(c => c.public).length, 'B clues', B.state.clues.length);
readyBoth();
await waitFor(() => A.state.phase === 'act2', 20000, 'act2');
log('act2: A acts', A.state.myChar.acts.length, 'all clues now', A.state.clues.length);
await sleep(2000); readyBoth();
await waitFor(() => A.state.phase === 'search2', 20000, 'search2');
for (const c of [A, B]) for (let i = 0; i < 3; i++) { const locs = c.state.locations.filter(l => l.left); if (!locs.length || !c.state.me.searchesLeft) break; c.send({ t: 'search', location: locs[0].id }); await sleep(700); }
await sleep(15000); readyBoth();
await waitFor(() => A.state.phase === 'discuss2', 20000, 'discuss2');
log('discuss2: clues visible to A', A.state.clues.length);
await sleep(20000); readyBoth();
await waitFor(() => A.state.phase === 'vote', 20000, 'vote');
const murderer = { shenfu: 'zhoushen', wusuo: 'laoqian', xueye: 'chenhao' }[SCRIPT];
for (const c of [A, B]) { const t = c.state.myChar.id === murderer ? c.state.script.characters.find(x => x.id !== murderer).id : murderer; c.send({ t: 'vote', charId: t }); }
await waitFor(() => A.state.phase === 'reveal', 90000, 'reveal');
const res = A.state.result;
log('REVEAL caught=', res && res.caught, 'tally', JSON.stringify(res && res.tally));
log('votes', JSON.stringify(res && res.votes));
log('total public msgs', pubMsgs().length);

if (KEY) {
  const dbg = await fetch(`${BASE}/api/rooms/${code}/debug?key=${KEY}`).then(r => r.json());
  const { SCRIPTS } = await import('/tmp/game.bundle.mjs');
  const s = SCRIPTS[SCRIPT];
  let leaks = 0;
  for (const p of dbg.prompts) {
    for (const o of s.characters.filter(c => c.id !== p.charId)) for (const a of o.acts) {
      const frag = a.text.slice(10, 40);
      if (p.system.includes(frag) || p.user.includes(frag)) { leaks++; log('LIVE LEAK', p.charId, '<-', o.id); }
    }
    if (p.system.includes(s.truth.slice(0, 30))) { leaks++; log('TRUTH LEAK', p.charId); }
  }
  log('live prompts checked', dbg.prompts.length, 'leaks', leaks);
}
A.ws.close(); B.ws.close();
process.exit(0);
