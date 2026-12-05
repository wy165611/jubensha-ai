import {
  SCRIPTS, PHASES, PHASE_LABEL, PHASE_SECONDS, CHAT_PHASES, DISCUSS_PHASES,
  publicCard, actsUnlocked, roundOf, allClues, clueById, locName,
  buildAIPrompt, buildDMPrompt, buildVotePrompt, cleanLLM
} from './game.js';

const CF_MODELS = ['@cf/qwen/qwen3.8-27b', '@cf/zai-org/glm-4.7-flash'];
const MS_BASE = 'https://api-inference.modelscope.cn/v1/chat/completions';
const MS_DEFAULT_MODEL = 'Qwen/Qwen3-235B-A22B-Instruct-2507';

const rid = () => Math.random().toString(36).slice(2, 10);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const shuffle = (a) => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

function withTimeout(p, ms) {
  return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
}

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
        players: [], messages: [], pms: [], clues: {}, votes: {}, introOrder: [], introIdx: 0,
        llm: { msToken: '', msModel: '' }, aiStats: {}, aiChain: 0, lastPublicAt: Date.now(), nudged: {}, result: null,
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
      return Response.json({ phase: this.st && this.st.phase, prompts: this.debugPrompts, players: this.st && this.st.players.map(p => ({ seat: p.seat, isAI: p.isAI, charId: p.charId })) });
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
    const unlocked = actsUnlocked(st.phase);
    const clues = [];
    for (const [id, info] of Object.entries(st.clues)) {
      if (info.public || info.owner === seat) {
        const c = clueById(s, id);
        clues.push({ id, title: c.title, text: c.text, location: locName(s, c.location), round: c.round, public: !!info.public, owner: info.owner, mine: info.owner === seat, by: info.owner != null ? this.nameOf(info.owner) : '主持人' });
      }
    }
    const round = roundOf(st.phase);
    let locations = null;
    if (round) {
      const rc = s.rounds.find(r => r.round === round).clues;
      locations = s.locations.map(l => ({ id: l.id, name: l.name, left: rc.filter(c => c.location === l.id && !st.clues[c.id]).length }));
    }
    const out = {
      code: st.code, fast: st.fast, humans: st.humans, phase: st.phase, phaseLabel: PHASE_LABEL[st.phase], phases: PHASES.map(p => ({ id: p, label: PHASE_LABEL[p] })),
      phaseEndsAt: st.phaseEndsAt, now: Date.now(),
      script: { id: s.id, title: s.title, players: s.players, theme: s.theme, intro: s.intro, premise: s.premise, victim: s.victim, acts: s.acts.slice(0, Math.max(1, unlocked)).map(a => ({ title: a.title, dm: a.dm })), characters: s.characters.map(publicCard) },
      players: st.players.map(p => ({ seat: p.seat, nick: p.nick, isAI: p.isAI, charId: p.charId, name: this.nameOf(p.seat), connected: p.isAI ? true : !!p.connected, ready: !!p.ready, isHost: !!p.isHost, voted: st.votes[p.seat] != null, searchesLeft: p.searchesLeft || 0 })),
      me: me ? { seat: me.seat, nick: me.nick, isHost: !!me.isHost, charId: me.charId, ready: !!me.ready, searchesLeft: me.searchesLeft || 0, vote: st.votes[me.seat] || null } : null,
      myChar: myChar ? { ...publicCard(myChar), acts: myChar.acts.slice(0, unlocked), objectives: myChar.objectives, secret: unlocked ? myChar.secret : null, hide: unlocked ? myChar.hide : null, timeline: unlocked >= 2 ? myChar.timeline : null } : null,
      messages: st.messages.filter(m => m.kind !== 'private' || m.to === seat).slice(-300),
      pms: seat == null ? [] : st.pms.filter(m => m.a === seat || m.b === seat).slice(-300),
      clues, locations,
      intro: st.phase === 'intro' ? { order: st.introOrder, idx: st.introIdx } : null,
      typing: [...this.typing.entries()].filter(([sx, sc]) => sc === 'public' || sc === `pm:${seat}`).map(([sx]) => sx),
      model: st.llm.msToken ? (st.llm.msModel || MS_DEFAULT_MODEL) + '（魔搭）' : 'Workers AI · ' + CF_MODELS[0].split('/').pop(),
      hasCustomModel: !!st.llm.msToken,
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
        st.llm.msToken = String(msg.token || '').trim().slice(0, 200);
        st.llm.msModel = String(msg.model || '').trim().slice(0, 100);
        this.sys(st.llm.msToken ? '房主已设置魔搭模型（密钥仅保存在服务器）' : '已恢复默认模型');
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
        if (!CHAT_PHASES.has(st.phase) && st.phase !== 'reveal' && st.phase !== 'act1') return this.sendTo(ws, { t: 'error', msg: '当前阶段还不能发言' });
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
        const round = roundOf(st.phase);
        if (!round || !me.charId) return;
        const r = this.doSearch(me, msg.location);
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
        if (st.phase !== 'vote' || st.votes[me.seat]) return;
        if (!this.script.characters.find(c => c.id === msg.charId)) return;
        st.votes[me.seat] = msg.charId;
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
    this.enterPhase('act1');
  }

  nextPhase() {
    const i = PHASES.indexOf(this.st.phase);
    if (this.st.phase === 'draw') return this.finishDraw();
    if (this.st.phase === 'vote') return this.reveal();
    if (i < 0 || i >= PHASES.length - 1) return;
    this.enterPhase(PHASES[i + 1]);
  }

  enterPhase(phase) {
    const st = this.st, s = this.script;
    // leaving a search phase: release undiscovered clues so the case stays solvable
    const prevRound = roundOf(st.phase);
    if (prevRound) {
      const left = s.rounds.find(r => r.round === prevRound).clues.filter(c => !st.clues[c.id]);
      for (const c of left) st.clues[c.id] = { owner: null, public: true };
      if (left.length) this.dm(`本轮还有 ${left.length} 条线索无人搜到，现由主持人公开：${left.map(c => '【' + c.title + '】').join('')}`);
    }
    st.phase = phase; st.phaseStartedAt = Date.now();
    const secs = PHASE_SECONDS[phase];
    st.phaseEndsAt = secs ? Date.now() + secs[this.fastIdx()] * 1000 : 0;
    for (const p of st.players) p.ready = !!p.isAI;
    st.nudged = {}; st.aiChain = 0; st.lastPublicAt = Date.now();
    this.queue = this.queue.filter(j => j.kind === 'pm');
    const d = s.dm;
    if (phase === 'draw') { this.dm('请每位真人玩家点击卡背抽取身份卡。卡面只显示角色的基本信息。'); }
    if (phase === 'act1') { this.dm(d.opening); this.dm(s.acts[0].dm); }
    if (phase === 'intro') {
      st.introOrder = st.players.map(p => p.seat).sort((a, b) => a - b); st.introIdx = -1;
      this.dm(d.intro);
      this.nextIntro();
    }
    if (phase === 'discuss1') { this.dm(d.discuss1); this.maybeAIPrivateOpeners(); }
    if (phase === 'search1' || phase === 'search2') {
      const round = roundOf(phase);
      const n = s.rounds.find(r => r.round === round).clues.length;
      const per = Math.ceil(n / s.players);
      for (const p of st.players) p.searchesLeft = per;
      this.dm(d[phase] + `每人本轮可搜证 ${per} 次。`);
      this.scheduleAISearch(round);
    }
    if (phase === 'act2') { this.dm(d.act2); this.dm(s.acts[1].dm); }
    if (phase === 'discuss2') { this.dm(d.discuss2); this.maybeAIPrivateOpeners(); }
    if (phase === 'vote') {
      st.votes = {};
      this.dm(d.vote);
      for (const p of this.ais()) this.enqueue({ seat: p.seat, kind: 'vote' }, true);
    }
    this.broadcast({ t: 'phase', phase });
    this.broadcastState();
    this.save(true);
  }

  checkAllReady() {
    const st = this.st;
    if (['lobby', 'draw', 'vote', 'reveal', 'intro'].includes(st.phase)) return;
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
    if (st.introIdx >= st.introOrder.length) { this.dm('自我介绍全部完成。'); return setTimeout(() => this.st.phase === 'intro' && this.enterPhase('discuss1'), 1500); }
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
  doSearch(p, locId) {
    const st = this.st, s = this.script;
    const round = roundOf(st.phase);
    if (!round) return { ok: false, msg: '现在不是搜证阶段' };
    if ((p.searchesLeft || 0) <= 0) return { ok: false, msg: '本轮搜证次数已用完' };
    const pool = s.rounds.find(r => r.round === round).clues.filter(c => c.location === locId && !st.clues[c.id]);
    if (!pool.length) return { ok: false, msg: '这里已经搜不到新东西了' };
    const c = pick(pool);
    st.clues[c.id] = { owner: p.seat, public: false };
    p.searchesLeft--;
    this.sys(`${this.nameOf(p.seat)} 搜查了【${locName(s, locId)}】`);
    return { ok: true, clue: { id: c.id, title: c.title, text: c.text, location: locName(s, c.location) } };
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
          const rc = s.rounds.find(r => r.round === round).clues.filter(c => !st.clues[c.id]);
          if (!rc.length) return;
          // prefer locations related to the AI's own character? random spread
          const loc = pick(rc).location;
          const r = this.doSearch(p, loc);
          if (r.ok) {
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
    // fill any missing votes (timeout) with abstain
    const tally = {};
    for (const c of s.characters) tally[c.id] = 0;
    for (const v of Object.values(st.votes)) if (tally[v] != null) tally[v]++;
    const max = Math.max(...Object.values(tally));
    const top = Object.keys(tally).filter(k => tally[k] === max && max > 0);
    const caught = top.length === 1 && top[0] === s.murderer;
    st.result = {
      tally, top, caught, murderer: s.murderer, murdererName: s.characters.find(c => c.id === s.murderer).name,
      votes: Object.entries(st.votes).map(([seat, cid]) => ({ seat: +seat, from: this.nameOf(+seat), to: s.characters.find(c => c.id === cid)?.name })),
      truth: s.truth, review: s.review, solution: s.solution.reasoning,
      characters: s.characters.map(c => ({ id: c.id, name: c.name, secret: c.secret, isMurderer: !!c.isMurderer, player: (() => { const p = st.players.find(p => p.charId === c.id); return p ? (p.isAI ? 'AI' : p.nick) : ''; })() }))
    };
    st.phase = 'reveal'; st.phaseEndsAt = 0;
    this.queue = [];
    this.dm(caught ? `投票结果：${st.result.murdererName} 被指认。真相大白，凶手落网！` : `投票结果：${top.map(id => s.characters.find(c => c.id === id).name).join('、') || '无人'}。很遗憾，真凶逃脱了。`);
    this.broadcast({ t: 'phase', phase: 'reveal' });
    this.broadcastState();
    this.save(true);
  }

  // ---------- AI scheduling ----------
  onHumanPublic(me, text) {
    const st = this.st, s = this.script;
    if (/^(@?DM|@?主持人|[?？])/i.test(text) || /@DM|@主持人/i.test(text)) {
      this.enqueue({ seat: -1, kind: 'dm', asker: me.seat, q: text.replace(/@?DM|@?主持人/ig, '').trim() });
      return;
    }
    if (st.phase === 'intro') {
      const cur = st.introOrder[st.introIdx];
      if (cur === me.seat) { this.nextIntro(); }
      return;
    }
    if (!DISCUSS_PHASES.has(st.phase) && st.phase !== 'act2' && st.phase !== 'vote') return;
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
    if (job.kind === 'intro') instruction = '轮到你做自我介绍：说出你的身份、和死者的关系、案发时你大致在做什么（对你不利的部分可以隐瞒或含糊）。2到3句话。';
    else if (job.kind === 'pm') { instruction = `${this.nameOf(job.with)} 正在和你私聊，请回复TA最新的私聊消息。可以交换信息，也可以有所保留。`; scope = `pm:${job.with}`; }
    else if (job.kind === 'pmOpen') { instruction = `你决定主动私聊 ${this.nameOf(job.with)}，试探对方或交换一点信息。说一句开场白。`; scope = `pm:${job.with}`; }
    else instruction = (job.hint ? job.hint + ' ' : '') + '在公聊中发言：可以质疑别人、回应质疑、分享你愿意分享的信息，推动讨论。';
    if (st.phase === 'act2') instruction += '（现在是阅读第二幕的时间，发言更简短些。）';
    this.setTyping(p.seat, scope);
    const prompt = buildAIPrompt(this.script, st, p.seat, instruction);
    this.recordPrompt(p.seat, prompt);
    let text = '';
    try { text = await this.llm(prompt, 200); } catch (e) { text = ''; }
    this.setTyping(p.seat, null);
    text = cleanLLM(text, 120, this.nameOf(p.seat));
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
    if (job.kind === 'intro') { if (st.phase === 'intro') setTimeout(() => this.st.phase === 'intro' && this.st.introOrder[this.st.introIdx] === p.seat && this.nextIntro(), 600); return; }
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
    if (st.phase !== 'vote' || st.votes[seat]) return;
    this.setTyping(seat, 'public');
    const prompt = buildVotePrompt(s, st, seat);
    this.recordPrompt(seat, prompt);
    let text = '';
    try { text = await this.llm(prompt, 60); } catch (e) {}
    this.setTyping(seat, null);
    text = cleanLLM(text, 60);
    let target = s.characters.find(c => text.includes(c.name) && c.id !== p.charId);
    if (!target) {
      // heuristic fallback: most-incriminated by visible clues
      const score = {};
      for (const [id, info] of Object.entries(st.clues)) {
        if (!info.public && info.owner !== seat) continue;
        for (const x of (clueById(s, id).incriminates || [])) score[x] = (score[x] || 0) + 1;
      }
      const cands = s.characters.filter(c => c.id !== p.charId).sort((a, b) => (score[b.id] || 0) - (score[a.id] || 0));
      target = cands[0];
    }
    if (st.phase !== 'vote') return;
    st.votes[seat] = target.id;
    this.sys(`${this.nameOf(seat)} 已投票`);
    this.checkVotes();
  }

  async dmAnswer(job) {
    const asker = this.nameOf(job.asker);
    this.setTyping(-1, 'public');
    const prompt = buildDMPrompt(this.script, this.st, job.q || '有什么需要注意的？', asker);
    let text = '';
    try { text = await this.llm(prompt, 200); } catch (e) {}
    this.setTyping(-1, null);
    text = cleanLLM(text, 140, '主持人') || '我只能告诉你流程和规则，真相要靠你们自己找出来。';
    this.dm(`@${asker} ${text}`);
  }

  recordPrompt(seat, prompt) {
    this.debugPrompts.push({ seat, charId: prompt.charId, phase: this.st.phase, system: prompt.system, user: prompt.user });
    if (this.debugPrompts.length > 40) this.debugPrompts.shift();
  }

  // ---------- LLM ----------
  async llm({ system, user }, maxTokens = 200) {
    const messages = [{ role: 'system', content: system }, { role: 'user', content: user }];
    const st = this.st;
    if (st.llm.msToken) {
      try {
        const r = await withTimeout(fetch(MS_BASE, {
          method: 'POST',
          headers: { 'Authorization': 'Bearer ' + st.llm.msToken, 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: st.llm.msModel || MS_DEFAULT_MODEL, messages, max_tokens: maxTokens, temperature: 0.8, stream: false, enable_thinking: false })
        }), 30000);
        if (r.ok) {
          const j = await r.json();
          const t = j.choices?.[0]?.message?.content;
          if (t) return t;
        } else console.log('modelscope http', r.status);
      } catch (e) { console.log('modelscope err', e.message); }
    }
    let lastErr;
    for (const model of CF_MODELS) {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const res = await withTimeout(this.env.AI.run(model, { messages, max_tokens: maxTokens + 60, temperature: 0.8, chat_template_kwargs: { enable_thinking: false } }), 30000);
          const t = res?.response ?? res?.choices?.[0]?.message?.content ?? res?.result?.response;
          const out = typeof t === 'string' ? t : JSON.stringify(t || '');
          if (cleanLLM(out)) return out;
          lastErr = new Error('empty');
        } catch (e) { lastErr = e; console.log('cf ai err', model, e.message); }
      }
    }
    throw lastErr || new Error('llm failed');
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
      if (st.phase === 'vote') {
        for (const p of st.players) if (!st.votes[p.seat]) { /* abstain */ }
        this.dm('投票时间到。');
        return this.reveal();
      }
      if (st.phase === 'intro') { this.dm('自我介绍时间到。'); return this.enterPhase('discuss1'); }
      this.dm('时间到，进入下一阶段。');
      return this.nextPhase();
    }
    // intro: skip a human that takes too long
    if (st.phase === 'intro' && st.introIdx >= 0 && st.introIdx < st.introOrder.length) {
      const seat = st.introOrder[st.introIdx];
      const p = this.player(seat);
      const limit = (st.fast ? 40 : 120) * 1000;
      if (p && !p.isAI && now - (st.introTurnAt || now) > limit) { this.dm(`${this.nameOf(seat)} 暂时没有发言，我们先请下一位。`); this.nextIntro(); }
    }
    if (DISCUSS_PHASES.has(st.phase)) {
      const idle = (st.fast ? 9 : 20) * 1000;
      const cap = st.fast ? 3 : 7;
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
