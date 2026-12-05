// Plays every script end to end against an in-memory Room (fast mode, stub Workers AI):
// join → draw (AI fills the empty seats) → every phase of the script's own flow → vote → reveal.
// Checks per-script phase lists, search rules (public-on-draw, kept-back cards, prerequisites, targeted search),
// that a human can play every seat count 1..players, and that reveal-only material arrives only at the reveal.
import { build } from 'esbuild';
import { writeFileSync } from 'fs';

const r = await build({ entryPoints: ['src/room.js'], bundle: true, format: 'esm', write: false, platform: 'node', loader: { '.html': 'text', '.css': 'text', '.txt': 'text' } });
writeFileSync('/tmp/room-flow.bundle.mjs', r.outputFiles[0].text);
const R = await import('/tmp/room-flow.bundle.mjs');
const g = await build({ entryPoints: ['src/game.js'], bundle: true, format: 'esm', write: false, platform: 'node' });
writeFileSync('/tmp/game-flow.bundle.mjs', g.outputFiles[0].text);
const G = await import('/tmp/game-flow.bundle.mjs');

let checks = 0, fails = 0;
const ok = (c, ...a) => { checks++; if (!c) { fails++; console.log('FAIL', ...a); } };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const fakeCtx = () => ({ blockConcurrencyWhile: (f) => f(), storage: { get: async () => null, put: async () => {} } });
const env = { AI: { run: async (model, o) => ({ response: o.messages[1].content.includes('第1行') ? '梁晏\n20:28—20:30\nQ07 Q08 Q04 Q01\n另封' : '我先听听大家怎么说。' }) } };

for (const s of Object.values(G.SCRIPTS)) {
  for (const humans of [1, Math.min(2, s.players), s.players]) {
    const room = new R.Room(fakeCtx(), env);
    await sleep(0);
    room.st = {
      code: 'T' + humans, scriptId: s.id, humans, fast: true, createdAt: 0, phase: 'lobby', phaseStartedAt: 0, phaseEndsAt: 0,
      players: [], messages: [], pms: [], clues: {}, votes: {}, voteAnswers: {}, introOrder: [], introIdx: 0,
      llm: { provider: 'workers-ai', key: '', model: '', region: '' }, aiStats: {}, aiChain: 0, lastPublicAt: 0, nudged: {}, result: null, aiSearchDone: {}
    };
    const socks = [];
    for (let h = 0; h < humans; h++) {
      const inbox = [];
      const ws = { send: (d) => inbox.push(JSON.parse(d)) };
      const conn = { seat: null };
      room.sockets.set(ws, conn);
      await room.onMessage(ws, conn, JSON.stringify({ t: 'join', nick: 'H' + h }));
      socks.push({ ws, conn, inbox });
    }
    const send = (k, m) => room.onMessage(socks[k].ws, socks[k].conn, JSON.stringify(m));
    await send(0, { t: 'start' });
    ok(room.st.phase === 'draw', s.id, 'not in draw');
    for (let h = 0; h < humans; h++) await send(h, { t: 'draw' });
    room.finishDraw();
    ok(room.st.players.length === s.players, s.id, humans, 'seats not filled by AI', room.st.players.length);
    ok(new Set(room.st.players.map(p => p.charId)).size === s.players, s.id, 'duplicate roles');
    ok(room.st.players.filter(p => p.isAI).length === s.players - humans, s.id, 'wrong AI count');
    ok(room.st.phase === s.flow[0].id, s.id, 'first phase', room.st.phase);
    if ((s.publicClues || []).length) ok(s.publicClues.every(c => room.st.clues[c.id] && room.st.clues[c.id].public), s.id, 'public clues not dealt at start');

    const seen = [];
    let guard = 0;
    while (room.st.phase !== 'reveal' && guard++ < 30) {
      const ph = room.st.phase; seen.push(ph);
      const kind = G.phaseKind(s, ph);
      const v = room.view(0);
      ok(v.phaseKind === kind && v.phases.length === s.flow.length + 3, s.id, ph, 'view phase info');
      ok(!v.result, s.id, ph, 'result before reveal');
      if (kind === 'search') {
        const def = G.phaseDef(s, ph);
        const round = def.round;
        const me = room.player(0);
        if (def.searches) ok(me.searchesLeft === def.searches, s.id, ph, 'searches per player', me.searchesLeft);
        const locked = s.rounds.find(x => x.round === round).clues.filter(c => c.requires && !room.st.clues[c.requires]);
        for (const c of locked) ok(!(v.locations.find(l => l.id === c.location) || { left: 0 }).left || s.rounds.find(x => x.round === round).clues.some(o => o.location === c.location && o.id !== c.id && !o.requires), s.id, ph, 'locked clue offered', c.id);
        let n = 0;
        while (room.player(0).searchesLeft > 0 && n++ < 10) {
          const vv = room.view(0);
          const loc = (vv.locations || []).find(l => l.left);
          if (!loc) break;
          const target = def.targeted ? loc.options[0].id : undefined;
          ok(!def.targeted || (loc.options && loc.options.length), s.id, ph, 'targeted options missing');
          socks[0].inbox.length = 0;
          await send(0, { t: 'search', location: loc.id, clueId: target });
          const res = socks[0].inbox.find(m => m.t === 'searchResult');
          ok(res && res.ok, s.id, ph, 'search failed', res && res.msg);
          if (res && res.ok) {
            if (target) ok(res.clue.id === target, s.id, ph, 'targeted search ignored');
            ok(!!room.st.clues[res.clue.id].public === !!s.search.autoPublic, s.id, ph, 'public-on-draw rule');
          }
        }
      }
      if (kind === 'vote') {
        const cand = G.voteCandidates(s);
        const qs = (s.vote && s.vote.questions) || [];
        for (let h = 0; h < humans; h++) {
          const answers = Object.fromEntries(qs.map(q => [q.id, q.type === 'choice' ? q.options[1] : (q.id === 'pages' ? 'Q07→Q08→Q04→Q01' : '下午三点前后')]));
          await send(h, { t: 'vote', charId: s.murderer, answers });
        }
        ok(Object.keys(room.st.votes).length >= humans, s.id, 'human votes not recorded');
        ok(cand.length >= s.characters.length, s.id, 'candidates');
        await sleep(5);
      }
      const before = room.st.phase;
      room.nextPhase();
      if (kind === 'search' && s.search.releaseLeftover === false) {
        const rc = s.rounds.find(x => x.round === G.phaseDef(s, before).round).clues;
        ok(rc.some(c => !room.st.clues[c.id]), s.id, before, 'kept-back cards were released');
      }
      if (kind === 'intro') { room.st.introIdx = room.st.introOrder.length; }
    }
    ok(JSON.stringify(seen) === JSON.stringify(s.flow.map(p => p.id)), s.id, humans, 'phase order', seen.join(','));
    ok(room.st.phase === 'reveal' && room.st.result, s.id, 'no reveal');
    const res = room.st.result;
    if (humans === s.players) ok(res.caught, s.id, 'all humans voted the murderer but not caught');
    ok(res.murdererCard && res.murdererCard.name, s.id, 'murderer card');
    if (s.mode === 'coop' && humans === s.players) ok(res.coop && res.coop.pagesRight === humans, s.id, 'coop page order check', JSON.stringify(res.coop));
    // reveal docs: refused before reveal (checked on a fresh room below), served now
    socks[0].inbox.length = 0;
    await send(0, { t: 'docs', which: 'reveal' });
    const d = socks[0].inbox.find(m => m.t === 'docs');
    ok(d && d.docs.length === (s.revealDocs || []).length, s.id, 'reveal docs not served at reveal');
    if (s.id === 'proofseven') {
      const han = room.st.players.find(p => p.charId === 'hanzhao');
      const book = room.view(han.seat).myChar.acts;
      ok(book.length === 2 && book[1].title.includes('R01'), s.id, 'R01 not unlocked for 韩照');
    }
  }
  // a room still in play never hands out reveal documents
  {
    const room = new R.Room(fakeCtx(), env);
    await sleep(0);
    room.st = { code: 'X', scriptId: s.id, humans: 1, fast: true, phase: s.flow[0].id, players: [{ seat: 0, nick: 'a', isAI: false, charId: s.characters[0].id }], messages: [], pms: [], clues: {}, votes: {}, llm: {}, aiStats: {}, nudged: {} };
    const inbox = []; const ws = { send: (x) => inbox.push(JSON.parse(x)) }; const conn = { seat: 0 };
    await room.onMessage(ws, conn, JSON.stringify({ t: 'docs', which: 'reveal' }));
    ok(!inbox.some(m => m.t === 'docs'), s.id, 'reveal docs served before reveal');
  }
  console.log(`${s.id.padEnd(12)} flow ${s.flow.map(p => p.id).join('→')} ok`);
}
// AI vote replies are parsed into candidate + answers
{
  const s = G.SCRIPTS.proofseven;
  const p = G.parseVoteReply(s, '第1行：梁晏\n第2行：20:28—20:30\n第3行：Q07、Q08、Q04、Q01\n第4行：另封', 'luqin');
  ok(p.target && p.target.id === 'liangyan' && p.answers.private === '另封' && G.pageOrderOf(p.answers.pages).join() === 'q07,q08,q04,q01', 'parseVoteReply', JSON.stringify(p));
}
console.log(`flow checks: ${checks}, failures: ${fails}`);
process.exit(fails ? 1 : 0);
