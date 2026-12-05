// Pure game helpers: script loading, public views, AI prompt construction.
import shenfu from './scripts/shenfu.json';
import wusuo from './scripts/wusuo.json';
import xueye from './scripts/xueye.json';

export const SCRIPTS = { [shenfu.id]: shenfu, [wusuo.id]: wusuo, [xueye.id]: xueye };

export const PHASES = ['lobby', 'draw', 'act1', 'intro', 'discuss1', 'search1', 'act2', 'search2', 'discuss2', 'vote', 'reveal'];
export const PHASE_LABEL = {
  lobby: '等待入场', draw: '抽取身份', act1: '第一幕', intro: '自我介绍', discuss1: '公聊',
  search1: '第一轮搜证', act2: '第二幕', search2: '第二轮搜证', discuss2: '终局讨论', vote: '投票指认', reveal: '复盘'
};
// seconds: [normal, fast]
export const PHASE_SECONDS = {
  act1: [300, 45], intro: [600, 150], discuss1: [480, 75], search1: [360, 75],
  act2: [300, 45], search2: [360, 75], discuss2: [480, 75], vote: [180, 60]
};
export const CHAT_PHASES = new Set(['intro', 'discuss1', 'search1', 'act2', 'search2', 'discuss2', 'vote']);
export const DISCUSS_PHASES = new Set(['discuss1', 'search1', 'search2', 'discuss2']);

export function scriptSummary(s) {
  return {
    id: s.id, title: s.title, players: s.players, theme: s.theme, premise: s.premise, duration: s.duration,
    characters: s.characters.map(publicCard)
  };
}
export function publicCard(c) {
  return { id: c.id, name: c.name, gender: c.gender, age: c.age, card: c.card };
}
export function actsUnlocked(phase) {
  const i = PHASES.indexOf(phase);
  if (i >= PHASES.indexOf('act2')) return 2;
  if (i >= PHASES.indexOf('act1')) return 1;
  return 0;
}
export function roundOf(phase) {
  if (phase === 'search1') return 1;
  if (phase === 'search2') return 2;
  return 0;
}
export function allClues(s) {
  const out = [];
  for (const r of s.rounds) for (const c of r.clues) out.push({ ...c, round: r.round });
  return out;
}
export function clueById(s, id) { return allClues(s).find(c => c.id === id); }
export function locName(s, id) { return (s.locations.find(l => l.id === id) || {}).name || id; }

/** Build the private prompt for ONE AI player. Only its own character + public info. */
export function buildAIPrompt(script, st, seat, instruction) {
  const me = st.players.find(p => p.seat === seat);
  const ch = script.characters.find(c => c.id === me.charId);
  const unlocked = actsUnlocked(st.phase);
  const nameOf = (s) => {
    if (s === -1) return '主持人';
    const p = st.players.find(x => x.seat === s);
    if (!p) return '?';
    const c = script.characters.find(c => c.id === p.charId);
    return c ? c.name : (p.nick || '玩家');
  };
  const others = script.characters.filter(c => c.id !== ch.id).map(c => `- ${c.name}（${c.gender}，${c.age}岁）：${c.card}`).join('\n');
  const myActs = ch.acts.slice(0, unlocked).map(a => `【${a.title}】\n${a.text}`).join('\n\n');
  const clueLine = (c) => `- [${locName(script, c.location)}] ${c.title}：${c.text}`;
  const mine = [], pub = [];
  for (const [id, info] of Object.entries(st.clues || {})) {
    const c = clueById(script, id);
    if (!c) continue;
    if (info.public) pub.push(clueLine(c));
    else if (info.owner === seat) mine.push(clueLine(c));
  }
  const system = [
    `你正在参加一场中文剧本杀《${script.title}》，你扮演角色「${ch.name}」（${ch.gender}，${ch.age}岁）。`,
    '规则：',
    '1. 你只知道下面你自己的剧本内容和公开信息。不要编造你剧本里没有的关键事实（比如别人的秘密），可以合理推测。',
    '2. 始终以第一人称、符合身份的口吻说话，像真人玩家一样自然，不要提到自己是AI或模型，不要出戏。',
    '3. 剧本要求你隐瞒的内容，必须隐瞒；被证据逼问时可以部分承认、转移话题或说谎。如果你是凶手，绝不能承认。',
    '4. 每次发言简短：1到3句话，不超过80个字。不要输出动作描写的括号，不要加自己名字前缀，不要使用markdown。',
    '5. 你的目标：' + ch.objectives.join('；') + '。',
    '',
    `【故事背景（公开）】\n${script.intro}`,
    `\n【其他角色（公开信息）】\n${others}`,
    `\n【你的角色剧本（只有你知道）】\n${myActs}`,
    `\n【你的秘密】${ch.secret}`,
    `【你必须隐瞒】${ch.hide}`,
    unlocked >= 2 ? `【你的时间线】${ch.timeline}` : '',
    mine.length ? `\n【你私下掌握的线索（未公开）】\n${mine.join('\n')}` : '',
    pub.length ? `\n【已公开的线索】\n${pub.join('\n')}` : ''
  ].filter(Boolean).join('\n');

  const pubChat = (st.messages || []).filter(m => m.kind === 'public' || m.kind === 'dm').slice(-36)
    .map(m => `${nameOf(m.from)}：${m.text}`).join('\n');
  let pmText = '';
  const threads = {};
  for (const m of st.pms || []) {
    if (m.a !== seat && m.b !== seat) continue;
    const other = m.a === seat ? m.b : m.a;
    (threads[other] = threads[other] || []).push(`${nameOf(m.from)}：${m.text}`);
  }
  for (const [o, lines] of Object.entries(threads)) {
    pmText += `\n【你与${nameOf(+o)}的私聊（只有你们两人可见）】\n${lines.slice(-14).join('\n')}\n`;
  }
  const user = [
    `【当前阶段】${PHASE_LABEL[st.phase] || st.phase}`,
    `【公聊记录（最近）】\n${pubChat || '（暂无）'}`,
    pmText,
    `【现在】${instruction}`,
    '直接输出你要说的话。'
  ].filter(Boolean).join('\n');
  return { system, user, charId: ch.id };
}

/** DM prompt: public info only, never the truth. */
export function buildDMPrompt(script, st, question, askerName) {
  const chars = script.characters.map(c => `${c.name}：${c.card}`).join('\n');
  const system = [
    `你是中文剧本杀《${script.title}》的主持人(DM)。你只掌握公开信息，不知道凶手是谁，也绝不能猜测或暗示凶手。`,
    '流程：抽卡→阅读第一幕→自我介绍→公聊/私聊→第一轮搜证→第二幕→第二轮搜证→终局讨论→投票指认凶手→复盘。',
    '玩法：搜证时点击地点获得线索，线索默认私有，可点“公开”分享；可以和任何玩家（包括AI）私聊；凶手可以说谎，其他人也可能隐瞒秘密；投票得票最多者被指认。',
    '回答要简洁、友好、有氛围感，不超过80字，不要使用markdown。',
    `【背景】${script.intro}`,
    `【角色】\n${chars}`
  ].join('\n');
  const user = `当前阶段：${PHASE_LABEL[st.phase]}。玩家「${askerName}」问你：${question}\n请作为主持人回答。`;
  return { system, user };
}

export function buildVotePrompt(script, st, seat) {
  const names = script.characters.map(c => c.name).join('、');
  return buildAIPrompt(script, st, seat,
    `现在是投票环节，请根据所有信息指认凶手。可选：${names}。如果你是凶手，不能投自己。只输出一个角色名，不要任何其他文字。`);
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
