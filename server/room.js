'use strict';
/** Комната: места, боты, сессия игр, ставки, выплаты. Сервер-авторитет. */
const E = require('./engine');
const Bot = require('./bot');

const DEFAULT_DELAYS = {
  botTrump: 1300,
  botMove: 950,
  trickEnd: 1500,
  reveal8: 3000,
  draw: 2600,
  botDraw: 1200,
  drawTie: 2000,
  botReady: 1800,
  botReveal: 1200,
  botPayout: 1500,
  botCatchMin: 2500,
  botCatchMax: 6000,
};

let botCounter = 0;

class Room {
  constructor(code, { delays = {}, rng = Math.random, onChange = () => {}, onEmote = () => {} } = {}) {
    this.onEmote = onEmote; // (room, seat, e) — эмоция бота
    this.lastBotEmote = {};
    this.waitTimer = null;
    this.code = code;
    this.delays = { ...DEFAULT_DELAYS, ...delays };
    this.rng = rng;
    this.onChange = onChange;
    this.players = new Map(); // pid → { pid, name, online }
    this.seats = [null, null, null, null]; // { kind:'human', pid } | { kind:'bot', id, name }
    this.phase = 'lobby'; // lobby | drawing | game | payout
    this.game = null;
    this.order = null; // { dealer, caller } для следующей игры
    this.draw = null;
    this.S = 0;
    this.counter = E.newCounter();
    this.counterComp = null;
    this.proposal = null;
    this.freeOrder = false; // «вне очереди»: по умолчанию выключено
    this.orderVote = null;
    this.orderVoteUsed = new Map(); // pid → номер сыгранной игры, когда предлагал
    this.gamesDone = 0;
    this.ready = new Set();
    this.revealRequests = new Map(); // seat → seat-просивший
    this.payout = null;
    this.stats = new Map(); // identity → { name, total, bot }
    this.history = [];
    this.swap = null; // { from: pid, to: pid }
    this.notice = null;
    this.noticeId = 0;
    this.timers = new Set();
    this.botTimer = null;
    this.gameNo = 0;
    this.lastActive = Date.now();
    this.version = 0;
  }

  // ------------------------------------------------------------ утилиты
  schedule(fn, ms) {
    const t = setTimeout(() => { this.timers.delete(t); fn(); }, ms);
    this.timers.add(t);
    return t;
  }
  clearTimers() {
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this.botTimer = null;
  }
  destroy() { this.clearTimers(); }
  changed() { this.version++; this.armWaitEmote(); this.onChange(this); }
  say(text) { this.notice = { id: ++this.noticeId, text }; }

  seatOf(pid) { return this.seats.findIndex((s) => s && s.kind === 'human' && s.pid === pid); }
  identity(seat) { const s = this.seats[seat]; return s ? (s.kind === 'bot' ? s.id : s.pid) : null; }
  nameOf(seat) {
    const s = this.seats[seat];
    if (!s) return '—';
    if (s.kind === 'bot') return s.name;
    return (this.players.get(s.pid) || {}).name || 'Игрок';
  }
  isBot(seat) { return !!this.seats[seat] && this.seats[seat].kind === 'bot'; }
  full() { return this.seats.every(Boolean); }
  humanPids() { return this.seats.filter((s) => s && s.kind === 'human').map((s) => s.pid); }
  compKey() {
    const id = (s) => this.identity(s) || '-';
    return [[id(0), id(2)].sort().join(','), [id(1), id(3)].sort().join(',')].join('|');
  }
  gameOver() { return this.phase === 'game' && this.game && this.game.phase === 'over'; }
  canSeat() { return this.phase === 'lobby' || this.gameOver(); }

  /** Состав команд изменился между играми → счётчик обнуляется. */
  checkComposition() {
    const key = this.compKey();
    if (this.counterComp !== null && key !== this.counterComp && !E.counterIsZero(this.counter)) {
      this.counter = E.newCounter();
      this.say('Состав команд изменился — счётчик ставки обнулён');
    }
    this.counterComp = key;
  }

  // ------------------------------------------------------------ игроки и места
  addPlayer(pid, name) {
    this.lastActive = Date.now();
    let p = this.players.get(pid);
    if (!p) {
      p = { pid, name: name || 'Игрок', online: true };
      this.players.set(pid, p);
      if (this.canSeat()) {
        const free = this.seats.findIndex((s) => !s);
        if (free >= 0) this.placeHuman(pid, free);
      }
    } else {
      p.online = true;
      if (name) p.name = name;
    }
    this.changed();
    return { ok: true };
  }

  setOnline(pid, online) {
    const p = this.players.get(pid);
    if (!p) return;
    p.online = online;
    this.lastActive = Date.now();
    this.changed();
  }

  setName(pid, name) {
    const p = this.players.get(pid);
    if (!p || !name) return;
    p.name = String(name).slice(0, 16);
    this.changed();
  }

  placeHuman(pid, seat) {
    const old = this.seatOf(pid);
    if (old >= 0) { this.seats[old] = null; this.ready.delete(old); }
    this.seats[seat] = { kind: 'human', pid };
    this.ready.delete(seat);
    this.afterSeatChange();
  }

  afterSeatChange() {
    this.swap = null;
    if (this.phase === 'lobby') this.checkComposition();
  }

  removePlayer(pid) {
    const seat = this.seatOf(pid);
    this.players.delete(pid);
    if (this.proposal) delete this.proposal.votes[pid];
    if (seat >= 0) {
      const name = this.nameOf(seat);
      this.seats[seat] = null;
      this.ready.delete(seat);
      if (this.phase === 'payout') {
        this.checkPayoutDone();
      } else if (this.phase !== 'lobby' && !this.gameOver()) {
        this.abortGame(`${name} вышел — игра прервана`);
      } else {
        this.afterSeatChange();
      }
    }
    if (this.swap && (this.swap.from === pid || this.swap.to === pid)) this.swap = null;
    this.resolveProposal();
    this.changed();
    this.kick();
    return { ok: true };
  }

  abortGame(text) {
    this.clearTimers();
    this.game = null;
    this.draw = null;
    this.payout = null;
    this.phase = 'lobby';
    this.ready.clear();
    this.revealRequests.clear();
    this.say(text);
    this.checkComposition();
  }

  sit(pid, seat) {
    if (!this.players.has(pid)) return { ok: false, error: 'Вы не в комнате' };
    if (!this.canSeat()) return { ok: false, error: 'Пересаживаться можно только между играми' };
    if (!(seat >= 0 && seat < 4)) return { ok: false, error: 'Нет такого места' };
    if (this.seats[seat]) return { ok: false, error: 'Место занято' };
    this.placeHuman(pid, seat);
    this.changed();
    this.kick();
    return { ok: true };
  }

  addBot(pid, seat) {
    if (!this.players.has(pid)) return { ok: false, error: 'Вы не в комнате' };
    if (!this.canSeat()) return { ok: false, error: 'Ботов можно добавлять только между играми' };
    if (this.seats[seat]) return { ok: false, error: 'Место занято' };
    const used = new Set(this.seats.filter((s) => s && s.kind === 'bot').map((s) => s.name));
    const name = Bot.BOT_NAMES.find((n) => !used.has(n)) || `Бот ${seat + 1}`;
    this.seats[seat] = { kind: 'bot', id: `bot-${++botCounter}-${Date.now().toString(36)}`, name };
    this.afterSeatChange();
    this.changed();
    this.kick();
    return { ok: true };
  }

  removeBot(pid, seat) {
    if (!this.players.has(pid)) return { ok: false, error: 'Вы не в комнате' };
    if (!this.canSeat()) return { ok: false, error: 'Убирать ботов можно только между играми' };
    if (!this.isBot(seat)) return { ok: false, error: 'На этом месте не бот' };
    this.seats[seat] = null;
    this.ready.delete(seat);
    this.afterSeatChange();
    this.changed();
    return { ok: true };
  }

  requestSwap(pid, seat) {
    if (!this.canSeat()) return { ok: false, error: 'Меняться можно только между играми' };
    const from = this.seatOf(pid);
    const target = this.seats[seat];
    if (from < 0) return { ok: false, error: 'Сначала сядьте за стол' };
    if (!target || target.kind !== 'human' || target.pid === pid) return { ok: false, error: 'Здесь некому предлагать обмен' };
    this.swap = { from: pid, to: target.pid };
    this.changed();
    return { ok: true };
  }

  answerSwap(pid, accept) {
    if (!this.swap || this.swap.to !== pid) return { ok: false, error: 'Нет запроса' };
    const { from, to } = this.swap;
    this.swap = null;
    if (accept && this.canSeat()) {
      const a = this.seatOf(from);
      const b = this.seatOf(to);
      if (a >= 0 && b >= 0) {
        [this.seats[a], this.seats[b]] = [this.seats[b], this.seats[a]];
        this.ready.delete(a); this.ready.delete(b);
        this.afterSeatChange();
      }
    }
    this.changed();
    return { ok: true };
  }

  // ------------------------------------------------------------ старт
  start(pid) {
    if (this.phase !== 'lobby') return { ok: false, error: 'Игра уже идёт' };
    if (this.seatOf(pid) < 0) return { ok: false, error: 'Сначала сядьте за стол' };
    if (!this.full()) return { ok: false, error: 'Нужно 4 игрока (добавьте ботов)' };
    if (this.order) this.startGame();
    else this.startDrawing();
    this.changed();
    return { ok: true };
  }

  /** Первая игра сессии: от каждой команды игрок тянет карту. Старшая — раздаёт. */
  startDrawing() {
    this.phase = 'drawing';
    // От каждой команды тянет один игрок (предпочтительно человек)
    const pick = (team) => [team, team + 2].find((s) => !this.isBot(s)) ?? team;
    this.drawDeck = E.shuffle(E.makeDeck(), this.rng); // колода не уходит клиентам
    this.draw = { seats: [pick(0), pick(1)], cards: [null, null], tie: false, winner: null, n: (this.draw ? this.draw.n : 0) + 1 };
    this.kick();
  }

  drawCard(pid) { return this.doDraw(this.seatOf(pid)); }

  /** Игрок тянет карту из перемешанной колоды. */
  doDraw(seat) {
    const d = this.draw;
    if (this.phase !== 'drawing' || !d) return { ok: false, error: 'Сейчас не тянут карты' };
    const idx = d.seats.indexOf(seat);
    if (idx < 0) return { ok: false, error: 'Карту тянет другой игрок' };
    if (d.cards[idx]) return { ok: false, error: 'Вы уже вытянули карту' };
    d.cards[idx] = E.cardId(this.drawDeck.pop());
    if (d.cards[0] && d.cards[1]) {
      const [a, b] = d.cards.map(E.parseCard);
      d.tie = a.r === b.r;
      if (d.tie) {
        this.say('Равные карты — тянут заново');
        this.schedule(() => { if (this.phase === 'drawing' && this.draw === d) { this.startDrawing(); this.changed(); } }, this.delays.drawTie);
      } else {
        d.winner = a.r > b.r ? d.seats[0] : d.seats[1];
        this.schedule(() => {
          if (this.phase !== 'drawing' || this.draw !== d) return;
          // старшая карта — называет козырь; раздаёт сидящий перед ним
          this.order = { dealer: (d.winner + 3) % 4, caller: d.winner };
          this.startGame();
          this.changed();
        }, this.delays.draw);
      }
    }
    this.changed();
    this.kick();
    return { ok: true };
  }

  startGame() {
    this.checkComposition();
    this.counterComp = this.compKey();
    this.draw = null;
    this.phase = 'game';
    this.gameNo++;
    this.game = new E.Game({ dealer: this.order.dealer, caller: this.order.caller, rng: this.rng });
    this.game.setFreeOrder(this.freeOrder);
    this.game.no = this.gameNo;
    this.game.comp = [0, 1, 2, 3].map((s) => ({ id: this.identity(s), name: this.nameOf(s), bot: this.isBot(s) }));
    this.ready.clear();
    this.revealRequests.clear();
    this.kick();
  }

  // ------------------------------------------------------------ игровые действия
  chooseTrump(pid, choice) {
    const seat = this.seatOf(pid);
    return this.doTrump(seat, choice);
  }

  doTrump(seat, choice) {
    if (!this.game) return { ok: false, error: 'Игра не идёт' };
    const r = this.game.chooseTrump(seat, choice);
    if (!r.ok) return r;
    if (r.type === 'eighth') {
      const g = this.game;
      this.schedule(() => {
        if (this.game !== g) return;
        g.finishReveal();
        this.changed();
        this.kick();
      }, this.delays.reveal8);
    }
    this.changed();
    this.kick();
    return { ok: true };
  }

  play(pid, id) {
    return this.doPlay(this.seatOf(pid), id);
  }

  doPlay(seat, id) {
    const g = this.game;
    if (!g || this.phase !== 'game') return { ok: false, error: 'Игра не идёт' };
    const r = g.play(seat, id);
    if (!r.ok) return r;
    // ТҮРП человека-соперника — бот может ахнуть
    if (g.trick.length === 1 && g.trick[0].card.s === g.trump && !this.isBot(seat)) {
      for (const b of this.botsOfTeam(1 - E.teamOf(seat))) this.botEmote(b, 5, 0.3);
    }
    for (const v of r.newlyCatchable) this.maybeBotCatch(v);
    if (r.trickComplete) {
      this.schedule(() => {
        if (this.game !== g || g.phase !== 'trickEnd') return;
        const res = g.resolveTrick();
        if (g.phase === 'over') { this.onGameOver(); this.gameOverEmotes(); }
        else if (res && this.isBot(res.winner)) this.botEmote(res.winner, 4, 0.15);
        this.changed();
        this.kick();
      }, this.delays.trickEnd);
    }
    this.changed();
    this.kick();
    return { ok: true };
  }

  /** Бот-соперник нажимает «Жульничество» с вероятностью ~50%. */
  maybeBotCatch(v) {
    const cheaterTeam = E.teamOf(v.seat);
    const bots = [0, 1, 2, 3].filter((s) => this.isBot(s) && E.teamOf(s) !== cheaterTeam);
    if (!bots.length || this.rng() >= 0.5) return;
    const seat = bots[Math.floor(this.rng() * bots.length)];
    const g = this.game;
    const d = this.delays.botCatchMin + this.rng() * (this.delays.botCatchMax - this.delays.botCatchMin);
    this.schedule(() => {
      if (this.game !== g) return;
      this.doCatch(seat);
    }, d);
  }

  catchCheat(pid) {
    const seat = this.seatOf(pid);
    if (seat < 0) return { ok: true };
    return this.doCatch(seat);
  }

  doCatch(seat) {
    const g = this.game;
    if (!g || this.phase !== 'game') return { ok: true };
    const v = g.catchCheat(seat);
    if (v) { // иначе — молча ничего
      this.onGameOver();
      const ct = E.teamOf(seat);
      for (const b of this.botsOfTeam(ct)) this.botEmote(b, b === seat ? 2 : 0, 0.7);
      for (const b of this.botsOfTeam(1 - ct)) this.botEmote(b, 5, 0.6);
      this.changed();
      this.kick();
    }
    return { ok: true };
  }

  onGameOver() {
    this.ready.clear();
    this.revealRequests.clear();
  }

  requestReveal(pid, seat) {
    const me = this.seatOf(pid);
    if (me < 0 || !this.gameOver()) return { ok: false, error: 'Просить можно только после игры' };
    if (seat === me || !(seat >= 0 && seat < 4)) return { ok: false, error: 'Нельзя' };
    if (this.game.revealed[seat]) return { ok: false, error: 'Карты уже открыты' };
    if (!this.revealRequests.has(seat)) this.revealRequests.set(seat, me);
    this.ready.delete(seat);
    this.changed();
    this.kick();
    return { ok: true };
  }

  reveal(pid) { return this.doReveal(this.seatOf(pid)); }

  doReveal(seat) {
    if (!this.gameOver() || seat < 0) return { ok: false, error: 'Нельзя' };
    this.game.reveal(seat);
    this.revealRequests.delete(seat);
    this.changed();
    this.kick();
    return { ok: true };
  }

  /** После игры: соперник нажал карту в открытой руке — проверка на жульничество. */
  accuse(pid, seat, id) {
    const me = this.seatOf(pid);
    if (me < 0 || !this.gameOver()) return { ok: false, error: 'Нельзя' };
    if (!(seat >= 0 && seat < 4)) return { ok: false, error: 'Нельзя' };
    const r = this.game.accuse(me, seat, String(id));
    if (!r.ok) return r;
    if (r.caught) for (const b of this.botsOfTeam(E.teamOf(seat))) this.botEmote(b, 5, 0.7);
    if (r.caught) this.say(`${this.nameOf(me)} поймал(а) ${this.nameOf(seat)}: ДОҢУЗ КҮРТ!`); // промах — молча
    this.changed();
    return r;
  }

  setReady(pid) { return this.doReady(this.seatOf(pid)); }

  doReady(seat) {
    if (!this.gameOver() || seat < 0) return { ok: false, error: 'Нельзя' };
    if (this.revealRequests.has(seat)) return { ok: false, error: 'Сначала откройте карты' };
    this.ready.add(seat);
    this.tryFinalize();
    this.changed();
    this.kick();
    return { ok: true };
  }

  outcomeKind(o) { return o.kind; }

  tryFinalize() {
    if (!this.gameOver()) return;
    if (!this.full()) return;
    for (let s = 0; s < 4; s++) if (!this.ready.has(s)) return;
    if (this.revealRequests.size) return;
    const g = this.game;
    const outcome = g.finalOutcome();
    const before = E.counterValue(this.counter, this.S);
    if (this.S > 0) this.counter = E.applyStake(this.counter, outcome, outcome.callerTeam);
    const after = E.counterValue(this.counter, this.S);
    this.gamesDone++;
    this.history.unshift({
      no: g.no,
      winner: outcome.winner,
      kind: outcome.kind,
      tricks: outcome.tricks,
      trump: g.trump,
      callerTeam: outcome.callerTeam,
      cheaters: outcome.cheaters.map((s) => g.comp[s].name),
      flipped: outcome.flipped,
      S: this.S,
      before, after,
      players: g.comp.map((p) => p.name),
    });
    if (this.history.length > 100) this.history.pop();
    this.order = E.nextDealerCaller(g.dealer, g.caller, outcome);
    const due = this.S > 0 ? E.payoutDue(this.counter) : null;
    if (due !== null) {
      this.phase = 'payout';
      this.payout = { team: due, S: this.S, amount: 2 * this.S, comp: g.comp, confirmed: new Set() };
      this.game = null;
      return;
    }
    this.afterFinalize();
  }

  afterFinalize() {
    this.game = null;
    this.payout = null;
    this.phase = 'lobby';
    this.ready.clear();
    this.revealRequests.clear();
    this.checkComposition();
    if (this.full()) this.startGame();
  }

  confirmPayout(pid) { return this.doConfirmPayout(this.seatOf(pid)); }

  doConfirmPayout(seat) {
    if (this.phase !== 'payout' || seat < 0) return { ok: false, error: 'Нечего подтверждать' };
    this.payout.confirmed.add(seat);
    this.checkPayoutDone();
    this.changed();
    this.kick();
    return { ok: true };
  }

  checkPayoutDone() {
    if (this.phase !== 'payout' || !this.payout) return;
    if ([0, 1, 2, 3].every((s) => !this.seats[s] || this.payout.confirmed.has(s))) {
      const p = this.payout;
      for (let s = 0; s < 4; s++) {
        const who = p.comp[s];
        if (!who.id) continue;
        const st = this.stats.get(who.id) || { name: who.name, total: 0, bot: who.bot };
        st.name = who.name;
        st.total += E.teamOf(s) === p.team ? p.S : -p.S;
        this.stats.set(who.id, st);
      }
      this.counter = E.newCounter();
      this.say('Выплата подтверждена, счётчик обнулён');
      this.afterFinalize();
    }
  }

  // ------------------------------------------------------------ ставка
  proposeStake(pid, amount) {
    if (this.seatOf(pid) < 0) return { ok: false, error: 'Сначала сядьте за стол' };
    amount = Math.round(Number(amount));
    if (!Number.isFinite(amount) || amount < 0 || amount > 1000000 || amount % 2) {
      return { ok: false, error: 'Ставка — чётное число сом от 0' };
    }
    if (!E.counterIsZero(this.counter)) return { ok: false, error: 'Менять ставку можно только при нулевом счётчике' };
    if (this.proposal) return { ok: false, error: 'Уже идёт голосование' };
    if (amount === this.S) return { ok: false, error: 'Такая ставка уже стоит' };
    this.proposal = { amount, by: pid, votes: { [pid]: true } };
    this.resolveProposal();
    this.changed();
    return { ok: true };
  }

  voteStake(pid, yes) {
    if (!this.proposal) return { ok: false, error: 'Нет голосования' };
    if (this.seatOf(pid) < 0) return { ok: false, error: 'Голосуют сидящие игроки' };
    this.proposal.votes[pid] = !!yes;
    this.resolveProposal();
    this.changed();
    return { ok: true };
  }

  resolveProposal() {
    const p = this.proposal;
    if (!p) return;
    const voters = this.humanPids();
    if (voters.some((v) => p.votes[v] === false)) {
      this.proposal = null;
      this.say(`Ставка ${p.amount} сом отклонена`);
      return;
    }
    if (voters.every((v) => p.votes[v] === true)) {
      this.proposal = null;
      if (!E.counterIsZero(this.counter)) { this.say('Счётчик не на нуле — ставка не изменена'); return; }
      this.S = p.amount;
      this.say(`Новая ставка: ${p.amount} сом`);
    }
  }

  // ------------------------------------------------------------ эмоции ботов
  botsOfTeam(team) { return [0, 1, 2, 3].filter((s) => this.isBot(s) && E.teamOf(s) === team); }

  /** Бот показывает эмоцию с вероятностью chance (не чаще раза в 6 с). Эмоции не влияют на игру. */
  botEmote(seat, e, chance = 1, delay = 500) {
    if (!this.isBot(seat) || Math.random() >= chance) return;
    const now = Date.now();
    if (now - (this.lastBotEmote[seat] || 0) < 6000) return;
    this.lastBotEmote[seat] = now;
    this.schedule(() => { if (this.isBot(seat)) this.onEmote(this, seat, e); }, delay + Math.random() * 800);
  }

  gameOverEmotes() {
    const r = this.game && this.game.result;
    if (!r) return;
    const w = r.winner;
    const shut = r.kind === 'shutout';
    for (const b of this.botsOfTeam(w)) this.botEmote(b, shut ? 0 : (Math.random() < 0.5 ? 6 : 4), shut ? 0.8 : 0.6, 900);
    for (const b of this.botsOfTeam(1 - w)) this.botEmote(b, shut ? 5 : (Math.random() < 0.6 ? 3 : 2), shut ? 0.7 : 0.4, 1200);
  }

  /** Человек долго думает (25 с) — кто-то из ботов зевает 🥱. */
  armWaitEmote() {
    if (this.waitTimer) { clearTimeout(this.waitTimer); this.timers.delete(this.waitTimer); this.waitTimer = null; }
    const g = this.game;
    if (this.phase !== 'game' || !g) return;
    const waiting = g.phase === 'play' ? g.waitingSeats() : g.phase === 'trump' ? [g.caller] : [];
    if (!waiting.some((s) => this.seats[s] && !this.isBot(s))) return;
    const bots = [0, 1, 2, 3].filter((s) => this.isBot(s));
    if (!bots.length) return;
    this.waitTimer = this.schedule(() => {
      this.waitTimer = null;
      this.botEmote(bots[Math.floor(Math.random() * bots.length)], 7, 1, 0);
    }, 25000);
  }

  // ------------------------------------------------------------ вне очереди
  /** Сколько игр осталось ждать игроку до следующего предложения (раз в 4 игры). */
  orderCooldown(pid) {
    if (!this.orderVoteUsed.has(pid)) return 0;
    return Math.max(0, 4 - (this.gamesDone - this.orderVoteUsed.get(pid)));
  }

  proposeOrder(pid) {
    if (this.seatOf(pid) < 0) return { ok: false, error: 'Сначала сядьте за стол' };
    if (this.orderVote) return { ok: false, error: 'Уже идёт голосование' };
    const left = this.orderCooldown(pid);
    if (left > 0) return { ok: false, error: `Предлагать можно раз в 4 игры — ещё ${left}` };
    this.orderVoteUsed.set(pid, this.gamesDone);
    this.orderVote = { want: !this.freeOrder, by: pid, votes: { [pid]: true } };
    this.resolveOrder();
    this.changed();
    return { ok: true };
  }

  voteOrder(pid, yes) {
    if (!this.orderVote) return { ok: false, error: 'Нет голосования' };
    if (this.seatOf(pid) < 0) return { ok: false, error: 'Голосуют сидящие игроки' };
    this.orderVote.votes[pid] = !!yes;
    this.resolveOrder();
    this.changed();
    return { ok: true };
  }

  resolveOrder() {
    const v = this.orderVote;
    if (!v) return;
    const voters = this.humanPids();
    const label = v.want ? 'Вне очереди' : 'Строго по очереди';
    if (voters.some((x) => v.votes[x] === false)) { this.orderVote = null; this.say(`«${label}» — не все согласны`); return; }
    if (!voters.every((x) => v.votes[x] === true)) return;
    this.orderVote = null;
    this.freeOrder = v.want;
    if (this.game) this.game.setFreeOrder(v.want);
    this.say(v.want ? 'Включено «вне очереди»: после захода ходит кто угодно' : 'Выключено «вне очереди»: ходят строго по очереди');
    this.kick();
  }

  // ------------------------------------------------------------ боты
  /** Запланировать действие бота, если сейчас его очередь. */
  kick() {
    if (this.botTimer) return;
    const act = this.nextBotAction();
    if (!act) return;
    this.botTimer = this.schedule(() => {
      this.botTimer = null;
      const again = this.nextBotAction();
      if (again && again.key === act.key) again.run();
      this.kick();
    }, act.delay);
  }

  nextBotAction() {
    const g = this.game;
    if (this.phase === 'drawing' && this.draw) {
      const d = this.draw;
      for (let i = 0; i < 2; i++) {
        const seat = d.seats[i];
        if (!d.cards[i] && this.isBot(seat)) {
          return { key: `draw${d.n}-${i}`, delay: this.delays.botDraw, run: () => this.doDraw(seat) };
        }
      }
    }
    if (this.phase === 'game' && g) {
      if (g.phase === 'trump' && this.isBot(g.caller)) {
        const seat = g.caller;
        return { key: `trump${g.no}`, delay: this.delays.botTrump, run: () => this.doTrump(seat, Bot.chooseTrump(g.hands[seat])) };
      }
      if (g.phase === 'play') {
        // Заход — только turn; после захода боты кладут по очереди от заходившего,
        // но люди могут вмешаться в любой момент (свободный порядок).
        const start = g.trick.length ? g.trick[0].seat : g.turn;
        const waiting = g.waitingSeats();
        for (let k = 0; k < 4 && start !== null; k++) {
          const seat = (start + k) % 4;
          if (waiting.includes(seat) && this.isBot(seat)) {
            return { key: `play${g.no}-${g.round}-${seat}`, delay: this.delays.botMove, run: () => this.doPlay(seat, Bot.choosePlay(g, seat)) };
          }
        }
      }
      if (g.phase === 'over') {
        for (const [seat] of this.revealRequests) {
          if (this.isBot(seat)) return { key: `rev${g.no}-${seat}`, delay: this.delays.botReveal, run: () => this.doReveal(seat) };
        }
        for (let s = 0; s < 4; s++) {
          if (this.isBot(s) && !this.ready.has(s) && !this.revealRequests.has(s)) {
            return { key: `ready${g.no}-${s}`, delay: this.delays.botReady, run: () => this.doReady(s) };
          }
        }
      }
    }
    if (this.phase === 'payout') {
      for (let s = 0; s < 4; s++) {
        if (this.isBot(s) && !this.payout.confirmed.has(s)) {
          return { key: `pay${s}`, delay: this.delays.botPayout, run: () => this.doConfirmPayout(s) };
        }
      }
    }
    return null;
  }

  // ------------------------------------------------------------ представление для клиента
  view(pid) {
    const seat = this.seatOf(pid);
    const me = this.players.get(pid);
    const g = this.game;
    const cv = E.counterValue(this.counter, this.S);
    const seats = this.seats.map((s, i) => {
      if (!s) return { seat: i, team: E.teamOf(i), empty: true };
      const p = s.kind === 'human' ? this.players.get(s.pid) : null;
      return {
        seat: i,
        team: E.teamOf(i),
        bot: s.kind === 'bot',
        name: this.nameOf(i),
        online: s.kind === 'bot' ? true : !!(p && p.online),
        me: s.kind === 'human' && s.pid === pid,
      };
    });
    const spectators = [...this.players.values()].filter((p) => this.seatOf(p.pid) < 0).map((p) => ({ name: p.name, online: p.online, me: p.pid === pid }));

    const v = {
      code: this.code,
      version: this.version,
      phase: this.phase,
      me: { pid, seat, name: me ? me.name : '' },
      seats,
      spectators,
      canSeat: this.canSeat(),
      notice: this.notice,
      stake: {
        S: this.S,
        value: cv,
        zero: E.counterIsZero(this.counter),
        proposal: this.proposal && {
          amount: this.proposal.amount,
          byName: (this.players.get(this.proposal.by) || {}).name || '',
          mine: this.proposal.by === pid,
          myVote: this.proposal.votes[pid],
          votes: this.humanPids().map((x) => ({ name: (this.players.get(x) || {}).name, vote: this.proposal.votes[x] })),
        },
      },
      draw: this.draw,
      swap: this.swap && {
        incoming: this.swap.to === pid,
        outgoing: this.swap.from === pid,
        fromName: (this.players.get(this.swap.from) || {}).name,
        toName: (this.players.get(this.swap.to) || {}).name,
      },
      stats: [...this.stats.values()].sort((a, b) => b.total - a.total),
      history: this.history.slice(0, 30),
      nextOrder: this.order,
      freeOrder: this.freeOrder,
      orderVote: this.orderVote && {
        want: this.orderVote.want,
        byName: (this.players.get(this.orderVote.by) || {}).name || '',
        myVote: this.orderVote.votes[pid],
      },
      orderCooldown: this.orderCooldown(pid),
      game: null,
      payout: null,
    };

    if (this.phase === 'payout' && this.payout) {
      const p = this.payout;
      const loserName = E.TEAM_NAMES[1 - p.team];
      v.payout = {
        team: p.team,
        amount: p.amount,
        text: `${loserName} переводят ${p.amount} сом ${p.team === 0 ? 'Красным' : 'Чёрным'} на MBank`,
        confirmed: [0, 1, 2, 3].map((s) => p.confirmed.has(s)),
        myRole: seat < 0 ? null : (E.teamOf(seat) === p.team ? 'receive' : 'pay'),
      };
    }

    if (g && this.phase === 'game') {
      const handCounts = g.hands.map((h) => h.length);
      const over = g.phase === 'over';
      const gv = {
        no: g.no,
        dealer: g.dealer,
        caller: g.caller,
        trump: g.trump,
        trumpMode: g.trumpMode,
        phase: g.phase,
        turn: g.turn,
        waiting: g.waitingSeats(),
        round: g.round,
        tricks: g.tricksWon.slice(),
        piles: g.piles.slice(),
        handCounts,
        myHand: seat >= 0 ? g.sortedHand(seat).map(E.cardId) : [],
        allowed: seat >= 0 ? g.allowedIds(seat) : [],
        mustLeadTrump: g.mustLeadTrump && g.leader === seat && g.trick.length === 0,
        trick: g.trick.map((p) => ({ seat: p.seat, id: E.cardId(p.card) })),
        trickWinner: g.phase === 'trickEnd' ? g.pendingWinner : null,
        lastTrick: g.history.length ? {
          winner: g.history[g.history.length - 1].winner,
          plays: g.history[g.history.length - 1].plays.map((p) => ({ seat: p.seat, id: E.cardId(p.card) })),
        } : null,
        eighth: g.phase === 'reveal8' ? { seat: g.caller, id: E.cardId(g.eighthCard) } : null,
        eighthKnown: g.trumpMode === 'eighth' && g.phase !== 'reveal8' ? E.cardId(g.eighthCard) : null,
        result: null,
      };
      if (over) {
        const o = g.finalOutcome();
        const proofs = [];
        const shown = new Set();
        const pushProof = (vi) => {
          if (shown.has(vi.id)) return;
          shown.add(vi.id);
          const h = g.history.find((x) => x.round === vi.round);
          const curr = vi.round === g.round ? g.trick : null;
          proofs.push({
            seat: vi.seat,
            name: this.nameOf(vi.seat),
            round: vi.round,
            leadSuit: vi.leadSuit,
            card: E.cardId(vi.card),
            held: vi.heldCards.map(E.cardId),
            proofCard: vi.proofCard ? E.cardId(vi.proofCard) : null,
            proofRound: vi.proofRound,
            plays: (h ? h.plays : (curr || [])).map((p) => ({ seat: p.seat, id: E.cardId(p.card) })),
          });
        };
        if (g.result.violation) pushProof(g.result.violation);
        for (const vi of g.revealedViolations()) pushProof(vi);
        let preview = null;
        if (this.S > 0) {
          preview = { before: cv, after: E.counterValue(E.applyStake(this.counter, o, o.callerTeam), this.S) };
        }
        gv.result = {
          winner: o.winner,
          kind: o.kind,
          flipped: o.flipped,
          tricks: o.tricks,
          callerTeam: o.callerTeam,
          shutout: g.result.shutout,
          kurtTeam: g.result.shutout ? 1 - g.result.winner : null,
          caughtDuringGame: !!o.caughtDuringGame,
          catcher: o.catcher,
          cheaters: o.cheaters,
          proofs,
          revealed: g.revealed.slice(),
          revealedHands: g.revealed.map((r, s) => (r ? g.sortedHand(s).map(E.cardId) : null)),
          // проверки после вскрытия: какую карту нажали и доказано ли
          accused: [0, 1, 2, 3].map((s) => (g.accused && g.accused.has(s) ? g.accused.get(s) : null)),
          ready: [0, 1, 2, 3].map((s) => this.ready.has(s)),
          revealRequests: [0, 1, 2, 3].map((s) => (this.revealRequests.has(s) ? this.revealRequests.get(s) : null)),
          mustReveal: seat >= 0 && this.revealRequests.has(seat),
          preview,
          next: E.nextDealerCaller(g.dealer, g.caller, o),
        };
      }
      v.game = gv;
    }
    return v;
  }
}

module.exports = { Room, DEFAULT_DELAYS };
