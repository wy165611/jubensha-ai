import {
  SCRIPTS, phaseDef, phaseKind, phaseLabel, phasesOf, isChatPhase, isDiscussPhase, aiRepliesIn, maxUnlock,
  publicCard, actsUnlocked, roundOf, allClues, clueById, locName, clueUnlocked, voteCandidates,
  buildAIPrompt, buildDMPrompt, buildVotePrompt, parseVoteReply, cleanLLM, pageOrderOf
} from './game.js';
import { assignVoices, ttsInfo, DM_VOICE, TTS_MSG_CAP, TTS_ROOM_BUDGET } from './tts.js';
const voiceCache = new Map();
const voicesFor = (s) => { if (!voiceCache.has(s.id)) voiceCache.set(s.id, assignVoices(s)); return voiceCache.get(s.id); };
import { generate, modelLabel, resolveRemote, PROVIDERS, PROVIDER_LABEL, BAILIAN_REGIONS } from './llm.js';

// Workers AI (the fallback) gets a condensed prompt once a prompt grows past this many characters.
export const CF_PROMPT_BUDGET = 14000;

const rid = () => Math.random().toString(36).slice(2, 10);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const shuffle = (a) => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };


export class Room {
  constructor(ctx, env) {
    this.ctx = ctx; this.env = env;
    this.sockets = new Map(); // ws -> {seat|null}
    this.st = null;
    this.queue = []; this.busy = false;
    this.typing = new Map(); // seat -> scope
    this.ticker = null; this.saveTimer = null; this.bcTimer = null;
    this.debugPrompts = [];
    ctx.blockConcurrencyWhile(async () => { this.st = (await ctx.storage.get('st')) || null; });
  }

  get script() { return SCRIPTS[this.st.scriptId]; }
  kind() { return phaseKind(this.script, this.st.phase); }
  phase() { return phaseDef(this.script, this.st.phase); }

  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === '/init') {
      const body = await req.json();
      if (this.st) return Response.json({ ok: false, error: 'exists' }, { status: 409 });
      const s = SCRIPTS[body.scriptId];
      if (!s) return Response.json({ ok: false, error: '剧本不存在' }, { status: 400 });
      this.st = {
        code: body.code, scriptId: s.id, humans: Math.max(1, Math.min(s.players, body.humans | 0 || 1)),
        fast: !!body.fast, createdAt: Date.now(), phase: 'lobby', phaseStartedAt: Date.now(), phaseEndsAt: 0,
        players: [], messages: [], pms: [], clues: {}, votes: {}, voteAnswers: {}, introOrder: [], introIdx: 0,
        llm: { provider: 'bailian', key: '', model: '', region: '' }, aiStats: {}, aiChain: 0, lastPublicAt: Date.now(), nudged: {}, result: null,
        aiSearchDone: {}
      };
      this.save(true);
      return Response.json({ ok: true });
    }
    if (url.pathname === '/info') {
      if (!this.st) return Response.json({ ok: false }, { status: 404 });
      const s = this.script;
      return Response.json({ ok: true, scriptId: s.id, title: s.title, phase: this.st.phase, humans: this.st.humans, joined: this.st.players.filter(p => !p.isAI).length });
    }
    if (url.pathname === '/debug') {
      // test-only: returns prompts sent to AI players (requires DEBUG_KEY)
      if (!this.env.DEBUG_KEY || url.searchParams.get('key') !== this.env.DEBUG_KEY) return new Response('forbidden', { status: 403 });
      return Response.json({ phase: this.st && this.st.phase, lastLLM: this.lastLLM || null, prompts: this.debugPrompts, players: this.st && this.st.players.map(p => ({ seat: p.seat, isAI: p.isAI, charId: p.charId })) });
    }
    if (url.pathname === '/tts') {
      // Only text that actually appeared in this room, spoken by an AI seat or the DM, can be voiced.
      if (!this.st) return Response.json({ ok: false, reason: 'no_room' }, { status: 404 });
      const id = url.searchParams.get('id') || '';
      const m = this.st.messages.find(x => x.id === id);
      if (!m) return Response.json({ ok: false, reason: 'no_message' }, { status: 404 });
      const p = m.kind === 'public' ? this.player(m.from) : null;
      const speakable = m.kind === 'dm' || (p && p.isAI);
      if (!speakable) return Response.json({ ok: false, reason: 'not_speakable' }, { status: 403 });
      const voices = voicesFor(this.script);
      const v = m.kind === 'dm' ? voices.dm : voices[p.charId];
      this.ttsSeen = this.ttsSeen || new Set();
      if (!this.ttsSeen.has(id)) {
        const cost = Math.min([...String(m.text)].length, TTS_MSG_CAP);
        if ((this.st.ttsChars || 0) + cost > TTS_ROOM_BUDGET) return Response.json({ ok: false, reason: 'budget' }, { status: 429 });
        this.ttsSeen.add(id); this.st.ttsChars = (this.st.ttsChars || 0) + cost; this.save();
      }
      return Response.json({ ok: true, text: m.text, voice: (v && v.voice) || DM_VOICE });
    }
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('expected websocket', { status: 426 });
    if (!this.st) return new Response('room not found', { status: 404 });
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();
    const conn = { seat: null };
    this.sockets.set(server, conn);
    const token = url.searchParams.get('token');
    if (token) {
      const p = this.st.players.find(x => x.token === token && !x.isAI);
      if (p) { conn.seat = p.seat; p.connected = true; this.sendTo(server, { t: 'welcome', token: p.token, seat: p.seat }); }
    }
    server.addEventListener('message', (ev) => this.onMessage(server, conn, ev.data).catch(e => this.sendTo(server, { t: 'error', msg: String(e.message || e) })));
    const onClose = () => {
      this.sockets.delete(server);
      if (conn.seat != null && ![...this.sockets.values()].some(c => c.seat === conn.seat)) {
        const p = this.player(conn.seat); if (p) p.connected = false;
      }
      this.broadcastState();
    };
    server.addEventListener('close', onClose);
    server.addEventListener('error', onClose);
    this.startTicker();
    this.sendState(server, conn);
    this.broadcastState();
    return new Response(null, { status: 101, webSocket: client });
  }

  // ---------- helpers ----------
  player(seat) { return this.st.players.find(p => p.seat === seat); }
  charOf(seat) { const p = this.player(seat); return p && this.script.characters.find(c => c.id === p.charId); }
  nameOf(seat) { if (seat === -1) return '主持人'; const c = this.charOf(seat); const p = this.player(seat); return c ? c.name : (p ? p.nick : '?'); }
  humans() { return this.st.players.filter(p => !p.isAI); }
  ais() { return this.st.players.filter(p => p.isAI); }
  fastIdx() { return this.st.fast ? 1 : 0; }

  save(now) {
    clearTimeout(this.saveTimer);
    const doit = () => this.ctx.storage.put('st', this.st).catch(() => {});
    if (now) return doit();
    this.saveTimer = setTimeout(doit, 400);
  }
  sendTo(ws, obj) { try { ws.send(JSON.stringify(obj)); } catch (e) {} }
  broadcast(obj) { for (const ws of this.sockets.keys()) this.sendTo(ws, obj); }
  broadcastState() {
    clearTimeout(this.bcTimer);
    this.bcTimer = setTimeout(() => { for (const [ws, c] of this.sockets) this.sendState(ws, c); }, 60);
    this.save();
  }
  sendState(ws, conn) { this.sendTo(ws, { t: 'state', s: this.view(conn.seat) }); }

  view(seat) {
    const st = this.st, s = this.script;
    const me = seat != null ? this.player(seat) : null;
    const myChar = me && me.charId ? s.characters.find(c => c.id === me.charId) : null;
    const unlocked = actsUnlocked(s, st.phase);
    const clues = [];
    for (const [id, info] of Object.entries(st.clues)) {
      if (info.public || info.owner === seat) {
        const c = clueById(s, id);
        clues.push({ id, title: c.title, text: c.text, md: !!c.md, images: (c.images || []).map(i => ({ alt: i.alt, file: i.file, svg: i.svg })), location: locName(s, c.location), round: c.round, public: !!info.public, owner: info.owner, mine: info.owner === seat, by: info.owner != null ? this.nameOf(info.owner) : '主持人' });
      }
    }
    const round = roundOf(s, st.phase);
    const ph = this.phase();
    let locations = null;
    if (round) {
      const rc = s.rounds.find(r => r.round === round).clues.filter(c => !st.clues[c.id] && clueUnlocked(c, st.clues));
      const all = s.rounds.find(r => r.round === round).clues;
      locations = s.locations.filter(l => all.some(c => c.location === l.id)).map(l => ({
        id: l.id, name: l.name, left: rc.filter(c => c.location === l.id).length,
        options: ph && ph.targeted ? rc.filter(c => c.location === l.id).map(c => ({ id: c.id, title: c.title })) : null
      }));
    }
    const book = myChar ? (myChar.book || []).filter(b => b.unlock <= unlocked).map(b => ({ title: b.title, text: b.md, md: !b.plain })) : [];
    const legacy = s.schema === 1;
    const out = {
      code: st.code, fast: st.fast, humans: st.humans, phase: st.phase, phaseLabel: phaseLabel(s, st.phase), phaseKind: this.kind(), phases: phasesOf(s),
      phaseEndsAt: st.phaseEndsAt, now: Date.now(),
      script: { id: s.id, title: s.title, players: s.players, theme: s.theme, genre: s.genre, mode: s.mode, duration: s.duration, intro: s.intro, introMd: s.schema !== 1, premise: s.premise, victim: s.victim, characters: s.characters.map(publicCard), docTitles: (s.docs || []).map(d => d.title), source: { title: s.source.title, author: s.source.author, url: s.source.url, license: s.source.license, original: !!s.source.original }, vote: { title: (s.vote && s.vote.title) || '投票指认', candidateLabel: (s.vote && s.vote.candidateLabel) || '谁是凶手？', candidates: voteCandidates(s), questions: (s.vote && s.vote.questions) || [] }, targeted: !!(ph && ph.targeted), searchAutoPublic: !!(s.search && s.search.autoPublic) },
      players: st.players.map(p => ({ seat: p.seat, nick: p.nick, isAI: p.isAI, charId: p.charId, name: this.nameOf(p.seat), connected: p.isAI ? true : !!p.connected, ready: !!p.ready, isHost: !!p.isHost, voted: st.votes[p.seat] != null, searchesLeft: p.searchesLeft || 0 })),
      me: me ? { seat: me.seat, nick: me.nick, isHost: !!me.isHost, charId: me.charId, ready: !!me.ready, searchesLeft: me.searchesLeft || 0, vote: st.votes[me.seat] || null } : null,
      myChar: myChar ? { ...publicCard(myChar), acts: book, moreActs: unlocked < maxUnlock(s), objectives: myChar.objectives || [], secret: legacy && unlocked ? myChar.secret : null, hide: legacy && unlocked ? myChar.hide : null, timeline: legacy && unlocked >= 2 ? myChar.timeline : null } : null,
      messages: st.messages.filter(m => m.kind !== 'private' || m.to === seat).slice(-300),
      pms: seat == null ? [] : st.pms.filter(m => m.a === seat || m.b === seat).slice(-300),
      clues, locations,
      intro: this.kind() === 'intro' ? { order: st.introOrder, idx: st.introIdx } : null,
      typing: [...this.typing.entries()].filter(([sx, sc]) => sc === 'public' || sc === `pm:${seat}`).map(([sx]) => sx),
      model: modelLabel(this.env, this.roomLLM()),
      voices: voicesFor(s), tts: ttsInfo(this.env).provider,
      llmProvider: this.roomLLM().provider,
      hasCustomModel: !!this.roomLLM().key,
      drawPool: st.phase === 'draw' ? s.characters.filter(c => !st.players.some(p => p.charId === c.id)).length : null,
      result: st.phase === 'reveal' ? st.result : null
    };
    return out;
  }

  addMsg(from, text, kind = 'public', extra = {}) {
    const m = { id: rid(), ts: Date.now(), from, kind, text, ...extra };
    this.st.messages.push(m);
    if (this.st.messages.length > 600) this.st.messages.splice(0, 100);
    if (kind === 'public') this.st.lastPublicAt = Date.now();
    this.broadcastState();
    return m;
  }
  dm(text) { return this.addMsg(-1, text, 'dm'); }
  sys(text) { return this.addMsg(-2, text, 'system'); }

  // ---------- client messages ----------
  async onMessage(ws, conn, raw) {
    let msg; try { msg = JSON.parse(raw); } catch { return; }
    const st = this.st;
    if (msg.t === 'ping') return this.sendTo(ws, { t: 'pong' });
    if (msg.t === 'join') {
      if (conn.seat != null) return;
      if (st.phase !== 'lobby') return this.sendTo(ws, { t: 'error', msg: '游戏已开始，无法加入新玩家。如果你之前在房间里，请用原设备重新打开链接。' });
      if (this.humans().length >= st.humans) return this.sendTo(ws, { t: 'error', msg: '真人座位已满' });
      const nick = String(msg.nick || '').trim().slice(0, 12) || ('玩家' + (this.humans().length + 1));
      const p = { seat: this.humans().length, token: rid() + rid(), nick, isAI: false, charId: null, connected: true, isHost: this.humans().length === 0, ready: false };
      st.players.push(p);
      conn.seat = p.seat;
      this.sendTo(ws, { t: 'welcome', token: p.token, seat: p.seat });
      this.sys(`${nick} 进入了房间`);
      return;
    }
    const me = conn.seat != null ? this.player(conn.seat) : null;
    if (!me) return this.sendTo(ws, { t: 'error', msg: '请先加入房间' });

    switch (msg.t) {
      case 'setModel': {
        if (!me.isHost || st.phase !== 'lobby') return;
        const provider = PROVIDERS.includes(msg.provider) ? msg.provider : 'bailian';
        const key = provider === 'workers-ai' ? '' : String(msg.token || '').trim().slice(0, 200);
        const model = provider === 'workers-ai' ? '' : String(msg.model || '').trim().replace(/[^\w.\-\/:]/g, '').slice(0, 100);
        const region = provider === 'bailian' && BAILIAN_REGIONS[msg.region] ? msg.region : '';
        st.llm = { provider, key, model, region };
        const label = PROVIDER_LABEL[provider];
        if (provider === 'workers-ai') this.sys('房主已切换为 Workers AI 内置模型');
        else if (key) this.sys(`房主已设置自己的${label}密钥${model ? '和模型' : ''}（密钥仅保存在服务器，不会发给任何玩家）`);
        else if (provider === 'bailian') this.sys(`已使用${label}${model ? '（自定义模型）' : '（服务器默认）'}${resolveRemote(this.env, st.llm) ? '' : '，但服务器尚未配置百炼密钥，暂由 Workers AI 代答'}`);
        else this.sys(`${label}需要令牌，未填写则由 Workers AI 代答`);
        return;
      }
      case 'start': {
        if (!me.isHost || st.phase !== 'lobby') return;
        return this.enterPhase('draw');
      }
      case 'draw': {
        if (st.phase !== 'draw' || me.charId) return;
        const free = this.script.characters.filter(c => !st.players.some(p => p.charId === c.id));
        const c = pick(free);
        me.charId = c.id;
        this.sendTo(ws, { t: 'drawn', charId: c.id });
        this.sys(`${me.nick} 抽到了身份卡`);
        if (this.humans().every(p => p.charId)) setTimeout(() => this.finishDraw(), 2500);
        return;
      }
      case 'docs': {
        // static long texts on demand: public docs any time, reveal docs only after the reveal
        const s = this.script;
        if (msg.which === 'reveal') {
          if (st.phase !== 'reveal') return;
          return this.sendTo(ws, { t: 'docs', which: 'reveal', docs: s.revealDocs || [] });
        }
        return this.sendTo(ws, { t: 'docs', which: 'public', docs: s.docs || [] });
      }
      case 'ready': {
        me.ready = msg.value === undefined ? !me.ready : !!msg.value;
        this.broadcastState();
        this.checkAllReady();
        return;
      }
      case 'force': {
        if (!me.isHost) return;
        return this.nextPhase();
      }
      case 'chat': {
        const text = String(msg.text || '').trim().slice(0, 300);
        if (!text || !me.charId) return;
        if (!isChatPhase(this.script, st.phase) && st.phase !== 'reveal') return this.sendTo(ws, { t: 'error', msg: '当前阶段还不能发言' });
        this.addMsg(me.seat, text, 'public');
        st.aiChain = 0;
        this.onHumanPublic(me, text);
        return;
      }
      case 'pm': {
        const text = String(msg.text || '').trim().slice(0, 300);
        const to = this.player(msg.to | 0);
        if (!text || !to || to.seat === me.seat || !me.charId || !to.charId) return;
        if (st.phase === 'reveal') return;
        const m = { id: rid(), ts: Date.now(), a: Math.min(me.seat, to.seat), b: Math.max(me.seat, to.seat), from: me.seat, to: to.seat, text };
        st.pms.push(m);
        this.broadcastState();
        if (to.isAI) this.enqueue({ seat: to.seat, kind: 'pm', with: me.seat });
        return;
      }
      case 'search': {
        const round = roundOf(this.script, st.phase);
        if (!round || !me.charId) return;
        const r = this.doSearch(me, msg.location, this.phase().targeted ? msg.clueId : null);
        this.sendTo(ws, { t: 'searchResult', ...r });
        return;
      }
      case 'publish': {
        const info = st.clues[msg.clueId];
        if (!info || info.owner !== me.seat || info.public) return;
        info.public = true;
        const c = clueById(this.script, msg.clueId);
        this.sys(`${this.nameOf(me.seat)} 公开了线索【${c.title}】`);
        this.onCluePublished(me.seat, c);
        return;
      }
      case 'vote': {
        if (this.kind() !== 'vote' || st.votes[me.seat]) return;
        if (!voteCandidates(this.script).find(c => c.id === msg.charId)) return;
        st.votes[me.seat] = msg.charId;
        st.voteAnswers = st.voteAnswers || {};
        st.voteAnswers[me.seat] = this.cleanAnswers(msg.answers);
        this.sys(`${this.nameOf(me.seat)} 已投票`);
        this.checkVotes();
        return;
      }
    }
  }

  // ---------- phases ----------
  finishDraw() {
    const st = this.st;
    if (st.phase !== 'draw') return;
    let free = shuffle(this.script.characters.filter(c => !st.players.some(p => p.charId === c.id)));
    // humans who never drew (host forced the phase): deal them a card first, so no human is left without a role
    for (const h of this.humans().filter(p => !p.charId)) {
      h.charId = free.shift().id;
      this.sys(`${h.nick} 未抽卡，系统已为其随机发放身份卡`);
    }
    let seat = this.humans().length;
    for (const c of free) {
      st.players.push({ seat: seat++, token: null, nick: 'AI', isAI: true, charId: c.id, connected: true, ready: true });
    }
    if (free.length) this.sys(`其余 ${free.length} 张身份卡由 AI 玩家抽取：${free.map(c => c.name).join('、')}`);
    this.enterPhase(this.script.flow[0].id);
  }

  nextPhase() {
    const ids = this.script.phaseIds;
    const i = ids.indexOf(this.st.phase);
    if (this.st.phase === 'draw') return this.finishDraw();
    if (this.kind() === 'vote') return this.reveal();
    if (i < 0 || i >= ids.length - 1) return;
    if (ids[i + 1] === 'reveal') return this.reveal();
    this.enterPhase(ids[i + 1]);
  }

  enterPhase(phase) {
    const st = this.st, s = this.script;
    // leaving a search phase: release undiscovered clues so the case stays solvable (unless the script keeps them back)
    const prevRound = roundOf(s, st.phase);
    if (prevRound) {
      const left = s.rounds.find(r => r.round === prevRound).clues.filter(c => !st.clues[c.id]);
      if (s.search.releaseLeftover !== false) {
        for (const c of left) st.clues[c.id] = { owner: null, public: true };
        if (left.length) this.dm(`本轮还有 ${left.length} 条线索无人搜到，现由主持人公开：${left.map(c => '【' + c.title + '】').join('')}`);
      } else if (left.length) this.dm(`本轮余下 ${left.length} 张留存，不再翻开。`);
    }
    const first = st.phase === 'draw';
    st.phase = phase; st.phaseStartedAt = Date.now();
    const def = phaseDef(s, phase);
    const secs = def && def.seconds;
    st.phaseEndsAt = secs ? Date.now() + secs[this.fastIdx()] * 1000 : 0;
    for (const p of st.players) p.ready = !!p.isAI;
    st.nudged = {}; st.aiChain = 0; st.lastPublicAt = Date.now();
    this.queue = this.queue.filter(j => j.kind === 'pm');
    if (phase === 'draw') { this.dm('请每位真人玩家点击卡背抽取身份卡。卡面只显示角色的基本信息。'); }
    if (first && (s.publicClues || []).length) {
      for (const c of s.publicClues) st.clues[c.id] = { owner: null, public: true };
      this.dm(`开场材料已全部公开：${s.publicClues.length} 份，见“线索”页。`);
    }
    const kind = def ? def.kind : phase;
    if (def) {
      if (kind === 'search') {
        const round = def.round;
        const n = s.rounds.find(r => r.round === round).clues.length;
        const per = def.searches || Math.ceil(n / s.players);
        for (const p of st.players) p.searchesLeft = per;
        const lines = (def.dm || []).filter(Boolean);
        lines.forEach((t, i) => this.dm(def.legacy && i === lines.length - 1 ? t + `每人本轮可搜证 ${per} 次。` : t));
        this.scheduleAISearch(round);
      } else {
        for (const t of def.dm || []) if (t) this.dm(t);
      }
      for (const [cid, text] of Object.entries(def.privateDm || {})) {
        const p = st.players.find(x => x.charId === cid);
        if (!p) continue;
        this.addMsg(-1, text, 'private', { to: p.seat });
        if (p.isAI) this.enqueue({ seat: p.seat, kind: 'public', hint: `主持人刚刚低声问你：「${text}」请按你的角色本，在公聊里把该交代的交代清楚。` });
      }
    }
    if (kind === 'intro') {
      st.introOrder = st.players.map(p => p.seat).sort((a, b) => a - b); st.introIdx = -1;
      this.nextIntro();
    }
    if (kind === 'discuss' && !def.noOpeners) this.maybeAIPrivateOpeners();
    if (kind === 'vote') {
      st.votes = {}; st.voteAnswers = {};
      for (const p of this.ais()) this.enqueue({ seat: p.seat, kind: 'vote' }, true);
    }
    this.broadcast({ t: 'phase', phase });
    this.broadcastState();
    this.save(true);
  }

  checkAllReady() {
    const st = this.st;
    if (['lobby', 'draw', 'vote', 'reveal', 'intro'].includes(this.kind())) return;
    const hs = this.humans().filter(p => p.connected);
    if (hs.length && hs.every(p => p.ready)) {
      this.dm('所有玩家已准备，进入下一阶段。');
      this.nextPhase();
    }
  }

  // ---------- intro ----------
  nextIntro() {
    const st = this.st;
    st.introIdx++;
    if (st.introIdx >= st.introOrder.length) { this.dm('自我介绍全部完成。'); const ph = st.phase; return setTimeout(() => this.st.phase === ph && this.nextPhase(), 1500); }
    const seat = st.introOrder[st.introIdx];
    const p = this.player(seat);
    st.introTurnAt = Date.now();
    if (p.isAI) {
      this.dm(`请 ${this.nameOf(seat)} 做自我介绍。`);
      this.enqueue({ seat, kind: 'intro' }, true);
    } else {
      this.dm(`请 ${this.nameOf(seat)}（${p.nick}）做自我介绍，在公聊里发言即可。`);
    }
    this.broadcastState();
  }

  // ---------- search ----------
  doSearch(p, locId, clueId = null) {
    const st = this.st, s = this.script;
    const round = roundOf(s, st.phase);
    if (!round) return { ok: false, msg: '现在不是搜证阶段' };
    if ((p.searchesLeft || 0) <= 0) return { ok: false, msg: '本轮搜证次数已用完' };
    const pool = s.rounds.find(r => r.round === round).clues.filter(c => c.location === locId && !st.clues[c.id] && clueUnlocked(c, st.clues));
    if (!pool.length) return { ok: false, msg: '这里已经搜不到新东西了' };
    const c = (clueId && pool.find(x => x.id === clueId)) || pick(pool);
    const auto = !!s.search.autoPublic;
    st.clues[c.id] = { owner: p.seat, public: auto };
    p.searchesLeft--;
    if (auto) {
      this.sys(`${this.nameOf(p.seat)} ${clueId ? '定向细看' : '在'}【${locName(s, locId)}】${clueId ? '' : '抽到'}【${c.title}】，当众宣读：${c.text}`);
      this.onCluePublished(p.seat, c);
    } else this.sys(`${this.nameOf(p.seat)} 搜查了【${locName(s, locId)}】`);
    return { ok: true, clue: { id: c.id, title: c.title, text: c.text, md: !!c.md, location: locName(s, c.location), public: auto } };
  }

  scheduleAISearch(round) {
    const st = this.st, s = this.script;
    const phase = st.phase;
    const ais = this.ais();
    let delay = 2500;
    for (const p of ais) {
      for (let k = 0; k < (p.searchesLeft || 0); k++) {
        delay += 1500 + Math.random() * 2500;
        setTimeout(() => {
          if (this.st.phase !== phase) return;
          const rc = s.rounds.find(r => r.round === round).clues.filter(c => !st.clues[c.id] && clueUnlocked(c, st.clues));
          if (!rc.length) return;
          // prefer locations related to the AI's own character? random spread
          const loc = pick(rc).location;
          const r = this.doSearch(p, loc);
          if (r.ok && !r.clue.public) {
            const c = clueById(s, r.clue.id);
            const bad = (c.incriminates || []).includes(p.charId);
            if (!bad && Math.random() < 0.75) {
              setTimeout(() => {
                const info = this.st.clues[c.id];
                if (info && !info.public && this.st.phase === phase) {
                  info.public = true;
                  this.sys(`${this.nameOf(p.seat)} 公开了线索【${c.title}】`);
                  this.onCluePublished(p.seat, c);
                }
              }, 1500 + Math.random() * 3000);
            }
          }
          this.broadcastState();
        }, delay);
      }
    }
  }

  onCluePublished(bySeat, clue) {
    // one AI may react to a newly published clue, especially one it is mentioned in
    const ais = this.ais().filter(p => p.seat !== bySeat);
    if (!ais.length) return;
    const involved = ais.filter(p => (clue.about || []).includes(p.charId));
    const target = involved.length ? pick(involved) : (Math.random() < 0.5 ? pick(ais) : null);
    if (target) this.enqueue({ seat: target.seat, kind: 'public', hint: `线索【${clue.title}】刚被公开：「${clue.text}」。请就这条线索简短表态（如果它对你不利，为自己辩解或转移注意力）。` });
  }

  // ---------- votes / reveal ----------
  checkVotes() {
    const st = this.st;
    this.broadcastState();
    if (st.players.every(p => st.votes[p.seat])) setTimeout(() => this.reveal(), 1200);
  }

  reveal() {
    const st = this.st, s = this.script;
    if (st.phase === 'reveal') return;
    const cands = voteCandidates(s);
    const tally = {};
    for (const c of cands) tally[c.id] = 0;
    for (const v of Object.values(st.votes)) if (tally[v] != null) tally[v]++;
    const max = Math.max(...Object.values(tally));
    const top = Object.keys(tally).filter(k => tally[k] === max && max > 0);
    const caught = top.length === 1 && top[0] === s.murderer;
    const mChar = s.characters.find(c => c.id === s.murderer);
    const murdererCard = mChar ? publicCard(mChar) : { id: s.murderer, ...(s.murdererCard || { name: s.murderer }) };
    const qs = (s.vote && s.vote.questions) || [];
    const nameOfCand = (id) => (cands.find(c => c.id === id) || {}).name;
    let coop = null;
    if (s.mode === 'coop') {
      const want = (s.coop && s.coop.pageOrder) || [];
      const answers = Object.values(st.voteAnswers || {});
      const pagesRight = answers.filter(a => want.length && pageOrderOf(a.pages).slice(0, want.length).join() === want.join()).length;
      coop = { caseSolved: caught, pagesRight, answered: answers.length };
    }
    st.result = {
      mode: s.mode, tally, top, caught, murderer: s.murderer, murdererName: murdererCard.name, murdererCard,
      candidates: cands,
      votes: Object.entries(st.votes).map(([seat, cid]) => ({ seat: +seat, from: this.nameOf(+seat), to: nameOfCand(cid), answers: (st.voteAnswers || {})[seat] || {} })),
      questions: qs, answers: s.answers || {}, coop,
      truth: s.truth, review: s.review || [], solution: s.solution.reasoning,
      docTitles: (s.revealDocs || []).map(d => d.title),
      source: s.source,
      characters: s.characters.map(c => ({ id: c.id, name: c.name, secret: c.secret || c.revealSecret || '', isMurderer: !!c.isMurderer, player: (() => { const p = st.players.find(p => p.charId === c.id); return p ? (p.isAI ? 'AI' : p.nick) : ''; })() }))
    };
    st.phase = 'reveal'; st.phaseEndsAt = 0;
    this.queue = [];
    const topNames = top.map(nameOfCand).join('、') || '无人';
    if (s.mode === 'coop') this.dm(caught ? `结案：多数人把致死攻击指向 ${murdererCard.name}。案情重建成立。` : `结案：多数票指向 ${topNames}。案情尚有待查之处，材料交警方继续。`);
    else this.dm(caught ? `投票结果：${murdererCard.name} 被指认。真相大白，凶手落网！` : `投票结果：${topNames}。很遗憾，真凶逃脱了。`);
    this.broadcast({ t: 'phase', phase: 'reveal' });
    this.broadcastState();
    this.save(true);
  }

  cleanAnswers(a) {
    const out = {};
    const qs = (this.script.vote && this.script.vote.questions) || [];
    for (const q of qs) {
      let v = a && typeof a[q.id] === 'string' ? a[q.id].trim().slice(0, 200) : '';
      if (q.type === 'choice' && v && !q.options.includes(v)) v = '';
      if (v) out[q.id] = v;
    }
    return out;
  }

  // ---------- AI scheduling ----------
  onHumanPublic(me, text) {
    const st = this.st, s = this.script;
    if (/^(@?DM|@?主持人|[?？])/i.test(text) || /@DM|@主持人/i.test(text)) {
      this.enqueue({ seat: -1, kind: 'dm', asker: me.seat, q: text.replace(/@?DM|@?主持人/ig, '').trim() });
      return;
    }
    if (this.kind() === 'intro') {
      const cur = st.introOrder[st.introIdx];
      if (cur === me.seat) { this.nextIntro(); }
      return;
    }
    if (!aiRepliesIn(s, st.phase)) return;
    const mentioned = this.ais().filter(p => text.includes(this.nameOf(p.seat)));
    if (mentioned.length) {
      for (const p of mentioned.slice(0, 2)) this.enqueue({ seat: p.seat, kind: 'public', hint: `${this.nameOf(me.seat)} 刚刚在公聊里提到了你，请回应。` });
    } else if (Math.random() < 0.6) {
      const ais = this.ais();
      if (ais.length) this.enqueue({ seat: this.leastActiveAI().seat, kind: 'public', hint: `回应 ${this.nameOf(me.seat)} 刚才的发言，或提出你的疑问。` });
    }
  }

  leastActiveAI(exclude = []) {
    const ais = this.ais().filter(p => !exclude.includes(p.seat));
    const stats = this.st.aiStats;
    const ph = this.st.phase;
    ais.sort((a, b) => ((stats[a.seat]?.[ph] || 0) - (stats[b.seat]?.[ph] || 0)) || (Math.random() - 0.5));
    return ais[0];
  }

  maybeAIPrivateOpeners() {
    const hs = this.humans(); const ais = this.ais();
    if (!hs.length || !ais.length) return;
    const n = Math.min(ais.length, this.st.fast ? 1 : 2);
    const chosen = shuffle(ais).slice(0, n);
    chosen.forEach((p, i) => setTimeout(() => {
      const h = pick(hs);
      this.enqueue({ seat: p.seat, kind: 'pmOpen', with: h.seat });
    }, 8000 + i * 9000));
  }

  enqueue(job, front = false) {
    if (job.kind === 'public') {
      if (this.queue.some(j => j.kind === 'public' && j.seat === job.seat)) return;
      if (this.queue.filter(j => j.kind === 'public').length >= 3) return;
    }
    // the AI always answers the latest PM, so one queued reply per thread is enough
    if (job.kind === 'pm' && this.queue.some(j => j.kind === 'pm' && j.seat === job.seat && j.with === job.with)) return;
    // cap queued DM questions so spamming "?" cannot flood the AI queue
    if (job.kind === 'dm' && this.queue.filter(j => j.kind === 'dm').length >= 2) return;
    if (front) this.queue.unshift(job); else this.queue.push(job);
    this.pump();
  }

  async pump() {
    if (this.busy) return;
    const job = this.queue.shift();
    if (!job) return;
    this.busy = true;
    const phaseAtStart = this.st.phase;
    try {
      if (job.kind === 'vote') await this.aiVote(job.seat);
      else if (job.kind === 'dm') await this.dmAnswer(job);
      else await this.aiSpeak(job, phaseAtStart);
    } catch (e) {
      console.log('AI job failed', job.kind, e && e.message);
    } finally {
      this.busy = false;
      if (this.queue.length) setTimeout(() => this.pump(), 900 + Math.random() * 900);
    }
  }

  setTyping(seat, scope) {
    if (scope) this.typing.set(seat, scope); else this.typing.delete(seat);
    for (const [ws, c] of this.sockets) {
      const visible = [...this.typing.entries()].filter(([sx, sc]) => sc === 'public' || sc === `pm:${c.seat}`).map(([sx]) => sx);
      this.sendTo(ws, { t: 'typing', seats: visible });
    }
  }

  async aiSpeak(job, phaseAtStart) {
    const st = this.st;
    const p = this.player(job.seat);
    if (!p || !p.isAI) return;
    if (st.phase === 'reveal' || st.phase === 'lobby' || st.phase === 'draw') return;
    let instruction, scope = 'public';
    const ph = this.phase() || {};
    if (job.kind === 'intro') instruction = ph.aiIntro || (this.script.schema === 1 || !ph.dm || !ph.dm.length ? '轮到你做自我介绍：说出你的身份、和死者的关系、案发时你大致在做什么（对你不利的部分可以隐瞒或含糊）。2到3句话。' : `轮到你做自我介绍。主持人的要求是：「${ph.dm[0]}」照你的角色本说，3到5句话，不超过160字。`);
    else if (job.kind === 'pm') { instruction = `${this.nameOf(job.with)} 正在和你私聊，请回复TA最新的私聊消息。可以交换信息，也可以有所保留。`; scope = `pm:${job.with}`; }
    else if (job.kind === 'pmOpen') { instruction = `你决定主动私聊 ${this.nameOf(job.with)}，试探对方或交换一点信息。说一句开场白。`; scope = `pm:${job.with}`; }
    else instruction = (job.hint ? job.hint + ' ' : '') + '在公聊中发言：可以质疑别人、回应质疑、分享你愿意分享的信息，推动讨论。';
    if (this.kind() === 'read') instruction += '（现在是阅读剧本的时间，发言更简短些。）';
    this.setTyping(p.seat, scope);
    const prompt = buildAIPrompt(this.script, st, p.seat, instruction);
    const compact = buildAIPrompt(this.script, st, p.seat, instruction, { compact: true });
    this.recordPrompt(p.seat, prompt);
    let text = '';
    try { text = await this.llm(prompt, job.kind === 'intro' ? 320 : 200, 'player', compact); } catch (e) { text = ''; }
    this.setTyping(p.seat, null);
    text = cleanLLM(text, job.kind === 'intro' && this.script.schema !== 1 ? 200 : 120, this.nameOf(p.seat));
    if (!text) {
      if (job.kind === 'intro') text = `我是${this.nameOf(p.seat)}。${this.charOf(p.seat).card}`;
      else return;
    }
    if (this.st.phase !== phaseAtStart && job.kind !== 'pm') return; // phase moved on
    const stats = (st.aiStats[p.seat] = st.aiStats[p.seat] || {});
    stats[st.phase] = (stats[st.phase] || 0) + 1;
    if (scope.startsWith('pm:')) {
      const other = job.with;
      st.pms.push({ id: rid(), ts: Date.now(), a: Math.min(p.seat, other), b: Math.max(p.seat, other), from: p.seat, to: other, text });
      this.broadcastState();
      this.broadcast({ t: 'pmNotice', from: p.seat, to: other });
      return;
    }
    this.addMsg(p.seat, text, 'public');
    if (job.kind === 'intro') { const ip = st.phase; if (this.kind() === 'intro') setTimeout(() => this.st.phase === ip && this.st.introOrder[this.st.introIdx] === p.seat && this.nextIntro(), 600); return; }
    st.aiChain = (st.aiChain || 0) + 1;
    // chain: if this AI named another AI, let that one respond (bounded)
    if (st.aiChain < 2) {
      const named = this.ais().filter(o => o.seat !== p.seat && text.includes(this.nameOf(o.seat)));
      if (named.length) this.enqueue({ seat: named[0].seat, kind: 'public', hint: `${this.nameOf(p.seat)} 刚刚在公聊里提到了你，请回应。` });
    }
  }

  async aiVote(seat) {
    const st = this.st, s = this.script;
    const p = this.player(seat);
    if (this.kind() !== 'vote' || st.votes[seat]) return;
    this.setTyping(seat, 'public');
    const prompt = buildVotePrompt(s, st, seat);
    const compact = buildVotePrompt(s, st, seat, { compact: true });
    this.recordPrompt(seat, prompt);
    let text = '';
    const qs = (s.vote && s.vote.questions) || [];
    try { text = await this.llm(prompt, qs.length ? 200 : 60, 'player', compact); } catch (e) {}
    this.setTyping(seat, null);
    text = cleanLLM(text, qs.length ? 400 : 60);
    let { target, answers } = parseVoteReply(s, text, p.charId);
    if (!target) {
      // heuristic fallback: most-incriminated by visible clues
      const score = {};
      for (const [id, info] of Object.entries(st.clues)) {
        if (!info.public && info.owner !== seat) continue;
        for (const x of (clueById(s, id).incriminates || [])) score[x] = (score[x] || 0) + 1;
      }
      const cands = voteCandidates(s).filter(c => c.id !== p.charId || s.mode === 'coop').sort((a, b) => (score[b.id] || 0) - (score[a.id] || 0));
      target = cands[0];
    }
    if (this.kind() !== 'vote') return;
    st.votes[seat] = target.id;
    st.voteAnswers = st.voteAnswers || {};
    st.voteAnswers[seat] = this.cleanAnswers(answers);
    this.sys(`${this.nameOf(seat)} 已投票`);
    this.checkVotes();
  }

  async dmAnswer(job) {
    const asker = this.nameOf(job.asker);
    this.setTyping(-1, 'public');
    const prompt = buildDMPrompt(this.script, this.st, job.q || '有什么需要注意的？', asker);
    const compact = buildDMPrompt(this.script, this.st, job.q || '有什么需要注意的？', asker, { compact: true });
    let text = '';
    try { text = await this.llm(prompt, 200, 'dm', compact); } catch (e) {}
    this.setTyping(-1, null);
    text = cleanLLM(text, 140, '主持人') || '我只能告诉你流程和规则，真相要靠你们自己找出来。';
    this.dm(`@${asker} ${text}`);
  }

  recordPrompt(seat, prompt) {
    this.debugPrompts.push({ seat, charId: prompt.charId, phase: this.st.phase, system: prompt.system, user: prompt.user });
    if (this.debugPrompts.length > 40) this.debugPrompts.shift();
  }

  // ---------- LLM ----------
  // Room LLM settings, migrating rooms created before the provider switch (old ModelScope fields).
  roomLLM() {
    const l = this.st.llm || {};
    if (l.provider === undefined) return { provider: l.msToken ? 'modelscope' : 'bailian', key: l.msToken || '', model: l.msModel || '', region: '' };
    return l;
  }

  // Long scripts put whole character books into the prompt. 百炼 long-context models take it as is;
  // the Workers AI fallback gets the condensed (section-trimmed) prompt instead of failing on context length.
  async llm({ system, user }, maxTokens = 200, role = 'player', compact = null) {
    const env = compactingEnv(this.env, system.length + user.length > CF_PROMPT_BUDGET ? compact : null);
    const r = await generate({ env, roomLLM: this.roomLLM(), role, system, user, maxTokens });
    this.lastLLM = { provider: r.provider, model: r.model, role, at: Date.now() };
    return r.text;
  }

  // ---------- ticker ----------
  startTicker() {
    if (this.ticker) return;
    this.ticker = setInterval(() => this.tick(), 3000);
  }
  tick() {
    const st = this.st;
    if (!st) return;
    if (!this.sockets.size) { clearInterval(this.ticker); this.ticker = null; return; }
    const now = Date.now();
    if (st.phaseEndsAt && now > st.phaseEndsAt && !['lobby', 'draw', 'reveal'].includes(st.phase)) {
      if (this.kind() === 'vote') {
        for (const p of st.players) if (!st.votes[p.seat]) { /* abstain */ }
        this.dm('投票时间到。');
        return this.reveal();
      }
      if (this.kind() === 'intro') { this.dm(`${this.phase().label}时间到。`); return this.nextPhase(); }
      this.dm('时间到，进入下一阶段。');
      return this.nextPhase();
    }
    // intro: skip a human that takes too long
    if (this.kind() === 'intro' && st.introIdx >= 0 && st.introIdx < st.introOrder.length) {
      const seat = st.introOrder[st.introIdx];
      const p = this.player(seat);
      const ph = this.phase();
      const limit = (st.fast ? (ph.turnFast || 40) : (ph.turnSeconds || 120)) * 1000;
      if (p && !p.isAI && now - (st.introTurnAt || now) > limit) { this.dm(`${this.nameOf(seat)} 暂时没有发言，我们先请下一位。`); this.nextIntro(); }
    }
    if (isDiscussPhase(this.script, st.phase)) {
      const idle = (st.fast ? 9 : 20) * 1000;
      const secs = (this.phase().seconds || [0])[0];
      const cap = st.fast ? 3 : Math.max(7, Math.round(secs / 150));
      if (!this.busy && !this.queue.length && now - st.lastPublicAt > idle && st.aiChain < 4) {
        const ai = this.leastActiveAI();
        if (ai && ((st.aiStats[ai.seat] || {})[st.phase] || 0) < cap) this.enqueue({ seat: ai.seat, kind: 'public' });
      }
      // DM nudges quiet humans
      const quietAfter = (st.fast ? 25 : 90) * 1000;
      if (now - st.phaseStartedAt > quietAfter) {
        for (const h of this.humans()) {
          if (!h.connected || st.nudged[h.seat]) continue;
          const spoke = st.messages.some(m => m.from === h.seat && m.kind === 'public' && m.ts > st.phaseStartedAt);
          if (!spoke) { st.nudged[h.seat] = true; this.dm(`${this.nameOf(h.seat)}，你一直没说话，对目前的线索怎么看？`); break; }
        }
      }
    }
  }
}

// An env whose Workers AI binding swaps in the condensed prompt (llm.js itself is untouched).
export function compactingEnv(env, compact) {
  if (!compact || !env || !env.AI) return env;
  const ai = env.AI;
  const e = Object.create(env);
  Object.defineProperty(e, 'AI', {
    value: { run: (model, opts) => ai.run(model, { ...opts, messages: [{ role: 'system', content: compact.system }, { role: 'user', content: compact.user }] }) }
  });
  return e;
}
