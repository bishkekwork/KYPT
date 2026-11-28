'use strict';
/** Простые, но разумные боты. Никогда не жульничают. */
const E = require('./engine');

const BOT_NAMES = ['Бот Айбек', 'Бот Нурлан', 'Бот Айгуль', 'Бот Бакыт', 'Бот Жылдыз', 'Бот Эрмек', 'Бот Чолпон', 'Бот Азамат'];

/** Выбор козыря по первым 5 картам: самая длинная/сильная масть, иначе «8-я карта». */
function chooseTrump(hand5) {
  const bySuit = {};
  for (const c of hand5) (bySuit[c.s] = bySuit[c.s] || []).push(c.r);
  let best = null;
  let bestScore = -1;
  for (const [s, ranks] of Object.entries(bySuit)) {
    const score = ranks.length * 100 + ranks.reduce((a, b) => a + b, 0);
    if (score > bestScore) { bestScore = score; best = s; }
  }
  const ranks = bySuit[best];
  const strong = ranks.length >= 3 || (ranks.length === 2 && Math.max(...ranks) >= 12);
  return strong ? best : 'eighth';
}

/** Сила карты в текущем раунде (для сравнения с текущим победителем). */
function beats(card, winCard, lead, trump) {
  if (card.s === trump && winCard.s !== trump) return true;
  if (card.s === trump && winCard.s === trump) return card.r > winCard.r;
  if (winCard.s === trump) return false;
  return card.s === lead && card.r > winCard.r;
}

const lowest = (cards, trump) =>
  cards.slice().sort((a, b) => (a.s === trump) - (b.s === trump) || a.r - b.r)[0];

/** Ход бота. Возвращает id карты. */
function choosePlay(game, seat) {
  const legalIds = game.honestIds(seat);
  const hand = game.hands[seat];
  const legal = hand.filter((c) => legalIds.includes(E.cardId(c)));
  const trump = game.trump;
  const trick = game.trick;

  // Своё вскрытие козырей/руки: что уже вышло
  const played = new Set();
  for (const h of game.history) for (const p of h.plays) played.add(E.cardId(p.card));
  for (const p of trick) played.add(E.cardId(p.card));
  const isTopOfSuit = (card) => {
    for (let r = card.r + 1; r <= 14; r++) {
      const id = card.s + r;
      if (!played.has(id) && !hand.some((c) => E.cardId(c) === id)) return false;
    }
    return true;
  };

  if (trick.length === 0) {
    // Заход
    if (legal.every((c) => c.s === trump)) {
      const sorted = legal.slice().sort((a, b) => b.r - a.r);
      return E.cardId(isTopOfSuit(sorted[0]) ? sorted[0] : sorted[sorted.length - 1]);
    }
    const nonTrump = legal.filter((c) => c.s !== trump);
    const winners = nonTrump.filter(isTopOfSuit).sort((a, b) => b.r - a.r);
    if (winners.length) return E.cardId(winners[0]);
    // много козырей — вытягиваем козыри старшим, если он «главный»
    const trumps = legal.filter((c) => c.s === trump).sort((a, b) => b.r - a.r);
    if (trumps.length >= 4 && isTopOfSuit(trumps[0])) return E.cardId(trumps[0]);
    // младшая карта самой длинной некозырной масти
    const bySuit = {};
    for (const c of nonTrump) (bySuit[c.s] = bySuit[c.s] || []).push(c);
    const longest = Object.values(bySuit).sort((a, b) => b.length - a.length)[0];
    return E.cardId(longest.sort((a, b) => a.r - b.r)[0]);
  }

  const lead = trick[0].card.s;
  const wIdx = E.trickWinnerIndex(trick, trump);
  const winPlay = trick[wIdx];
  const partnerWinning = E.teamOf(winPlay.seat) === E.teamOf(seat);
  const last = trick.length === 3;

  const winning = legal.filter((c) => beats(c, winPlay.card, lead, trump)).sort((a, b) =>
    (a.s === trump) - (b.s === trump) || a.r - b.r);

  if (partnerWinning) {
    const safe = last || winPlay.card.s === trump || isTopOfSuit(winPlay.card);
    if (safe || winning.length === 0) return E.cardId(lowest(legal, trump));
  }
  if (winning.length) {
    if (last) return E.cardId(winning[0]);
    // не последний: бьём «главной» картой, если есть, иначе младшей выигрывающей
    const top = winning.filter((c) => c.s === trump || isTopOfSuit(c));
    return E.cardId((top.length ? top : winning)[0]);
  }
  return E.cardId(lowest(legal, trump));
}

module.exports = { BOT_NAMES, chooseTrump, choosePlay };
