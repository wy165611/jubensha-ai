// Pure game helpers: script loading/normalising, per-script flow, public views, AI prompt construction.
// Spoiler rule: truth / murderer / solution / review / revealDocs / answers / clue notes stay server-side;
// nothing here may put them into an AI non-murderer prompt or a pre-reveal client view.
import shenfu from './scripts/shenfu.json';
import wusuo from './scripts/wusuo.json';
import xueye from './scripts/xueye.json';
import shouyan from './scripts/shouyan.json';
import proofseven from './scripts/proofseven.json';
import rkYuye from './scripts/rk-yuye.json';
import rkBailu from './scripts/rk-bailu.json';
import rkWugang from './scripts/rk-wugang.json';
import rkHuafang from './scripts/rk-huafang.json';
import rkChaoxi from './scripts/rk-chaoxi.json';
import rkFanchang from './scripts/rk-fanchang.json';

export const MIN_PLAYERS = 3, MAX_PLAYERS = 8;

// ---------- legacy (schema 1) flow: the original three scripts keep exactly this flow ----------
export const LEGACY_PHASES = ['act1', 'intro', 'discuss1', 'search1', 'act2', 'search2', 'discuss2', 'vote'];
const LEGACY_LABEL = { act1: '第一幕', intro: '自我介绍', discuss1: '公聊', search1: '第一轮搜证', act2: '第二幕', search2: '第二轮搜证', discuss2: '终局讨论', vote: '投票指认' };
// seconds: [normal, fast]
const LEGACY_SECONDS = { act1: [300, 45], intro: [600, 150], discuss1: [480, 75], search1: [360, 75], act2: [300, 45], search2: [360, 75], discuss2: [480, 75], vote: [180, 60] };
const LEGACY_KIND = { act1: 'read', intro: 'intro', discuss1: 'discuss', search1: 'search', act2: 'read', search2: 'search', discuss2: 'discuss', vote: 'vote' };

function legacyFlow(s) {
  const d = s.dm;
  const dm = {
    act1: [d.opening, s.acts[0].dm], intro: [d.intro], discuss1: [d.discuss1], search1: [d.search1],
    act2: [d.act2, s.acts[1].dm], search2: [d.search2], discuss2: [d.discuss2], vote: [d.vote]
  };
  return LEGACY_PHASES.map(id => ({
    id, label: LEGACY_LABEL[id], kind: LEGACY_KIND[id], seconds: LEGACY_SECONDS[id], dm: dm[id],
    unlock: id === 'act1' ? 1 : id === 'act2' ? 2 : undefined,
    round: id === 'search1' ? 1 : id === 'search2' ? 2 : undefined,
    chatty: id === 'act2', legacy: true
  }));
}

/** Bring both schemas to one runtime shape. Legacy text is not altered. */
export function normalizeScript(raw) {
  const s = { ...raw };
  if (!raw.schema) {
    s.schema = 1;
    s.mode = 'whodunit';
    s.genre = raw.theme;
    s.durationMinutes = [90, 90];
    s.source = { original: true, title: raw.title, author: '本项目原创', repo: 'wy165611/jubensha-ai', url: 'https://github.com/wy165611/jubensha-ai', license: 'AGPL-3.0' };
    s.flow = legacyFlow(raw);
    s.characters = raw.characters.map(c => ({ ...c, book: c.acts.map((a, i) => ({ title: a.title, md: a.text, unlock: i + 1, plain: true })) }));
    s.docs = []; s.publicClues = []; s.search = { autoPublic: false, releaseLeftover: true };
    s.vote = { title: '投票指认', questions: [] }; s.aiRules = []; s.dmBrief = ''; s.revealDocs = []; s.answers = {};
  } else {
    s.flow = raw.flow.map(p => ({ ...p, seconds: [Math.round(p.minutes * 60), p.fastSeconds || Math.max(45, Math.round(p.minutes * 12))] }));
  }
  s.phaseIds = ['lobby', 'draw', ...s.flow.map(p => p.id), 'reveal'];
  s.timedMinutes = Math.round(s.flow.reduce((a, p) => a + p.seconds[0], 0) / 60);
  return s;
}

const RAW = [shenfu, wusuo, xueye, shouyan, proofseven, rkYuye, rkBailu, rkWugang, rkHuafang, rkChaoxi, rkFanchang];
export const SCRIPTS = Object.fromEntries(RAW.map(r => { const s = normalizeScript(r); return [s.id, s]; }));

// ---------- flow helpers ----------
export function phaseDef(s, id) { return s.flow.find(p => p.id === id) || null; }
export function phaseKind(s, id) {
  if (id === 'lobby' || id === 'draw' || id === 'reveal') return id;
  const p = phaseDef(s, id); return p ? p.kind : null;
}
export function phaseLabel(s, id) {
  if (id === 'lobby') return '等待入场'; if (id === 'draw') return '抽取身份'; if (id === 'reveal') return '复盘';
  const p = phaseDef(s, id); return p ? p.label : id;
}
export function phasesOf(s) { return s.phaseIds.map(id => ({ id, label: phaseLabel(s, id), kind: phaseKind(s, id) })); }
export function actsUnlocked(s, phase) {
  if (phase === 'reveal') return Math.max(1, ...s.flow.map(p => p.unlock || 0));
  const i = s.phaseIds.indexOf(phase);
  let u = 0;
  for (const p of s.flow) { if (s.phaseIds.indexOf(p.id) <= i && p.unlock) u = Math.max(u, p.unlock); }
  return u;
}
export function roundOf(s, phase) { const p = phaseDef(s, phase); return p && p.kind === 'search' ? (p.round || 0) : 0; }
export function maxUnlock(s) { return Math.max(1, ...s.flow.map(p => p.unlock || 0)); }
export const isChatPhase = (s, phase) => ['read', 'intro', 'discuss', 'search', 'vote'].includes(phaseKind(s, phase));
export const isDiscussPhase = (s, phase) => ['discuss', 'search'].includes(phaseKind(s, phase));
/** phases where AI players answer humans in public */
export function aiRepliesIn(s, phase) {
  const p = phaseDef(s, phase); if (!p) return false;
  return p.kind === 'discuss' || p.kind === 'search' || p.kind === 'vote' || (p.kind === 'read' && !!p.chatty);
}

// ---------- public summaries ----------
export function scriptSummary(s) {
  return {
    id: s.id, title: s.title, players: s.players, theme: s.theme, genre: s.genre, premise: s.premise, duration: s.duration,
    durationMinutes: s.durationMinutes, timedMinutes: s.timedMinutes, mode: s.mode, schema: s.schema,
    source: { title: s.source.title, author: s.source.author, repo: s.source.repo, url: s.source.url, license: s.source.license, original: !!s.source.original },
    flow: s.flow.map(p => ({ id: p.id, label: p.label, minutes: Math.round(p.seconds[0] / 60) })),
    characters: s.characters.map(publicCard)
  };
}
export function publicCard(c) {
  return { id: c.id, name: c.name, gender: c.gender || '', age: c.age || '', card: c.card };
}
export function voteCandidates(s) {
  return (s.vote && s.vote.candidates) || s.characters.map(c => ({ id: c.id, name: c.name }));
}
export function allClues(s) {
  const out = [];
  for (const c of s.publicClues || []) out.push({ ...c, round: 0 });
  for (const r of s.rounds) for (const c of r.clues) out.push({ ...c, round: r.round });
  return out;
}
const clueIndex = new Map();
export function clueById(s, id) {
  let m = clueIndex.get(s.id);
  if (!m) { m = new Map(allClues(s).map(c => [c.id, c])); clueIndex.set(s.id, m); }
  return m.get(id);
}
export function locName(s, id) { return (s.locations.find(l => l.id === id) || {}).name || id; }
/** a clue whose prerequisite has not been found yet stays hidden */
export function clueUnlocked(c, found) { return !c.requires || !!found[c.requires]; }

// ---------- text budgeting (Workers AI fallback has a smaller context) ----------
export function condense(md, budget) {
  const t = String(md || '');
  if (t.length <= budget) return t;
  const parts = t.split(/\n(?=#{1,4} )/);
  const per = Math.max(60, Math.floor(budget / parts.length));
  return parts.map(p => {
    if (p.length <= per) return p;
    const head = p.split('\n')[0];
    const body = p.slice(head.length);
    return head + body.slice(0, Math.max(0, per - head.length)).trimEnd() + '…（此段节选）';
  }).join('\n');
}

function ownBook(ch, unlocked) {
  return (ch.book || []).filter(b => b.unlock <= unlocked);
}

/** Build the private prompt for ONE AI player. Only its own character + public info. */
export function buildAIPrompt(script, st, seat, instruction, opts = {}) {
  const compact = !!opts.compact;
  const me = st.players.find(p => p.seat === seat);
  const ch = script.characters.find(c => c.id === me.charId);
  const unlocked = actsUnlocked(script, st.phase);
  const nameOf = (s) => {
    if (s === -1) return '主持人';
    const p = st.players.find(x => x.seat === s);
    if (!p) return '?';
    const c = script.characters.find(c => c.id === p.charId);
    return c ? c.name : (p.nick || '玩家');
  };
  const legacy = script.schema === 1;
  const others = script.characters.filter(c => c.id !== ch.id).map(c => `- ${c.name}${c.gender ? `（${c.gender}${c.age ? '，' + c.age + '岁' : ''}）` : ''}：${c.card}`).join('\n');
  const books = ownBook(ch, unlocked);
  const bookBudget = compact ? Math.floor(5200 / Math.max(1, books.length)) : Infinity;
  const myActs = books.map(a => `【${a.title}】\n${compact ? condense(a.md, bookBudget) : a.md}`).join('\n\n');
  const clueLine = (c) => {
    const text = compact && c.text.length > 90 ? c.text.slice(0, 90) + '…' : c.text;
    return `- [${locName(script, c.location)}] ${c.title}：${text}`;
  };
  const mine = [], pub = [];
  for (const [id, info] of Object.entries(st.clues || {})) {
    const c = clueById(script, id);
    if (!c) continue;
    if (info.public) pub.push(clueLine(c));
    else if (info.owner === seat) mine.push(clueLine(c));
  }
  const pubShown = compact && pub.length > 24 ? ['（较早公开的线索已省略，共 ' + (pub.length - 24) + ' 条）', ...pub.slice(-24)] : pub;
  const objectives = (ch.objectives || []).length ? ch.objectives.join('；') : '按你的角色本行事，帮助（或在你是凶手时阻碍）大家还原真相';
  let rules;
  if (legacy || !(script.aiRules || []).length) {
    rules = [
      '1. 你只知道下面你自己的剧本内容和公开信息。不要编造你剧本里没有的关键事实（比如别人的秘密），可以合理推测。',
      '2. 始终以第一人称、符合身份的口吻说话，像真人玩家一样自然，不要提到自己是AI或模型，不要出戏。',
      '3. 剧本要求你隐瞒的内容，必须隐瞒；被证据逼问时可以部分承认、转移话题或说谎。如果你是凶手，绝不能承认。',
      '4. 每次发言简短：1到3句话，不超过80个字。不要输出动作描写的括号，不要加自己名字前缀，不要使用markdown。',
      '5. 你的目标：' + objectives + '。'
    ];
  } else {
    rules = [
      '1. 你只知道下面你自己的角色本和公开信息。不要编造你本子里没有的关键事实（比如别人的秘密）。',
      '2. 始终以第一人称、符合身份的口吻说话，像真人玩家一样自然，不要提到自己是AI或模型，不要出戏。',
      ...script.aiRules.map((r, i) => `${i + 3}. ${r}`),
      `${script.aiRules.length + 3}. 每次发言简短：1到3句话，不超过80个字（自我介绍可以稍长）。不要输出动作描写的括号，不要加自己名字前缀，不要使用markdown。`,
      `${script.aiRules.length + 4}. 你的目标：${objectives}。`
    ];
  }
  if (ch.dialogueStyle) rules.push(`说话方式：${ch.dialogueStyle}`);
  const intro = compact ? condense(script.intro, 1600) : script.intro;
  const system = [
    `你正在参加一场中文剧本杀《${script.title}》，你扮演角色「${ch.name}」${ch.gender ? `（${ch.gender}${ch.age ? '，' + ch.age + '岁' : ''}）` : ''}。`,
    '规则：',
    ...rules,
    '',
    `【故事背景（公开）】\n${intro}`,
    `\n【其他角色（公开信息）】\n${others}`,
    `\n【你的角色剧本（只有你知道）】\n${myActs || '（尚未发放）'}`,
    legacy && ch.secret ? `\n【你的秘密】${ch.secret}` : '',
    legacy && ch.hide ? `【你必须隐瞒】${ch.hide}` : '',
    legacy && unlocked >= 2 && ch.timeline ? `【你的时间线】${ch.timeline}` : '',
    mine.length ? `\n【你私下掌握的线索（未公开）】\n${mine.join('\n')}` : '',
    pubShown.length ? `\n【已公开的线索】\n${pubShown.join('\n')}` : ''
  ].filter(Boolean).join('\n');

  const pubChat = (st.messages || []).filter(m => m.kind === 'public' || m.kind === 'dm' || (m.kind === 'private' && m.to === seat)).slice(compact ? -20 : -36)
    .map(m => `${m.kind === 'private' ? '主持人（只对你说）' : nameOf(m.from)}：${compact ? String(m.text).slice(0, 160) : m.text}`).join('\n');
  let pmText = '';
  const threads = {};
  for (const m of st.pms || []) {
    if (m.a !== seat && m.b !== seat) continue;
    const other = m.a === seat ? m.b : m.a;
    (threads[other] = threads[other] || []).push(`${nameOf(m.from)}：${m.text}`);
  }
  for (const [o, lines] of Object.entries(threads)) {
    pmText += `\n【你与${nameOf(+o)}的私聊（只有你们两人可见）】\n${lines.slice(compact ? -8 : -14).join('\n')}\n`;
  }
  const user = [
    `【当前阶段】${phaseLabel(script, st.phase)}`,
    `【公聊记录（最近）】\n${pubChat || '（暂无）'}`,
    pmText,
    `【现在】${instruction}`,
    '直接输出你要说的话。'
  ].filter(Boolean).join('\n');
  return { system, user, charId: ch.id };
}

/** DM prompt: public info only, never the truth. */
export function buildDMPrompt(script, st, question, askerName, opts = {}) {
  const compact = !!opts.compact;
  const chars = script.characters.map(c => `${c.name}：${c.card}`).join('\n');
  const flow = script.flow.map(p => p.label).join('→');
  const coop = script.mode === 'coop';
  const system = [
    `你是中文剧本杀《${script.title}》的主持人(DM)。你只掌握公开信息，不知道${coop ? '案件真相' : '凶手是谁'}，也绝不能猜测或暗示${coop ? '谁是凶手' : '凶手'}。`,
    `流程：抽卡→${flow}→复盘。`,
    coop ? '玩法：这是合作还原本，证据与工作台材料开场即全部公开在“线索”里；可以和任何玩家私聊；有疑问在公聊 @DM。'
      : '玩法：搜证时点击地点获得线索；可以和任何玩家（包括AI）私聊；投票得票最多者被指认。',
    '回答要简洁、友好、有氛围感，不超过80字，不要使用markdown。',
    `【背景】${compact ? condense(script.intro, 1500) : script.intro}`,
    `【角色】\n${chars}`,
    script.dmBrief ? `【主持人可用的公开材料与NPC口径】\n${compact ? condense(script.dmBrief, 2500) : script.dmBrief}` : ''
  ].filter(Boolean).join('\n');
  const user = `当前阶段：${phaseLabel(script, st.phase)}。玩家「${askerName}」问你：${question}\n请作为主持人回答。`;
  return { system, user };
}

export function buildVotePrompt(script, st, seat, opts = {}) {
  const cands = voteCandidates(script);
  const names = cands.map(c => c.name).join('、');
  const qs = (script.vote && script.vote.questions) || [];
  const label = (script.vote && script.vote.candidateLabel) || '谁是凶手';
  let instr;
  if (!qs.length) {
    instr = `现在是投票环节，请根据所有信息指认凶手。可选：${names}。如果你是凶手，不能投自己。只输出一个角色名，不要任何其他文字。`;
  } else {
    instr = `现在是${script.vote.title || '投票'}环节。请按下面格式逐行作答，每行不超过40字，不要其他文字：\n第1行：${label}（只写一个名字，可选：${names}）` +
      qs.map((q, i) => `\n第${i + 2}行：${q.q}${q.type === 'choice' ? `（从这些里选一个：${q.options.join('、')}）` : ''}`).join('') +
      (script.mode === 'coop' ? '' : '\n如果你是凶手，第1行不能写自己。');
  }
  return buildAIPrompt(script, st, seat, instr, opts);
}

export function parseVoteReply(script, text, selfCharId) {
  const cands = voteCandidates(script).filter(c => c.id !== selfCharId || script.mode === 'coop');
  const lines = String(text || '').split(/\n+/).map(l => l.replace(/^第?\s*\d+\s*行?[:：.、)]\s*/, '').trim()).filter(Boolean);
  const first = lines[0] || '';
  const target = cands.find(c => first.includes(c.name)) || cands.find(c => String(text).includes(c.name)) || null;
  const answers = {};
  const qs = (script.vote && script.vote.questions) || [];
  qs.forEach((q, i) => {
    let a = (lines[i + 1] || '').slice(0, 120);
    if (q.type === 'choice') a = q.options.find(o => a && (a.includes(o) || o.includes(a))) || q.options.find(o => a.includes(o.slice(0, 2))) || '';
    if (a) answers[q.id] = a;
  });
  return { target, answers };
}

export function cleanLLM(text, maxLen = 120, stripName = '') {
  if (!text) return '';
  let t = String(text).replace(/<think>[\s\S]*?<\/think>/g, '').replace(/<think>[\s\S]*$/g, '');
  t = t.replace(/^[\s"“]+|[\s"”]+$/g, '');
  if (stripName) t = t.replace(new RegExp('^(「)?' + stripName + '(」)?[：:]\\s*'), '');
  t = t.replace(/\*\*/g, '').replace(/\n{2,}/g, '\n').trim();
  if (t.length > maxLen) {
    const cut = t.slice(0, maxLen);
    const p = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('！'), cut.lastIndexOf('？'));
    t = p > 30 ? cut.slice(0, p + 1) : cut + '…';
  }
  return t;
}

/** Pages in the order a player wrote them ("Q07→Q08…"), as clue ids. */
export function pageOrderOf(text) {
  return (String(text || '').toUpperCase().match(/Q\s*0?([1-8])/g) || []).map(x => 'q0' + x.replace(/\D/g, '').slice(-1));
}
