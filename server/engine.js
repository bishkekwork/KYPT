'use strict';
/**
 * КҮРТ — чистый игровой движок (без сети, без таймеров).
 *
 * Места: 0..3 (на экране 1..4), идут ПРОТИВ часовой стрелки: следующий после s — (s+1)%4.
 * Команды: места 0 и 2 — команда 0 (Красные), места 1 и 3 — команда 1 (Чёрные).
 * Карта: { s: 'S'|'C'|'H'|'D', r: 2..14 }, id = s + r (например 'H12' — дама червей).
 */

const SUITS = ['S', 'C', 'H', 'D'];
const RED_SUITS = new Set(['H', 'D']);
const TEAM_NAMES = ['Красные', 'Чёрные'];
const TRICKS_TO_WIN = 7;

const isRed = (s) => RED_SUITS.has(s);
const teamOf = (seat) => seat % 2;
const nextSeat = (seat) => (seat + 1) % 4;
const partnerOf = (seat) => (seat + 2) % 4;
const cardId = (c) => c.s + c.r;
const parseCard = (id) => ({ s: id[0], r: Number(id.slice(1)) });

function makeDeck() {
  const deck = [];
  for (const s of SUITS) for (let r = 2; r <= 14; r++) deck.push({ s, r });
  return deck;
}

function shuffle(deck, rng = Math.random) {
  const d = deck.slice();
  for (let i = d.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d;
}

/**
 * Победитель раунда. plays: [{seat, card}] в порядке ходов. Возвращает индекс в plays.
 * 1) самый старший козырь; 2) иначе самая старшая карта масти первого хода.
 */
function trickWinnerIndex(plays, trump) {
  const lead = plays[0].card.s;
  let best = 0;
  for (let i = 1; i < plays.length; i++) {
    const c = plays[i].card;
    const b = plays[best].card;
    const cTrump = c.s === trump;
    const bTrump = b.s === trump;
    if (cTrump && !bTrump) best = i;
    else if (cTrump && bTrump) { if (c.r > b.r) best = i; }
    else if (!cTrump && !bTrump && c.s === lead && b.s === lead && c.r > b.r) best = i;
  }
  return best;
}

/** Порядок мастей: козырь первым, затем чередование цветов (чёрная/красная). */
function suitOrder(presentSuits, trump) {
  const base = ['S', 'H', 'C', 'D'];
  const remaining = base.filter((s) => presentSuits.includes(s) && s !== trump);
  const order = [];
  if (trump && presentSuits.includes(trump)) order.push(trump);
  let lastColor = trump ? isRed(trump) : null;
  while (remaining.length) {
    let idx = lastColor === null ? 0 : remaining.findIndex((s) => isRed(s) !== lastColor);
    if (idx < 0) idx = 0;
    const s = remaining.splice(idx, 1)[0];
    order.push(s);
    lastColor = isRed(s);
  }
  return order;
}

/** Сортировка руки: козыри первыми (2→Т), затем масти с чередованием цвета, внутри по возрастанию. */
function sortHand(hand, trump = null) {
  const present = [...new Set(hand.map((c) => c.s))];
  const order = suitOrder(present, trump);
  return hand.slice().sort((a, b) => order.indexOf(a.s) - order.indexOf(b.s) || a.r - b.r);
}

/** Кто раздаёт и кто называет в следующей игре. outcome: { winner: team, kind: 'normal'|'shutout'|'caught' } */
function nextDealerCaller(dealer, caller, outcome) {
  const callerTeam = teamOf(caller);
  if (outcome.winner === callerTeam) {
    if (outcome.kind === 'shutout') {
      const d = partnerOf(dealer);
      return { dealer: d, caller: nextSeat(d) };
    }
    return { dealer, caller };
  }
  return { dealer: caller, caller: nextSeat(caller) };
}

// ---------------------------------------------------------------- СТАВКИ
/**
 * Счётчик: { locked, half }
 *  locked — целое число полных ставок S со знаком: >0 в пользу Красных (команда 0), <0 — Чёрных.
 *  half   — null | 0 | 1 : у какой команды временная половина S/2.
 */
const newCounter = () => ({ locked: 0, half: null });
const teamSign = (team) => (team === 0 ? 1 : -1);
const counterIsZero = (c) => c.locked === 0 && c.half === null;

/** Применить результат игры к счётчику. outcome: { winner, kind }, callerTeam — команда, назвавшая козырь. */
function applyStake(counter, outcome, callerTeam) {
  const c = { locked: counter.locked, half: counter.half };
  const w = outcome.winner;
  const loser = 1 - w;
  if (outcome.kind === 'shutout' || outcome.kind === 'caught') {
    if (c.half === loser) c.half = null;
    if (c.half === w) c.half = null;
    c.locked += teamSign(w);
  } else if (w === callerTeam) {
    if (c.half === w) { c.half = null; c.locked += teamSign(w); }
    else c.half = w;
  } else {
    c.half = null; // половина назвавших сгорает
  }
  return c;
}

/** Значение счётчика в сомах: { amount, team } (team = null при нуле). */
function counterValue(counter, S) {
  let v = counter.locked * S;
  if (counter.half !== null) v += teamSign(counter.half) * (S / 2);
  if (v === 0) return { amount: 0, team: null, full: 0, half: false };
  const team = v > 0 ? 0 : 1;
  const amount = Math.abs(v);
  return { amount, team, full: Math.floor(amount / S), half: amount % S !== 0 };
}

/** Нужна ли выплата: закреплено 2×S в пользу одной команды. Возвращает команду-получателя или null. */
function payoutDue(counter) {
  if (counter.locked >= 2) return 0;
  if (counter.locked <= -2) return 1;
  return null;
}

// ---------------------------------------------------------------- ИГРА
class Game {
  /**
   * @param {object} o
   * @param {number} o.dealer — раздающий
   * @param {number} [o.caller] — называющий (по умолчанию следующий после раздающего)
   * @param {Array}  [o.deck] — колода (для тестов можно задать)
   * @param {Function} [o.rng]
   */
  constructor({ dealer, caller, deck, rng = Math.random }) {
    this.dealer = dealer;
    this.caller = caller === undefined ? nextSeat(dealer) : caller;
    this.deck = (deck || shuffle(makeDeck(), rng)).slice();
    this.hands = [[], [], [], []];
    this.packets = 0;
    this.trump = null;
    this.trumpMode = null; // 'suit' | 'eighth'
    this.eighthCard = null;
    this.phase = 'trump'; // trump | reveal8 | play | trickEnd | over
    this.turn = null;
    this.leader = this.caller;
    this.trick = [];
    this.round = 1;
    this.tricksWon = [0, 0];
    this.piles = [0, 0, 0, 0];
    this.history = []; // [{round, plays, winner}]
    this.mustLeadTrump = false;
    this.violations = []; // скрытый журнал
    this.result = null;
    this.revealed = [false, false, false, false];
    this.freeOrder = false;
    this.lastTrickWinner = null;
    this.dealPacket(5);
  }

  /** Раздать пакет: по size карт каждому, начиная со следующего после раздающего. */
  dealPacket(size) {
    for (let i = 1; i <= 4; i++) {
      const seat = (this.dealer + i) % 4;
      this.hands[seat].push(...this.deck.splice(0, size));
    }
    this.packets++;
  }

  sortedHand(seat) { return sortHand(this.hands[seat], this.trump); }

  /** Называющий выбирает масть ('S'|'C'|'H'|'D') или 'eighth'. */
  chooseTrump(seat, choice) {
    if (this.phase !== 'trump') return { ok: false, error: 'Сейчас не выбор козыря' };
    if (seat !== this.caller) return { ok: false, error: 'Козырь называет другой игрок' };
    if (choice === 'eighth') {
      this.dealPacket(4);
      this.eighthCard = this.hands[this.caller][7];
      this.trump = this.eighthCard.s;
      this.trumpMode = 'eighth';
      this.phase = 'reveal8';
      return { ok: true, type: 'eighth', card: this.eighthCard };
    }
    if (!SUITS.includes(choice)) return { ok: false, error: 'Неизвестная масть' };
    this.trump = choice;
    this.trumpMode = 'suit';
    this.dealPacket(4);
    this.dealPacket(4);
    this.startPlay();
    return { ok: true, type: 'suit' };
  }

  /** После показа 8-й карты: раздать последний пакет и начать игру. */
  finishReveal() {
    if (this.phase !== 'reveal8') return false;
    this.dealPacket(4);
    this.startPlay();
    return true;
  }

  startPlay() {
    this.phase = 'play';
    this.leader = this.caller;
    this.turn = this.caller;
  }

  hasSuit(seat, suit) { return this.hands[seat].some((c) => c.s === suit); }

  /**
   * Кто может положить карту сейчас. Заходит один (turn), а после захода
   * остальные кладут по одной карте в любом порядке, не дожидаясь очереди.
   */
  canPlay(seat) {
    if (this.phase !== 'play') return false;
    if (this.trick.length === 0 || !this.freeOrder) return this.turn === seat;
    return this.trick.length < 4 && !this.trick.some((p) => p.seat === seat);
  }

  /** Режим «вне очереди»: после захода любой порядок. По умолчанию выключен — строго по очереди. */
  setFreeOrder(on) {
    this.freeOrder = !!on;
    if (this.phase !== 'play' || this.trick.length === 0) return;
    if (this.freeOrder) { this.turn = null; return; }
    // выключили посреди раунда — очередь у ближайшего (против часовой) от заходившего, кто ещё не клал
    let s = this.trick[0].seat;
    for (let k = 0; k < 4; k++, s = nextSeat(s)) {
      if (!this.trick.some((p) => p.seat === s)) { this.turn = s; return; }
    }
  }

  /** Места, которые ещё должны положить карту в этом раунде. */
  waitingSeats() {
    if (this.phase !== 'play') return [];
    if (this.trick.length === 0 || !this.freeOrder) return this.turn === null ? [] : [this.turn];
    return [0, 1, 2, 3].filter((s) => this.canPlay(s));
  }

  /**
   * Карты, которые интерфейс разрешает положить (блокируется только козырное правило).
   * Некозырная масть НЕ блокируется — это возможность жульничать.
   */
  allowedIds(seat) {
    if (!this.canPlay(seat)) return [];
    const hand = this.hands[seat];
    const trump = this.trump;
    if (this.trick.length === 0) {
      if (this.mustLeadTrump && this.leader === seat && this.hasSuit(seat, trump)) {
        return hand.filter((c) => c.s === trump).map(cardId);
      }
      return hand.map(cardId);
    }
    const lead = this.trick[0].card.s;
    if (lead === trump && this.hasSuit(seat, trump)) return hand.filter((c) => c.s === trump).map(cardId);
    return hand.map(cardId);
  }

  /** Честные ходы (для ботов): обязательно в масть. */
  honestIds(seat) {
    const allowed = this.allowedIds(seat);
    if (this.trick.length === 0) return allowed;
    const lead = this.trick[0].card.s;
    const follow = allowed.filter((id) => id[0] === lead);
    return follow.length ? follow : allowed;
  }

  play(seat, id) {
    if (this.phase !== 'play') return { ok: false, error: 'Сейчас нельзя ходить' };
    if (!this.canPlay(seat)) {
      if (this.trick.some((p) => p.seat === seat)) return { ok: false, error: 'Вы уже положили карту в этом раунде' };
      return { ok: false, error: this.trick.length ? 'Не ваш ход' : 'Сейчас заходит другой игрок' };
    }
    const hand = this.hands[seat];
    const idx = hand.findIndex((c) => cardId(c) === id);
    if (idx < 0) return { ok: false, error: 'Нет такой карты' };
    if (!this.allowedIds(seat).includes(id)) return { ok: false, error: 'Нужно ходить козырем' };
    const card = hand[idx];

    // Скрытая фиксация нарушения: некозырный заход, масть есть, но положена другая карта.
    let violation = null;
    if (this.trick.length > 0) {
      const lead = this.trick[0].card.s;
      if (lead !== this.trump && card.s !== lead && this.hasSuit(seat, lead)) {
        violation = {
          id: this.violations.length + 1,
          seat,
          round: this.round,
          leadSuit: lead,
          card: { ...card },
          heldCards: hand.filter((c) => c.s === lead).map((c) => ({ ...c })),
          catchable: false,
          proofCard: null,
          proofRound: null,
        };
      }
    }
    // Ранее сделанное нарушение становится «ловимым», когда жульник сам кладёт карту той масти.
    const newlyCatchable = [];
    for (const v of this.violations) {
      if (v.seat === seat && !v.catchable && v.leadSuit === card.s) {
        v.catchable = true;
        v.proofCard = { ...card };
        v.proofRound = this.round;
        newlyCatchable.push(v);
      }
    }
    if (violation) this.violations.push(violation);

    hand.splice(idx, 1);
    this.trick.push({ seat, card });
    if (this.trick.length === 4) {
      this.phase = 'trickEnd';
      this.turn = null;
      const w = this.trick[trickWinnerIndex(this.trick, this.trump)].seat;
      this.pendingWinner = w;
      return { ok: true, trickComplete: true, winner: w, violation, newlyCatchable };
    }
    this.turn = this.freeOrder ? null : nextSeat(seat); // вне очереди — любой из оставшихся
    return { ok: true, trickComplete: false, violation, newlyCatchable };
  }

  /** Завершить раунд: стопка уходит к напарнику победителя. */
  resolveTrick() {
    if (this.phase !== 'trickEnd') return null;
    const plays = this.trick;
    const winner = plays[trickWinnerIndex(plays, this.trump)].seat;
    const team = teamOf(winner);
    this.tricksWon[team]++;
    this.piles[partnerOf(winner)]++;
    this.history.push({ round: this.round, plays: plays.map((p) => ({ seat: p.seat, card: { ...p.card } })), winner });
    this.mustLeadTrump = plays[0].card.s === this.trump && plays[0].seat === winner;
    this.leader = winner;
    this.lastTrickWinner = winner;
    this.trick = [];
    this.pendingWinner = null;
    this.round++;
    if (this.tricksWon[team] >= TRICKS_TO_WIN) {
      const shut = this.tricksWon[1 - team] === 0;
      this.endGame({ winner: team, kind: shut ? 'shutout' : 'normal' });
      return { winner, gameOver: true };
    }
    this.phase = 'play';
    this.turn = winner;
    return { winner, gameOver: false };
  }

  endGame(r) {
    this.phase = 'over';
    this.turn = null;
    this.result = {
      ...r,
      callerTeam: teamOf(this.caller),
      tricks: this.tricksWon.slice(),
      shutout: this.tricksWon[r.winner] >= TRICKS_TO_WIN && this.tricksWon[1 - r.winner] === 0,
    };
  }

  /**
   * Нажатие иконки «Жульничество» игроком seat во время игры.
   * Возвращает null, если ловимого нарушения у соперников нет (ничего не происходит).
   */
  catchCheat(seat) {
    if (!['play', 'trickEnd'].includes(this.phase)) return null;
    const myTeam = teamOf(seat);
    const v = this.violations.find((x) => x.catchable && teamOf(x.seat) !== myTeam);
    if (!v) return null;
    this.endGame({ winner: myTeam, kind: 'caught', caughtDuringGame: true, cheater: v.seat, violation: v, catcher: seat });
    return v;
  }

  hasCatchableAgainst(team) {
    return this.violations.some((x) => x.catchable && teamOf(x.seat) !== team);
  }

  /** После игры: игрок открывает оставшиеся карты. Возвращает его нарушения (для тестов; в итог они идут только после accuse). */
  reveal(seat) {
    this.revealed[seat] = true;
    return this.violations.filter((v) => v.seat === seat);
  }

  /**
   * После игры соперник нажимает карту в открытой руке игрока seat.
   * Если это карта масти, в которую тот не пошёл, имея её, — жульничество доказано.
   * У команды одна попытка на каждого открытого игрока. До нажатия ничего не известно.
   */
  accuse(by, seat, id) {
    if (this.phase !== 'over') return { ok: false, error: 'Только после игры' };
    if (!this.revealed[seat]) return { ok: false, error: 'Карты не открыты' };
    if (teamOf(by) === teamOf(seat)) return { ok: false, error: 'Можно проверять только соперников' };
    if (!this.hands[seat].some((c) => cardId(c) === id)) return { ok: false, error: 'Нет такой карты' };
    if (!this.accused) this.accused = new Map(); // seat → { by, id, caught }
    if (this.accused.has(seat)) return { ok: false, error: 'Попытка уже использована' };
    const hits = this.violations.filter((v) => v.seat === seat && v.heldCards.some((c) => cardId(c) === id));
    for (const v of hits) v.exposed = true;
    this.accused.set(seat, { by, id, caught: hits.length > 0 });
    return { ok: true, caught: hits.length > 0 };
  }

  revealedViolations() {
    return this.violations.filter((v) => v.exposed && this.revealed[v.seat]);
  }

  /** Итог с учётом вскрытия карт после игры. */
  finalOutcome() {
    const base = this.result;
    if (!base) return null;
    const found = this.revealedViolations();
    const cheaters = [...new Set([...(base.cheater !== undefined ? [base.cheater] : []), ...found.map((v) => v.seat)])];
    if (base.caughtDuringGame) return { ...base, cheaters, flipped: false };
    const winnerHas = found.some((v) => teamOf(v.seat) === base.winner);
    const loserHas = found.some((v) => teamOf(v.seat) !== base.winner);
    if (winnerHas && !loserHas) {
      return { ...base, winner: 1 - base.winner, kind: 'caught', flipped: true, cheaters };
    }
    return { ...base, cheaters, flipped: false };
  }
}

module.exports = {
  SUITS, TEAM_NAMES, TRICKS_TO_WIN,
  isRed, teamOf, nextSeat, partnerOf, cardId, parseCard,
  makeDeck, shuffle, trickWinnerIndex, suitOrder, sortHand,
  nextDealerCaller,
  newCounter, applyStake, counterValue, counterIsZero, payoutDue, teamSign,
  Game,
};
