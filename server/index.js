'use strict';
const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const { Room } = require('./room');

const PORT = process.env.PORT || 3000;
const app = express();
app.use(express.static(path.join(__dirname, '..', 'public'), { extensions: ['html'] }));
const server = http.createServer(app);
const io = new Server(server, { pingInterval: 10000, pingTimeout: 20000 });

const rooms = new Map(); // code → Room
const pidRoom = new Map(); // pid → code
const sockets = new Map(); // pid → Set<socket>

function broadcast(room) {
  for (const pid of room.players.keys()) {
    const set = sockets.get(pid);
    if (!set) continue;
    const view = room.view(pid);
    for (const s of set) s.emit('state', view);
  }
}

/** Разослать эмоцию всем в комнате. */
function emoteTo(room, seat, e) {
  for (const p of room.players.keys()) for (const s of sockets.get(p) || []) s.emit('emote', { seat, e });
}

function newCode() {
  for (let i = 0; i < 10000; i++) {
    const code = String(1000 + Math.floor(Math.random() * 9000));
    if (!rooms.has(code)) return code;
  }
  throw new Error('Нет свободных кодов');
}

function leaveCurrent(pid) {
  const code = pidRoom.get(pid);
  if (!code) return;
  const room = rooms.get(code);
  pidRoom.delete(pid);
  if (room) room.removePlayer(pid);
}

const cleanName = (n) => String(n || '').trim().slice(0, 16) || 'Игрок';

io.on('connection', (socket) => {
  let pid = null;
  const room = () => (pid && rooms.get(pidRoom.get(pid))) || null;
  const reply = (cb, r) => {
    if (r && r.ok === false && r.error) socket.emit('toast', r.error);
    if (typeof cb === 'function') cb(r || { ok: true });
  };

  socket.on('hello', ({ pid: p, name } = {}, cb) => {
    if (typeof p !== 'string' || p.length < 8 || p.length > 64) return reply(cb, { ok: false, error: 'Bad id' });
    pid = p;
    if (!sockets.has(pid)) sockets.set(pid, new Set());
    sockets.get(pid).add(socket);
    const r = room();
    if (r) {
      if (name) r.setName(pid, cleanName(name));
      r.setOnline(pid, true);
      return reply(cb, { ok: true, code: r.code });
    }
    pidRoom.delete(pid);
    reply(cb, { ok: true, code: null });
  });

  socket.on('create', ({ name } = {}, cb) => {
    if (!pid) return reply(cb, { ok: false, error: 'Нет соединения' });
    leaveCurrent(pid);
    const code = newCode();
    const r = new Room(code, { onChange: broadcast, onEmote: emoteTo });
    rooms.set(code, r);
    pidRoom.set(pid, code);
    r.addPlayer(pid, cleanName(name));
    reply(cb, { ok: true, code });
  });

  socket.on('join', ({ code, name } = {}, cb) => {
    if (!pid) return reply(cb, { ok: false, error: 'Нет соединения' });
    code = String(code || '').trim();
    const r = rooms.get(code);
    if (!r) return reply(cb, { ok: false, error: 'Комната не найдена' });
    if (pidRoom.get(pid) !== code) leaveCurrent(pid);
    pidRoom.set(pid, code);
    r.addPlayer(pid, cleanName(name));
    reply(cb, { ok: true, code });
  });

  socket.on('leave', (_, cb) => {
    if (pid) leaveCurrent(pid);
    socket.emit('state', null);
    reply(cb, { ok: true });
  });

  const act = (event, fn) => socket.on(event, (data = {}, cb) => {
    const r = room();
    if (!r) return reply(cb, { ok: false, error: 'Вы не в комнате' });
    try {
      reply(cb, fn(r, data || {}));
    } catch (e) {
      console.error(e);
      reply(cb, { ok: false, error: 'Ошибка сервера' });
    }
  });

  act('rename', (r, d) => { r.setName(pid, cleanName(d.name)); return { ok: true }; });
  act('sit', (r, d) => r.sit(pid, Number(d.seat)));
  act('addBot', (r, d) => r.addBot(pid, Number(d.seat)));
  act('removeBot', (r, d) => r.removeBot(pid, Number(d.seat)));
  act('swapRequest', (r, d) => r.requestSwap(pid, Number(d.seat)));
  act('swapAnswer', (r, d) => r.answerSwap(pid, !!d.accept));
  act('start', (r) => r.start(pid));
  act('drawCard', (r) => r.drawCard(pid));
  act('trump', (r, d) => r.chooseTrump(pid, String(d.choice)));
  act('play', (r, d) => r.play(pid, String(d.id)));
  act('cheat', (r) => r.catchCheat(pid));
  act('ready', (r) => r.setReady(pid));
  act('requestReveal', (r, d) => r.requestReveal(pid, Number(d.seat)));
  act('reveal', (r) => r.reveal(pid));
  act('accuse', (r, d) => r.accuse(pid, Number(d.seat), String(d.id)));
  act('proposeStake', (r, d) => r.proposeStake(pid, d.amount));
  act('voteStake', (r, d) => r.voteStake(pid, !!d.yes));
  act('payoutConfirm', (r) => r.confirmPayout(pid));
  act('orderPropose', (r) => r.proposeOrder(pid));
  act('orderVote', (r, d) => r.voteOrder(pid, !!d.yes));

  // Эмоции: видны всем в комнате, не чаще раза в 1.5 с
  let lastEmote = 0;
  act('emote', (r, d) => {
    const e = Number(d.e);
    const seat = r.seatOf(pid);
    if (!Number.isInteger(e) || e < 0 || e > 7 || seat < 0) return { ok: false };
    const now = Date.now();
    if (now - lastEmote < 1500) return { ok: false };
    lastEmote = now;
    for (const p of r.players.keys()) for (const s of sockets.get(p) || []) s.emit('emote', { seat, e });
    return { ok: true };
  });

  socket.on('disconnect', () => {
    if (!pid) return;
    const set = sockets.get(pid);
    if (set) {
      set.delete(socket);
      if (set.size === 0) {
        sockets.delete(pid);
        const r = room();
        if (r) r.setOnline(pid, false); // место сохраняется, ботом не заменяем
      }
    }
  });
});

// Удаляем комнаты, где никого нет онлайн более 6 часов
setInterval(() => {
  const now = Date.now();
  for (const [code, r] of rooms) {
    const anyOnline = [...r.players.values()].some((p) => p.online);
    if (!anyOnline && now - r.lastActive > 6 * 3600 * 1000) {
      r.destroy();
      rooms.delete(code);
      for (const pid of r.players.keys()) if (pidRoom.get(pid) === code) pidRoom.delete(pid);
    }
  }
}, 10 * 60 * 1000).unref();

server.listen(PORT, () => {
  console.log(`КҮРТ: http://localhost:${PORT}`);
});
