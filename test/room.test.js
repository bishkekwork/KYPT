'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../server/engine');
const Bot = require('../server/bot');
const { Room, DEFAULT_DELAYS } = require('../server/room');

const fast = Object.fromEntries(Object.keys(DEFAULT_DELAYS).map((k) => [k, 1]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cond, ms = 2000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('Не дождались условия');
    await sleep(2);
  }
}

function soloRoom(opts = {}) {
  const room = new Room('1234', { delays: fast, ...opts });
  room.addPlayer('human-1', 'Я');
  for (const s of [1, 2, 3]) room.addBot('human-1', s);
  return room;
}

/** Ведёт человека (место 0) честно, как бота, пока не выполнится условие. */
async function drive(room, until, limit = 20000) {
  for (let i = 0; i < limit; i++) {
    if (until()) return;
    const g = room.game;
    const seat = room.seatOf('human-1');
    if (room.phase === 'drawing') room.drawCard('human-1');
    if (room.phase === 'game' && g) {
      if (g.phase === 'trump' && g.caller === seat) room.chooseTrump('human-1', Bot.chooseTrump(g.hands[seat]));
      else if (g.canPlay(seat)) room.play('human-1', Bot.choosePlay(g, seat));
      else if (g.phase === 'over' && !room.ready.has(seat)) room.setReady('human-1');
    }
    if (room.phase === 'payout' && !room.payout.confirmed.has(seat)) room.confirmPayout('human-1');
    await sleep(2);
  }
  throw new Error('Не дождались');
}

test('22. Один человек + 3 бота (один — напарник) — игра проходит до конца', async () => {
  const room = soloRoom();
  assert.equal(room.seats[2].kind, 'bot', 'напарник — бот');
  assert.ok(room.start('human-1').ok);
  await drive(room, () => room.history.length >= 2);
  const h = room.history[room.history.length - 1];
  assert.ok(Math.max(...h.tricks) === 7);
  assert.deepEqual(h.cheaters, [], 'боты не жульничают');
  room.destroy();
});

test('Первая игра: карту тянут по нажатию игрока, старшая — называет козырь', async () => {
  const room = soloRoom();
  room.start('human-1');
  assert.equal(room.phase, 'drawing');
  assert.deepEqual(room.draw.seats, [0, 1], 'человек тянет за свою команду, бот — за соперников');
  await sleep(30);
  assert.equal(room.phase, 'drawing', 'без нажатия человека жеребьёвка не завершается');
  assert.ok(room.draw.cards[1], 'бот вытянул');
  assert.equal(room.draw.cards[0], null);
  assert.ok(!JSON.stringify(room.view('human-1')).includes('drawDeck'));
  assert.equal(room.drawCard('human-1').ok, true);
  assert.equal(room.drawCard('human-1').ok, false, 'второй раз нельзя');
  const d = room.draw;
  if (!d.tie) {
    const [a, b] = d.cards.map(E.parseCard);
    assert.equal(d.winner, a.r > b.r ? 0 : 1);
    await sleep(30);
    assert.equal(room.phase, 'game');
    assert.equal(room.game.caller, d.winner, 'старшая карта — называет козырь');
    assert.equal(E.nextSeat(room.game.dealer), d.winner);
  }
  room.destroy();
});

test('Вне очереди: по умолчанию выключено, включается голосованием, предлагать — раз в 4 игры', () => {
  const room = new Room('1', { delays: fast });
  room.addPlayer('aaaaaaaa1', 'А');
  room.addPlayer('bbbbbbbb2', 'Б');
  room.sit('bbbbbbbb2', 1);
  assert.equal(room.freeOrder, false);
  assert.ok(room.proposeOrder('aaaaaaaa1').ok);
  assert.equal(room.freeOrder, false, 'ждём второго');
  room.voteOrder('bbbbbbbb2', true);
  assert.equal(room.freeOrder, true);
  assert.equal(room.proposeOrder('aaaaaaaa1').ok, false, 'второй раз сразу нельзя');
  room.gamesDone += 4;
  assert.ok(room.proposeOrder('aaaaaaaa1').ok, 'через 4 игры можно');
  room.voteOrder('bbbbbbbb2', false);
  assert.equal(room.freeOrder, true, 'отказ — режим не меняется');
  room.destroy();
});

test('18. Ставку нельзя изменить при ненулевом счётчике', () => {
  const room = soloRoom();
  assert.ok(room.proposeStake('human-1', 200).ok); // один человек — сразу принято
  assert.equal(room.S, 200);
  room.counter = { locked: 0, half: 0 };
  const r = room.proposeStake('human-1', 500);
  assert.equal(r.ok, false);
  assert.equal(room.S, 200);
  room.destroy();
});

test('Ставка меняется только при согласии всех людей', () => {
  const room = new Room('1', { delays: fast });
  room.addPlayer('aaaaaaaa1', 'А');
  room.addPlayer('bbbbbbbb2', 'Б');
  room.proposeStake('aaaaaaaa1', 100);
  assert.equal(room.S, 0);
  room.voteStake('bbbbbbbb2', false);
  assert.equal(room.S, 0);
  assert.equal(room.proposal, null);
  room.proposeStake('aaaaaaaa1', 100);
  room.voteStake('bbbbbbbb2', true);
  assert.equal(room.S, 100);
  room.destroy();
});

test('19. Смена состава команд при ненулевом счётчике → обнуление', () => {
  const room = soloRoom();
  room.proposeStake('human-1', 200);
  room.counterComp = room.compKey();
  room.counter = { locked: 1, half: null };
  // пересадка внутри команды (поменять бота-напарника на нового бота) — новый человек/бот = новый состав
  room.removeBot('human-1', 2);
  assert.ok(E.counterIsZero(room.counter));
  room.destroy();
});

test('19b. Состав не менялся → счётчик сохраняется', () => {
  const room = soloRoom();
  room.counterComp = room.compKey();
  room.counter = { locked: 1, half: null };
  room.checkComposition();
  assert.equal(room.counter.locked, 1);
  room.destroy();
});

test('17. 400 при S=200 → надпись о переводе, ждём всех, обнуление и статистика ±200', async () => {
  const room = soloRoom();
  room.proposeStake('human-1', 200);
  room.counter = { locked: 1, half: 0 }; // у Красных 300
  room.counterComp = room.compKey();
  room.order = { dealer: 1, caller: 2 }; // называют Красные (2 = место 3)
  room.start('human-1');
  const g = room.game;
  // Красные ловят... проще: завершаем игру победой назвавших Красных
  g.chooseTrump(2, 'S');
  g.endGame({ winner: 0, kind: 'normal' });
  room.onGameOver();
  room.setReady('human-1');
  await waitFor(() => room.phase === 'payout'); // боты нажимают «Готов»
  const v = room.view('human-1');
  assert.equal(v.payout.text, 'Чёрные переводят 400 сом Красным на MBank');
  assert.equal(v.payout.myRole, 'receive');
  await waitFor(() => room.payout.confirmed.size === 3); // боты подтвердили, человек ещё нет
  assert.equal(room.phase, 'payout', 'игра ждёт человека');
  room.confirmPayout('human-1');
  assert.equal(room.phase, 'game', 'началась следующая игра');
  assert.ok(E.counterIsZero(room.counter));
  const stats = Object.fromEntries([...room.stats.values()].map((s) => [s.name, s.total]));
  assert.equal(stats['Я'], 200);
  assert.equal(stats[room.seats[2].name], 200);
  assert.equal(stats[room.seats[1].name], -200);
  assert.equal(stats[room.seats[3].name], -200);
  room.destroy();
});

test('Просьба открыть карты: бот открывает, игра ждёт; жульничество человека переворачивает победу', async () => {
  const room = soloRoom({ rng: () => 0.99 });
  room.order = { dealer: 3, caller: 0 };
  room.start('human-1');
  const g = room.game;
  g.chooseTrump(0, 'S');
  // искусственное нарушение человека (место 0), его команда победила
  g.violations.push({ id: 1, seat: 0, round: 1, leadSuit: 'H', card: { s: 'C', r: 2 }, heldCards: [{ s: 'H', r: 3 }], catchable: false, proofCard: null, proofRound: null });
  g.endGame({ winner: 0, kind: 'normal' });
  room.onGameOver();
  // бот просит человека открыть — у человека единственное действие
  room.requestReveal('human-1', 1);
  await sleep(40);
  assert.ok(g.revealed[1], 'бот открыл карты');
  room.revealRequests.set(0, 1);
  assert.equal(room.view('human-1').game.result.mustReveal, true);
  assert.equal(room.setReady('human-1').ok, false);
  room.reveal('human-1');
  g.hands[0] = [{ s: 'H', r: 3 }];
  assert.deepEqual(room.view('human-1').game.result.cheaters, [], 'карты открыты, но пока ничего не известно');
  assert.equal(g.accuse(1, 0, 'H3').caught, true); // соперник нажал спрятанную ♥
  const v = room.view('human-1').game.result;
  assert.equal(v.winner, 1);
  assert.equal(v.flipped, true);
  assert.deepEqual(v.cheaters, [0]);
  room.setReady('human-1');
  await sleep(40);
  assert.equal(room.history[0].winner, 1);
  assert.equal(room.history[0].kind, 'caught');
  // назвавшие (команда 0) проиграли → раздаёт назвавший
  assert.deepEqual(room.order, { dealer: 0, caller: 1 });
  room.destroy();
});

test('Отключение не заменяет игрока ботом и не двигает игру', async () => {
  const room = soloRoom();
  room.order = { dealer: 3, caller: 0 };
  room.start('human-1');
  room.setOnline('human-1', false);
  await sleep(30);
  assert.equal(room.game.phase, 'trump');
  assert.equal(room.seats[0].kind, 'human');
  assert.equal(room.view('human-1').game.myHand.length, 5);
  room.destroy();
});

test('Клиент не получает чужие карты', () => {
  const room = soloRoom();
  room.order = { dealer: 0, caller: 1 };
  room.start('human-1');
  const v = JSON.stringify(room.view('human-1'));
  for (const s of [1, 2, 3]) for (const c of room.game.hands[s]) {
    assert.ok(!v.includes(`"${E.cardId(c)}"`), 'чужая карта утекла');
  }
  room.destroy();
});
