// Anti-spoiler tests for every script (the original three and the imported eight).
//  A. every AI player's prompt (full and the condensed Workers-AI version) holds only its own character's
//     unlocked text plus public info: never another character's book, never its own later acts,
//     never the truth / solution / review / reveal documents / answers / host clue notes, never another
//     seat's private clues;
//  B. the AI DM prompt never holds the truth;
//  C. the state each client receives before the reveal (Room.view) obeys the same rules;
//  D. the lobby summary (/api/scripts) carries no spoilers;
//  E. schema sanity: 3–8 players, ids, prerequisites, vote candidates.
import { build } from 'esbuild';
import { writeFileSync } from 'fs';

const bundle = async (entry, out) => {
  const r = await build({ entryPoints: [entry], bundle: true, format: 'esm', write: false, platform: 'node', loader: { '.html': 'text', '.css': 'text', '.txt': 'text' } });
  writeFileSync(out, r.outputFiles[0].text);
  return import(out);
};
const G = await bundle('src/game.js', '/tmp/game.bundle.mjs');
const R = await bundle('src/room.js', '/tmp/room-privacy.bundle.mjs');

let fails = 0, checks = 0;
const fail = (...a) => { fails++; console.log('LEAK', ...a); };
const ok = (c, ...a) => { checks++; if (!c) { fails++; console.log('FAIL', ...a); } };
// sentence-ish fragments long enough to be distinctive
const snippets = (t) => String(t || '').replace(/[*#>|`]/g, '').split(/[。！？\n；]/).map(x => x.trim()).filter(x => x.length >= 14);

const fakeCtx = () => ({ blockConcurrencyWhile: (f) => f(), storage: { get: async () => null, put: async () => {} } });

for (const s of Object.values(G.SCRIPTS)) {
  const perScript = { checks: 0, start: fails };
  // ---------- E. schema ----------
  ok(s.players >= G.MIN_PLAYERS && s.players <= G.MAX_PLAYERS, s.id, 'players out of 3–8');
  ok(s.characters.length === s.players, s.id, 'character count != players');
  const ids = G.allClues(s).map(c => c.id);
  ok(new Set(ids).size === ids.length, s.id, 'duplicate clue ids');
  for (const c of G.allClues(s)) if (c.requires) ok(ids.includes(c.requires), s.id, 'missing prerequisite', c.id);
  ok(G.voteCandidates(s).some(c => c.id === s.murderer), s.id, 'murderer not a vote candidate');
  ok(s.flow.every(p => p.seconds[0] > 0 && p.seconds[1] > 0), s.id, 'phase without duration');
  ok(s.flow.some(p => p.kind === 'vote'), s.id, 'no vote phase');

  // ---------- spoiler material (server-only) ----------
  const secretDocs = [s.truth, s.solution && s.solution.reasoning, ...(s.review || []), ...(s.revealDocs || []).map(d => d.md), ...Object.values(s.answers || {})];
  const notes = G.allClues(s).map(c => c.note).filter(Boolean);
  const markers = s.spoilerMarkers || [];
  // public corpus: anything every player may legitimately see
  const dmTexts = s.flow.flatMap(p => p.dm || []);
  const publicCorpus = [s.intro, s.premise, ...s.characters.map(c => c.card + (c.intro || '')), ...dmTexts, ...(s.docs || []).map(d => d.md), ...(s.publicClues || []).map(c => c.text + c.title)].join('\n');
  const allClueText = G.allClues(s).map(c => c.title + c.text).join('\n');
  const secretSnips = [...new Set(secretDocs.flatMap(snippets))];

  // ---------- D. lobby summary ----------
  {
    const sum = JSON.stringify(G.scriptSummary(s));
    for (const f of secretSnips) { checks++; if (sum.includes(f) && !publicCorpus.includes(f)) fail(s.id, 'SUMMARY', f.slice(0, 40)); }
    ok(!/isMurderer|murderer|truth|revealSecret/.test(sum), s.id, 'summary has spoiler keys');
  }

  // ---------- B. DM prompt ----------
  {
    const dmSecret = [...new Set([s.truth, s.solution && s.solution.reasoning, ...(s.review || []), ...Object.values(s.answers || {})].flatMap(snippets))];
    const st0 = { phase: s.flow[0].id, players: [], messages: [], pms: [], clues: {} };
    for (const ph of s.flow) {
      st0.phase = ph.id;
      for (const compact of [false, true]) {
        const dm = G.buildDMPrompt(s, st0, '谁是凶手？', '测试', { compact });
        const txt = dm.system + dm.user;
        // (reveal documents are excluded here: the host manual also holds the NPC answer lines the DM is meant to use;
        //  the NPC brief is checked separately below)
        for (const f of [...dmSecret, ...notes, ...markers, ...s.characters.flatMap(c => (c.book || []).flatMap(b => snippets(b.md)))]) {
          checks++;
          if (txt.includes(f) && !publicCorpus.includes(f) && !allClueText.includes(f)) fail(s.id, 'DM', ph.id, f.slice(0, 40));
        }
      }
    }
    // the DM's NPC brief itself must not carry the truth or the host-only markers
    for (const f of [...markers, ...dmSecret]) { checks++; if ((s.dmBrief || '').includes(f) && !publicCorpus.includes(f)) fail(s.id, 'DMBRIEF', f.slice(0, 40)); }
    // no NPC-brief line may single out the murderer (by full or given name) beyond what the public material says
    const mName = (G.voteCandidates(s).find(c => c.id === s.murderer) || {}).name || '';
    const nameKeys = [mName, mName.length === 3 ? mName.slice(1) : ''].filter(x => x.length >= 2);
    for (const line of (s.dmBrief || '').split(/[\n。；]/)) { checks++; if (nameKeys.some(k => line.includes(k)) && !publicCorpus.includes(line.trim())) fail(s.id, 'DMBRIEF-NAME', line.slice(0, 50)); }
  }

  // ---------- A + C. AI prompts and client views, every pre-reveal phase ----------
  for (const ph of ['draw', ...s.flow.map(p => p.id)]) {
    const unlocked = G.actsUnlocked(s, ph);
    const players = s.characters.map((c, i) => ({ seat: i, charId: c.id, isAI: i > 0, nick: 'p' + i, token: 't' + i, connected: true }));
    const clues = {};
    G.allClues(s).forEach((c, i) => { clues[c.id] = c.round === 0 ? { owner: null, public: true } : { owner: i % players.length, public: false }; });
    const st = { code: 'TEST1', scriptId: s.id, humans: 1, fast: false, phase: ph, phaseStartedAt: 0, phaseEndsAt: 0, players, messages: [], pms: [], clues, votes: {}, voteAnswers: {}, introOrder: [], introIdx: 0, llm: { provider: 'workers-ai', key: '', model: '', region: '' }, aiStats: {}, nudged: {}, result: null };

    const room = new R.Room(fakeCtx(), { AI: null });
    room.st = st;
    for (const p of players) {
      const own = s.characters.find(c => c.id === p.charId);
      const ownVisible = [...(own.book || []).filter(b => b.unlock <= unlocked).map(b => b.md), s.schema === 1 ? own.secret + own.hide + own.timeline : '', ...(s.aiRules || []), ...(own.objectives || []), own.dialogueStyle || ''].join('\n');
      const ownClues = Object.entries(clues).filter(([, i]) => i.owner === p.seat || i.public).map(([id]) => { const c = G.clueById(s, id); return c.title + c.text; }).join('\n');
      const allowed = publicCorpus + '\n' + ownVisible + '\n' + ownClues;
      const forbidden = [...secretSnips, ...notes, ...markers];
      for (const other of s.characters.filter(c => c.id !== p.charId)) {
        for (const b of other.book || []) forbidden.push(...snippets(b.md));
        if (s.schema === 1) forbidden.push(...snippets(other.secret), ...snippets(other.hide), ...snippets(other.timeline));
        forbidden.push(...snippets(other.revealSecret));
      }
      for (const b of (own.book || []).filter(b => b.unlock > unlocked)) forbidden.push(...snippets(b.md));
      for (const [id, info] of Object.entries(clues)) if (!info.public && info.owner !== p.seat) forbidden.push(G.clueById(s, id).text);
      const check = (where, text) => {
        for (const f of forbidden) {
          checks++;
          if (text.includes(f) && !allowed.includes(f)) fail(s.id, where, p.charId, ph, '->', f.slice(0, 40));
        }
      };
      if (p.isAI && ph !== 'draw') {
        for (const compact of [false, true]) {
          const pr = G.buildAIPrompt(s, st, p.seat, '测试', { compact });
          check(compact ? 'AI-COMPACT' : 'AI', pr.system + pr.user);
          if (compact) ok(pr.system.length + pr.user.length < R.CF_PROMPT_BUDGET + 6000, s.id, 'compact prompt too long', pr.system.length + pr.user.length);
        }
        if (G.phaseKind(s, ph) === 'vote') { const vp = G.buildVotePrompt(s, st, p.seat); check('VOTE', vp.system + vp.user); }
      }
      const view = JSON.stringify(room.view(p.seat));
      check('VIEW', view);
      checks++; if (/"isMurderer"|"murderer"|"revealSecret"|"truth"/.test(view)) fail(s.id, 'VIEW-KEY', ph);
    }
  }
  console.log(`${s.id.padEnd(12)} ${s.title}: ${fails - perScript.start ? 'LEAKS ' + (fails - perScript.start) : 'ok'}`);
}

// the Workers AI fallback really receives the condensed prompt for long scripts
{
  const s = G.SCRIPTS.proofseven;
  const players = s.characters.map((c, i) => ({ seat: i, charId: c.id, isAI: true }));
  const clues = Object.fromEntries(s.publicClues.map(c => [c.id, { owner: null, public: true }]));
  // a long-running table: 40 long public messages on top of the full evidence catalogue
  const messages = Array.from({ length: 40 }, (_, i) => ({ id: 'm' + i, kind: 'public', from: i % 6, text: '我把P07的交叉点又看了一遍，左边黑墨被红线压住，右边黑墨压住红线。'.repeat(6) }));
  const st = { phase: 'stations', players, messages, pms: [], clues };
  const full = G.buildAIPrompt(s, st, 3, '测试'), compact = G.buildAIPrompt(s, st, 3, '测试', { compact: true });
  let seen = null;
  const env = R.compactingEnv({ AI: { run: async (m, o) => { seen = o.messages; return { response: 'ok' }; } }, X: 1 }, compact);
  await env.AI.run('m', { messages: [{ role: 'system', content: full.system }, { role: 'user', content: full.user }], max_tokens: 10 });
  ok(seen && seen[0].content === compact.system && env.X === 1, 'compactingEnv did not swap the prompt');
  ok(full.system.length + full.user.length > R.CF_PROMPT_BUDGET, 'proofseven full prompt expected above the Workers AI budget', full.system.length + full.user.length);
  ok(compact.system.length + compact.user.length < R.CF_PROMPT_BUDGET, 'compact prompt not under budget', compact.system.length + compact.user.length);
}

console.log(`privacy checks: ${checks}, leaks: ${fails}`);
process.exit(fails ? 1 : 0);
