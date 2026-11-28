'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../server/engine');
const { Game, parseCard, cardId } = E;

const c = (id) => parseCard(id);
const ids = (cards) => cards.map(cardId);
// Места на экране 1..4 → внутренние 0..3
const P = (n) => n - 1;

/** Строит колоду так, чтобы у мест оказались заданные руки (по 13 карт, в порядке получения). */
function deckFor(dealer, hands) {
  const deck = [];
  const pos = [0, 0, 0, 0];
  for (const size of [5, 4, 4]) {
    for (let i = 1; i <= 4; i++) {
      const seat = (dealer + i) % 4;
      deck.push(...hands[seat].slice(pos[seat], pos[seat] + size).map(c));
      pos[seat] += size;
    }
  }
  return deck;
}

/** Игра в фазе розыгрыша с заданными руками и козырем. */
function playing({ trump, hands, dealer = 0 }) {
  const g = new Game({ dealer, deck: E.shuffle(E.makeDeck()) });
  g.hands = hands.map((h) => h.map(c));
  g.trump = trump;
  g.startPlay();
  return g;
}

function trick(trump, cards) {
  const plays = cards.map((id, i) => ({ seat: i, card: c(id) }));
  return cards[E.trickWinnerIndex(plays, trump)];
}

// ------------------------------------------------- 1–3: кто выигрывает раунд
test('1. Козырь ♠: 3♥ В♦ Д♦ К♦ → выигрывает 3♥', () => {
  assert.equal(trick('S', ['H3', 'D11', 'D12', 'D13']), 'H3');
});
test('2. Козырь ♠: 9♥ В♦ Д♦ 2♠ → выигрывает 2♠', () => {
  assert.equal(trick('S', ['H9', 'D11', 'D12', 'S2']), 'S2');
});
test('3. Козырь ♠: 5♦ Т♦ 3♠ 10♠ → выигрывает 10♠', () => {
  assert.equal(trick('S', ['D5', 'D14', 'S3', 'S10']), 'S10');
});
test('Карта не той масти не имеет силы, даже туз', () => {
  assert.equal(trick('S', ['H2', 'D14', 'C14', 'H3']), 'H3');
});

// ------------------------------------------------- 4–5: козырное правило
test('4. Заход козырем: при наличии козыря другую масть положить нельзя', () => {
  const g = playing({
    trump: 'S',
    hands: [['C2', 'D3'], ['S5', 'H14', 'D14'], ['S2', 'H2'], ['H3', 'H4']],
  });
  g.leader = 0; g.turn = 0;
  g.hands[0] = [c('S9'), c('D3')];
  assert.ok(g.play(0, 'S9').ok);
  assert.deepEqual(g.allowedIds(1), ['S5']);
  const r = g.play(1, 'H14');
  assert.equal(r.ok, false);
  assert.ok(g.canPlay(1));
  assert.ok(g.play(1, 'S5').ok);
  // у игрока 3 нет козыря... есть S2 → только S2
  assert.deepEqual(g.allowedIds(2), ['S2']);
  assert.ok(g.play(2, 'S2').ok);
  // у игрока 4 козыря нет — можно любую
  assert.deepEqual(g.allowedIds(3).sort(), ['H3', 'H4']);
  assert.equal(g.violations.length, 0);
});

test('По умолчанию ходят строго по очереди', () => {
  const g = playing({ trump: 'S', hands: [['H10', 'C2'], ['H2', 'C3'], ['H4', 'C4'], ['H5', 'C5']] });
  g.leader = 0; g.turn = 0;
  assert.ok(g.play(0, 'H10').ok);
  assert.equal(g.play(3, 'H5').ok, false, 'четвёртый не может раньше второго');
  assert.deepEqual(g.waitingSeats(), [1]);
  assert.ok(g.play(1, 'H2').ok);
  assert.equal(g.turn, 2);
});

test('Вне очереди: включили посреди раунда и выключили обратно', () => {
  const g = playing({ trump: 'S', hands: [['H10', 'C2'], ['H2', 'C3'], ['H4', 'C4'], ['H5', 'C5']] });
  g.leader = 0; g.turn = 0;
  g.play(0, 'H10');
  g.setFreeOrder(true);
  assert.ok(g.play(3, 'H5').ok);
  g.setFreeOrder(false);
  assert.equal(g.turn, 1, 'очередь — ближайшему от заходившего, кто ещё не клал');
  assert.equal(g.play(2, 'H4').ok, false);
});

test('После захода остальные кладут в любом порядке, по одной карте (вне очереди)', () => {
  const g = playing({ trump: 'S', hands: [['H10', 'C2'], ['H2', 'C3'], ['H4', 'C4'], ['H5', 'C5']] });
  g.leader = 0; g.turn = 0;
  g.setFreeOrder(true);
  assert.equal(g.play(2, 'H4').ok, false, 'до захода класть нельзя');
  assert.ok(g.play(0, 'H10').ok);
  assert.deepEqual(g.waitingSeats(), [1, 2, 3]);
  assert.ok(g.play(3, 'H5').ok, 'четвёртый может раньше второго');
  assert.equal(g.play(3, 'C5').ok, false, 'второй раз в раунде нельзя');
  assert.equal(g.play(0, 'C2').ok, false, 'заходивший уже положил');
  assert.ok(g.play(1, 'H2').ok);
  assert.ok(g.play(2, 'H4').ok);
  assert.equal(g.phase, 'trickEnd');
  g.resolveTrick();
  assert.equal(g.turn, 0, 'взял раунд старший — он и заходит');
});

test('5. Зашёл козырем и выиграл → следующий раунд только козырем (пока есть)', () => {
  const g = playing({
    trump: 'S',
    hands: [['S14', 'S13', 'H5'], ['S2', 'C2', 'C3'], ['D2', 'D3', 'D4'], ['C4', 'C5', 'C6']],
  });
  g.leader = 0; g.turn = 0;
  g.play(0, 'S14'); g.play(1, 'S2'); g.play(2, 'D2'); g.play(3, 'C4');
  g.resolveTrick();
  assert.equal(g.turn, 0);
  assert.equal(g.mustLeadTrump, true);
  assert.deepEqual(g.allowedIds(0), ['S13']);
  assert.equal(g.play(0, 'H5').ok, false);
  g.play(0, 'S13'); g.play(1, 'C2'); g.play(2, 'D3'); g.play(3, 'C5');
  g.resolveTrick();
  // козыри кончились — можно любую
  assert.deepEqual(g.allowedIds(0), ['H5']);
});

test('5b. Если заходившего козырем перебили — правило снимается', () => {
  const g = playing({
    trump: 'S',
    hands: [['S10', 'S3', 'H5'], ['S14', 'C2', 'C3'], ['D2', 'D3', 'D4'], ['C4', 'C5', 'C6']],
  });
  g.leader = 0; g.turn = 0;
  g.play(0, 'S10'); g.play(1, 'S14'); g.play(2, 'D2'); g.play(3, 'C4');
  g.resolveTrick();
  assert.equal(g.turn, 1);
  assert.equal(g.mustLeadTrump, false);
  assert.deepEqual(g.allowedIds(1).sort(), ['C2', 'C3']);
});

// ------------------------------------------------- 6–11: жульничество
function cheatGame() {
  // Игрок 2 (место 1) имеет ♥, но кладёт ♣ на заход ♥.
  return playing({
    trump: 'S',
    hands: [
      ['H10', 'D2', 'D3', 'C9'],
      ['H2', 'C3', 'D5', 'H3'],
      ['H4', 'D4', 'C4', 'D9'],
      ['H5', 'D6', 'C5', 'D10'],
    ],
  });
}

test('6. Заход ♥, есть ♥, кладёт ♣ → ход принят, нарушение записано', () => {
  const g = cheatGame();
  g.leader = 0; g.turn = 0;
  g.play(0, 'H10');
  const r = g.play(1, 'C3');
  assert.equal(r.ok, true);
  assert.ok(r.violation);
  assert.equal(g.violations.length, 1);
  assert.equal(g.violations[0].seat, 1);
  assert.equal(g.violations[0].leadSuit, 'H');
  assert.equal(g.violations[0].catchable, false);
});

test('7. «Жульничество» до того, как жульник походил ♥ → ничего', () => {
  const g = cheatGame();
  g.leader = 0; g.turn = 0;
  g.play(0, 'H10'); g.play(1, 'C3');
  assert.equal(g.catchCheat(0), null);
  assert.equal(g.result, null);
  assert.notEqual(g.phase, 'over');
});

test('8. Жульник позже кладёт ♥ → соперник ловит, команда жульника проиграла', () => {
  const g = cheatGame();
  g.leader = 0; g.turn = 0;
  g.play(0, 'H10'); g.play(1, 'C3'); g.play(2, 'H4'); g.play(3, 'H5');
  g.resolveTrick(); // выиграл H10 → ходит 0
  g.play(0, 'D2'); g.play(1, 'H2'); // жульник кладёт ♥
  assert.equal(g.violations[0].catchable, true);
  g.play(2, 'D4'); g.play(3, 'D6');
  g.resolveTrick();
  // напарник жульника нажимает — ничего (это своя команда)
  assert.equal(g.catchCheat(3), null);
  // соперник нажимает в любой момент
  const v = g.catchCheat(2);
  assert.ok(v);
  assert.equal(g.phase, 'over');
  assert.equal(g.result.winner, 0);
  assert.equal(g.result.kind, 'caught');
  assert.equal(g.result.cheater, 1);
  assert.equal(v.proofCard.s, 'H');
  assert.deepEqual(g.finalOutcome().cheaters, [1]);
});

test('9. Иконку нажали без нарушения → ничего', () => {
  const g = cheatGame();
  g.leader = 0; g.turn = 0;
  g.play(0, 'H10'); g.play(1, 'H2');
  assert.equal(g.catchCheat(0), null);
  assert.equal(g.catchCheat(1), null);
  assert.equal(g.phase, 'play');
});

test('10. Нарушение не поймано, команда жульника набрала 7 → вскрытие переворачивает победу', () => {
  const g = cheatGame();
  g.leader = 0; g.turn = 0;
  g.play(0, 'H10'); g.play(1, 'C3');
  g.endGame({ winner: 1, kind: 'normal' }); // команда жульника набрала 7
  assert.equal(g.finalOutcome().winner, 1);
  g.reveal(0); // у игрока 1 нарушений нет
  assert.equal(g.finalOutcome().winner, 1);
  const vs = g.reveal(1);
  assert.equal(vs.length, 1);
  assert.equal(g.finalOutcome().winner, 1, 'просто открытые карты ничего не решают');
  assert.deepEqual(g.finalOutcome().cheaters, []);
  assert.equal(g.accuse(1, 1, 'H2').ok, false, 'свою команду проверять нельзя');
  assert.equal(g.accuse(0, 1, 'H2').caught, true, 'нажали карту ♥, которую он прятал');
  const o = g.finalOutcome();
  assert.equal(o.winner, 0);
  assert.equal(o.kind, 'caught');
  assert.equal(o.flipped, true);
  assert.deepEqual(o.cheaters, [1]);
});

test('10b. Нарушение у проигравшей команды → результат не меняется, но жульник отмечен', () => {
  const g = cheatGame();
  g.leader = 0; g.turn = 0;
  g.play(0, 'H10'); g.play(1, 'C3');
  g.endGame({ winner: 0, kind: 'normal' });
  g.reveal(1);
  g.accuse(2, 1, 'H3');
  const o = g.finalOutcome();
  assert.equal(o.winner, 0);
  assert.equal(o.kind, 'normal');
  assert.deepEqual(o.cheaters, [1]);
});

test('После игры: нажали не ту карту → не доказано, вторая попытка запрещена', () => {
  const g = cheatGame();
  g.leader = 0; g.turn = 0;
  g.play(0, 'H10'); g.play(1, 'C3');
  g.endGame({ winner: 1, kind: 'normal' });
  assert.equal(g.accuse(0, 1, 'H2').ok, false, 'сначала карты должны быть открыты');
  g.reveal(1);
  const r = g.accuse(0, 1, 'D5');
  assert.equal(r.ok, true);
  assert.equal(r.caught, false);
  assert.equal(g.accuse(2, 1, 'H2').ok, false, 'попытка одна');
  assert.equal(g.finalOutcome().winner, 1);
  assert.deepEqual(g.finalOutcome().cheaters, []);
});

test('11. Обе команды жульничали: побеждает первая нажавшая; после игры результат не меняется', () => {
  const mk = () => {
    const g = playing({
      trump: 'S',
      hands: [
        ['H10', 'C10', 'D2', 'H8'],
        ['H2', 'C3', 'C12', 'D5'],
        ['H4', 'D4', 'C4', 'D9'],
        ['H5', 'D6', 'C5', 'D10'],
      ],
    });
    g.leader = 0; g.turn = 0;
    g.play(0, 'H10'); g.play(1, 'C3'); g.play(2, 'H4'); g.play(3, 'H5'); // нарушение места 1 (♥)
    g.resolveTrick();
    g.play(0, 'C10'); g.play(1, 'C12'); g.play(2, 'C4'); g.play(3, 'C5');
    g.resolveTrick(); // выиграл 1
    g.play(1, 'D5'); g.play(2, 'D4'); g.play(3, 'D6'); g.play(0, 'H8'); // нарушение места 0 (♦, есть D2)
    g.resolveTrick();
    return g;
  };
  // ни одно ещё не ловимо
  let g = mk();
  assert.equal(g.catchCheat(0), null);
  assert.equal(g.catchCheat(1), null);
  // в игре: делаем оба ловимыми (место 0 кладёт ♦, место 1 кладёт ♥)
  g.turn = 3; g.leader = 3;
  g.hands[3] = [c('D10')]; g.hands[0] = [c('D2')]; g.hands[1] = [c('H2')]; g.hands[2] = [c('D9')];
  g.play(3, 'D10'); g.play(0, 'D2'); g.play(1, 'H2'); g.play(2, 'D9');
  assert.ok(g.violations.find((v) => v.seat === 0).catchable);
  assert.ok(g.violations.find((v) => v.seat === 1).catchable);
  const v = g.catchCheat(3); // команда 1 нажала первой → ловит место 0
  assert.equal(v.seat, 0);
  assert.equal(g.result.winner, 1);
  assert.equal(g.catchCheat(0), null, 'после окончания нажатие ничего не меняет');
  assert.equal(g.result.winner, 1);

  // после игры: нарушения у обеих команд → результат не меняется
  g = mk();
  g.endGame({ winner: 1, kind: 'normal' });
  g.reveal(1);
  g.accuse(0, 1, 'H2');
  assert.equal(g.finalOutcome().winner, 0); // пока пойман только жульник-победитель
  g.reveal(0);
  g.accuse(1, 0, 'D2');
  const o = g.finalOutcome();
  assert.equal(o.winner, 1);
  assert.equal(o.flipped, false);
  assert.deepEqual(o.cheaters.sort(), [0, 1]);
});

test('В козырный заход нарушение не записывается (там ход блокируется)', () => {
  const g = playing({ trump: 'S', hands: [['S9'], ['H2', 'C3'], ['H4'], ['H5']] });
  g.leader = 0; g.turn = 0;
  g.play(0, 'S9'); g.play(1, 'C3');
  assert.equal(g.violations.length, 0);
});

// ------------------------------------------------- 12–15: кто раздаёт
test('12. Раздавал 1, называл 2, команда 2/4 выиграла 7:3 → снова 1 и 2', () => {
  assert.deepEqual(E.nextDealerCaller(P(1), P(2), { winner: 1, kind: 'normal' }), { dealer: P(1), caller: P(2) });
});
test('13. Раздавал 1, называл 2, команда 2/4 проиграла (обычно, 0:7, поймана) → раздаёт 2, называет 3', () => {
  for (const kind of ['normal', 'shutout', 'caught']) {
    assert.deepEqual(E.nextDealerCaller(P(1), P(2), { winner: 0, kind }), { dealer: P(2), caller: P(3) });
  }
});
test('14. Раздавал 1, называл 2, команда 2/4 выиграла 7:0 → раздаёт 3, называет 4', () => {
  assert.deepEqual(E.nextDealerCaller(P(1), P(2), { winner: 1, kind: 'shutout' }), { dealer: P(3), caller: P(4) });
  // и в самой игре фиксируется сухая победа
  const g = playing({ trump: 'S', hands: [[], [], [], []] });
  g.tricksWon = [0, 6];
  g.phase = 'trickEnd';
  g.trick = [{ seat: 0, card: c('H2') }, { seat: 1, card: c('H14') }, { seat: 2, card: c('H3') }, { seat: 3, card: c('H4') }];
  g.resolveTrick();
  assert.equal(g.result.kind, 'shutout');
  assert.equal(g.result.shutout, true);
  assert.equal(E.TEAM_NAMES[1 - g.result.winner], 'Красные');
});
test('15. Раздавал 1, называл 2, команду 1/3 поймали → порядок не меняется', () => {
  assert.deepEqual(E.nextDealerCaller(P(1), P(2), { winner: 1, kind: 'caught' }), { dealer: P(1), caller: P(2) });
});
test('Раздаёт 4 → называет 1', () => {
  assert.equal(new Game({ dealer: P(4) }).caller, P(1));
});

// ------------------------------------------------- 16–19: ставки
const S = 200;
const R = 0, B = 1;
const val = (cnt) => {
  const v = E.counterValue(cnt, S);
  return v.team === null ? 0 : (v.team === R ? v.amount : -v.amount);
};
// helpers: исход игры
const won = (team) => ({ winner: team, kind: 'normal' });
const shut = (team) => ({ winner: team, kind: 'shutout' });
const caught = (team) => ({ winner: team, kind: 'caught' });

test('16a. Красные: 100 → 200 → 300 → 200; Чёрные назвали и победили → 100; Чёрные назвали и проиграли → 200', () => {
  let k = E.newCounter();
  k = E.applyStake(k, won(R), R); assert.equal(val(k), 100);
  k = E.applyStake(k, won(R), R); assert.equal(val(k), 200);
  k = E.applyStake(k, won(R), R); assert.equal(val(k), 300);
  k = E.applyStake(k, won(B), R); assert.equal(val(k), 200);
  k = E.applyStake(k, won(B), B); assert.equal(val(k), 100);
  k = E.applyStake(k, won(R), B); assert.equal(val(k), 200);
});
test('16b. Чёрные назвали, Красные победили; затем Красные назвали и победили → 100', () => {
  let k = E.newCounter();
  k = E.applyStake(k, won(R), B); assert.equal(val(k), 0);
  k = E.applyStake(k, won(R), R); assert.equal(val(k), 100);
});
test('16c. Счётчик 0, Чёрные всухую → у Чёрных 200', () => {
  assert.equal(val(E.applyStake(E.newCounter(), shut(B), R)), -200);
  assert.equal(val(E.applyStake(E.newCounter(), shut(B), B)), -200);
});
test('16d. У Чёрных 100; всухую или поймали → 200', () => {
  const k = { locked: 0, half: B };
  assert.equal(val(E.applyStake(k, shut(B), B)), -200);
  assert.equal(val(E.applyStake(k, caught(B), B)), -200);
});
test('16e. У Чёрных 300; поймали Красных → 400 → выплата', () => {
  const k = E.applyStake({ locked: -1, half: B }, caught(B), B);
  assert.equal(val(k), -400);
  assert.equal(E.payoutDue(k), B);
});
test('16f. У Красных 100; Чёрные поймали Красных → у Чёрных 200', () => {
  assert.equal(val(E.applyStake({ locked: 0, half: R }, caught(B), R)), -200);
});
test('16g. У Красных 200; Чёрные всухую или поймали → 0', () => {
  assert.equal(val(E.applyStake({ locked: 1, half: null }, shut(B), R)), 0);
  assert.equal(val(E.applyStake({ locked: 1, half: null }, caught(B), B)), 0);
});
test('16h. У Красных 300; Чёрные поймали → 0', () => {
  assert.equal(val(E.applyStake({ locked: 1, half: R }, caught(B), R)), 0);
});
test('17. Достижение 400 при S=200 → выплата Красным', () => {
  let k = E.newCounter();
  for (let i = 0; i < 4; i++) k = E.applyStake(k, won(R), R);
  assert.equal(val(k), 400);
  assert.equal(E.payoutDue(k), R);
  // Комнатная логика выплаты проверяется в room.test.js
});

// ------------------------------------------------- 20: 8-я карта
test('20. «8-я карта»: козырь = масть 8-й карты называющего, карта возвращается в руку', () => {
  const dealer = 0, caller = 1;
  const hands = [[], [], [], []];
  const all = E.makeDeck().map(cardId);
  for (let s = 0; s < 4; s++) hands[s] = all.slice(s * 13, s * 13 + 13);
  // 8-я карта места 1 — hands[1][7]
  const deck = deckFor(dealer, hands);
  const g = new Game({ dealer, deck });
  assert.equal(g.caller, caller);
  assert.equal(g.hands[caller].length, 5);
  assert.ok(g.hands.every((h) => h.length === 5));
  const r = g.chooseTrump(caller, 'eighth');
  assert.equal(r.type, 'eighth');
  assert.equal(cardId(r.card), hands[1][7]);
  assert.equal(g.trump, hands[1][7][0]);
  assert.equal(g.phase, 'reveal8');
  assert.ok(g.hands.every((h) => h.length === 9));
  g.finishReveal();
  assert.equal(g.phase, 'play');
  assert.ok(g.hands.every((h) => h.length === 13));
  assert.ok(ids(g.hands[caller]).includes(hands[1][7]), '8-я карта в руке');
  assert.equal(g.turn, caller, 'первым ходит назвавший козырь');
});

test('Выбор масти раздаёт ещё 4+4 и первым ходит называющий', () => {
  const g = new Game({ dealer: 3 });
  assert.equal(g.chooseTrump(1, 'H').ok, false);
  assert.ok(g.chooseTrump(0, 'H').ok);
  assert.equal(g.trump, 'H');
  assert.ok(g.hands.every((h) => h.length === 13));
  assert.equal(g.turn, 0);
});

// ------------------------------------------------- 21: сортировка
test('21. Сортировка: козыри первыми, затем чередование цветов, внутри по возрастанию', () => {
  const hand = ['D3', 'S14', 'H2', 'C5', 'S2', 'D14', 'H11', 'C2'].map(c);
  assert.deepEqual(ids(E.sortHand(hand, 'D')), ['D3', 'D14', 'S2', 'S14', 'H2', 'H11', 'C2', 'C5']);
  assert.deepEqual(ids(E.sortHand(hand, 'H')), ['H2', 'H11', 'S2', 'S14', 'D3', 'D14', 'C2', 'C5']);
  assert.deepEqual(ids(E.sortHand(hand, 'S')), ['S2', 'S14', 'H2', 'H11', 'C2', 'C5', 'D3', 'D14']);
  // без козыря — просто чередование
  assert.deepEqual(ids(E.sortHand(hand, null)), ['S2', 'S14', 'H2', 'H11', 'C2', 'C5', 'D3', 'D14']);
  // нет одной масти: козырь ♣, есть ♠ ♥ → ♣ ♥ ♠
  assert.deepEqual(ids(E.sortHand(['S3', 'H4', 'C9'].map(c), 'C')), ['C9', 'H4', 'S3']);
});
