// Verifies every AI player's prompt contains only its own character's private text,
// never another character's acts/secret/hide/timeline, and never the truth/review.
import { build } from 'esbuild';
import { writeFileSync } from 'fs';

const out = await build({ entryPoints: ['src/game.js'], bundle: true, format: 'esm', write: false, platform: 'node' });
writeFileSync('/tmp/game.bundle.mjs', out.outputFiles[0].text);
const G = await import('/tmp/game.bundle.mjs');

let fails = 0, checks = 0;
const snippets = (t) => String(t).split(/[。！？\n]/).map(x => x.trim()).filter(x => x.length >= 12);

for (const s of Object.values(G.SCRIPTS)) {
  for (const phase of ['intro', 'discuss2', 'vote']) {
    const players = s.characters.map((c, i) => ({ seat: i, charId: c.id, isAI: i > 0, nick: 'p' + i }));
    // give every clue to its own seat (private), none public, to test clue privacy too
    const clues = {};
    G.allClues(s).forEach((c, i) => { clues[c.id] = { owner: i % players.length, public: false }; });
    const st = { phase, players, messages: [], pms: [], clues };
    for (const p of players.filter(p => p.isAI)) {
      const pr = G.buildAIPrompt(s, st, p.seat, '测试');
      const text = pr.system + pr.user;
      const forbidden = [];
      for (const other of s.characters.filter(c => c.id !== p.charId)) {
        for (const a of other.acts) forbidden.push(...snippets(a.text));
        forbidden.push(...snippets(other.secret), ...snippets(other.hide), ...snippets(other.timeline));
      }
      forbidden.push(...snippets(s.truth), ...snippets(s.solution.reasoning), ...s.review.flatMap(snippets));
      // other players' private clues
      for (const [id, info] of Object.entries(clues)) if (info.owner !== p.seat) forbidden.push(G.clueById(s, id).text);
      for (const f of forbidden) {
        checks++;
        if (text.includes(f)) {
          // allow if the same sentence also legitimately appears in this character's own material or public intro
          const own = s.characters.find(c => c.id === p.charId);
          const ownText = own.acts.map(a => a.text).join('') + own.secret + own.hide + own.timeline + s.intro + s.characters.map(c => c.card).join('');
          const ownClues = Object.entries(clues).filter(([, i]) => i.owner === p.seat).map(([id]) => G.clueById(s, id).text).join('');
          if (!ownText.includes(f) && !ownClues.includes(f)) { fails++; console.log('LEAK', s.id, p.charId, phase, '->', f.slice(0, 40)); }
        }
      }
    }
    const dm = G.buildDMPrompt(s, st, '谁是凶手？', '测试');
    for (const f of [...snippets(s.truth), ...s.characters.flatMap(c => c.acts.flatMap(a => snippets(a.text)))]) {
      checks++; if ((dm.system + dm.user).includes(f)) { fails++; console.log('DM LEAK', s.id, f.slice(0, 40)); }
    }
  }
}
console.log(`privacy checks: ${checks}, leaks: ${fails}`);
process.exit(fails ? 1 : 0);
