'use strict';
/* КҮРТ — клиент. Вся логика на сервере; клиент только показывает своё состояние и шлёт действия. */

// ------------------------------------------------------------------ константы
const SUIT = { S: '♠', C: '♣', H: '♥', D: '♦' };
const SUIT_NAME = { S: 'пики', C: 'трефы', H: 'черви', D: 'бубны' };
const RANK = { 11: 'В', 12: 'Д', 13: 'К', 14: 'Т' };
const TEAM = ['Красные', 'Чёрные'];
const TEAM_UP = ['КРАСНЫЕ', 'ЧЁРНЫЕ'];
const POS = ['bottom', 'right', 'top', 'left']; // относительное место: 0 — я, 1 — следующий (справа), 2 — напарник, 3 — слева

const $ = (sel, el = document) => el.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const isRedSuit = (s) => s === 'H' || s === 'D';
const rankStr = (r) => RANK[r] || String(r);
const parse = (id) => ({ s: id[0], r: Number(id.slice(1)) });

// ------------------------------------------------------------------ состояние
function makePid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return 'p' + Math.random().toString(36).slice(2) + Date.now().toString(36);
}
const store = {
  get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* приватный режим */ } },
};
let pid = store.get('kurt.pid', null);
if (!pid) { pid = makePid(); store.set('kurt.pid', pid); }
let myName = store.get('kurt.name', '');

let st = null; // последнее состояние с сервера
let connected = false;
const ui = {
  selected: null,
  seatMenu: null,
  panel: null, // 'menu' | 'stake' | 'history' | 'rules'
  seenHand: new Set(),
  handGame: null,
  seenTrick: new Set(),
  kurtShown: null,
  donuzShown: null,
  flyKey: null,
  lastNotice: 0,
  resultCollapsed: false,
  resultGame: null,
  nameEdit: !myName, // имени ещё нет — поле сразу открыто с ✓
  emoOpen: false,
  turpShown: new Set(),
};

const urlRoom = new URLSearchParams(location.search).get('room') || '';

// ------------------------------------------------------------------ сеть
const socket = io({ transports: ['websocket', 'polling'] });
socket.on('connect', () => {
  connected = true;
  socket.emit('hello', { pid, name: myName }, (r) => {
    if (r && !r.code) { st = null; render(true); }
  });
  render(true);
});
socket.on('disconnect', () => { connected = false; render(true); });
socket.on('state', (s) => {
  st = s;
  if (st && st.notice && st.notice.id !== ui.lastNotice) {
    if (ui.lastNotice) toast(st.notice.text);
    ui.lastNotice = st.notice.id;
  }
  if (st && history.replaceState) {
    const u = new URL(location.href);
    u.searchParams.set('room', st.code);
    history.replaceState(null, '', u);
  }
  render(true);
});
socket.on('toast', (t) => toast(t));
socket.on('emote', ({ seat, e }) => showEmote(seat, e));

// ------------------------------------------------------------------ эффекты поверх игры (вне перерисовки)
const EMOTES = ['😂', '😍', '😡', '😭', '😎', '😱', '👏', '🥱'];
const EMOTE_FX = ['laugh', 'love', 'angry', 'cry', 'cool', 'shock', 'clap', 'wait'];
const EMOTE_PARTS = { love: '❤️', cry: '💧', angry: '💢', laugh: '✨', clap: '✨', shock: '❗', cool: '✨', wait: '💤' };

function fxLayer() {
  let l = $('#fx');
  if (!l) { l = document.createElement('div'); l.id = 'fx'; document.body.appendChild(l); }
  return l;
}

function showEmote(seat, e) {
  const name = EMOTE_FX[e];
  if (!name) return;
  const av = document.querySelector(`.seat[data-seat="${seat}"] .avatar`);
  const r = av ? av.getBoundingClientRect() : { left: innerWidth / 2 - 23, top: innerHeight / 2, width: 46, height: 46 };
  // новая эмоция заменяет предыдущую этого игрока — поверх друг друга не показываем
  document.querySelectorAll(`.emote[data-seat="${seat}"]`).forEach((x) => x.remove());
  const el = document.createElement('div');
  el.className = `emote fx-${name}`;
  el.dataset.seat = seat;
  el.style.left = `${r.left + r.width / 2}px`;
  el.style.top = `${r.top + r.height / 2}px`;
  let parts = '';
  for (let i = 0; i < 5; i++) parts += `<i style="--i:${i}">${EMOTE_PARTS[name]}</i>`;
  // хлопки — две ладони, которые сходятся и расходятся, как в жизни
  const face = EMOTES[e];
  el.innerHTML = `<div class="emo">${face}</div><div class="parts">${parts}</div>`;
  fxLayer().appendChild(el);
  setTimeout(() => el.classList.add('out'), 3000);
  setTimeout(() => el.remove(), 3400);
}

/** Окно эмоций закрывается само через 5 с, если ничего не выбрали. */
let emoCloseTimer = null;
function armEmoClose() {
  clearTimeout(emoCloseTimer);
  if (!ui.emoOpen) return;
  emoCloseTimer = setTimeout(() => { if (ui.emoOpen) { ui.emoOpen = false; render(); } }, 5000);
}

let audio = null;
const unlockAudio = () => {
  try {
    if (!audio) audio = new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume();
  } catch { /* без звука */ }
};
document.addEventListener('pointerdown', unlockAudio, { capture: true });

// ---------- звуки (синтез WebAudio, без файлов)
let noiseBuf = null;
function getNoise() {
  if (!noiseBuf) {
    noiseBuf = audio.createBuffer(1, audio.sampleRate, audio.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  return noiseBuf;
}
/** Отфильтрованный шум: шорох, шлепок, взмах. */
function noise(t, dur, { type = 'bandpass', f0 = 1500, f1 = f0, q = 1, gain = 0.3, attack = 0.004 } = {}) {
  const src = audio.createBufferSource();
  src.buffer = getNoise();
  const f = audio.createBiquadFilter();
  f.type = type; f.Q.value = q;
  f.frequency.setValueAtTime(f0, t);
  f.frequency.exponentialRampToValueAtTime(f1, t + dur);
  const g = audio.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(f).connect(g).connect(audio.destination);
  src.start(t, Math.random() * 0.5); src.stop(t + dur + 0.05);
}
/** Тон с мягкой атакой и затуханием (колокольчик). */
function tone(t, freq, dur, { type = 'sine', gain = 0.15, attack = 0.01, to = null } = {}) {
  const o = audio.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (to) o.frequency.exponentialRampToValueAtTime(to, t + dur);
  const g = audio.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(audio.destination);
  o.start(t); o.stop(t + dur + 0.05);
}
function sfx(fn) {
  if (!audio || audio.state !== 'running') return;
  try { fn(audio.currentTime + 0.01); } catch { /* без звука */ }
}
/** Карта легла на стол: тихий мягкий свайп. */
const cardSound = () => sfx((t) => {
  noise(t, 0.16, { type: 'lowpass', f0: 700, f1: 1600, q: 0.5, gain: 0.07, attack: 0.06 });
});
/** Раунд собирают: мягкий взмах и шорох складываемых карт. */
const collectSound = () => sfx((t) => {
  noise(t, 0.32, { f0: 500, f1: 2600, q: 0.7, gain: 0.22, attack: 0.12 });
  noise(t + 0.28, 0.08, { type: 'lowpass', f0: 1400, f1: 500, gain: 0.3, attack: 0.003 });
  noise(t + 0.33, 0.06, { type: 'lowpass', f0: 1200, f1: 400, gain: 0.2, attack: 0.003 });
});
/** ТҮРП: тихий треск — серия коротких сухих щелчков, затихающих к концу. */
const turpSound = () => sfx((t) => {
  let dt = 0;
  for (let i = 0; i < 9; i++) {
    const fade = 1 - i / 10;
    noise(t + dt, 0.025, { type: 'highpass', f0: 1800 + Math.random() * 1500, q: 0.7, gain: 0.09 * fade, attack: 0.001 });
    dt += 0.025 + Math.random() * 0.045;
  }
});
/** Победа: крупная надпись в центре на 3 секунды, под ней — имена победителей. */
function showWin(team, names) {
  document.querySelectorAll('.win-banner').forEach((x) => x.remove());
  const el = document.createElement('div');
  el.className = `win-banner t${team}`;
  el.innerHTML = `<div class="win-box"><div class="win-title">ПОБЕДИЛИ<br>${TEAM_UP[team]}</div><div class="win-names">${names.join(' · ')}</div></div>`;
  fxLayer().appendChild(el);
  setTimeout(() => el.classList.add('out'), 3000);
  setTimeout(() => el.remove(), 3500);
}

/** ТҮРП — первоходящий раунда зашёл козырем. */
function showTurp() {
  const el = document.createElement('div');
  el.className = 'turp';
  el.innerHTML = '<div class="turp-text">ТҮРП</div><div class="turp-crack"></div>';
  fxLayer().appendChild(el);
  turpSound();
  if (navigator.vibrate) navigator.vibrate([40, 30, 60]);
  setTimeout(() => el.classList.add('out'), 1300);
  setTimeout(() => el.remove(), 1700);
}

function send(ev, data = {}, cb) { socket.emit(ev, data, cb || (() => {})); }

function toast(text) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = text;
  $('#toasts').appendChild(el);
  setTimeout(() => el.classList.add('out'), 2600);
  setTimeout(() => el.remove(), 3100);
}

// ------------------------------------------------------------------ помощники
const mySeat = () => (st && st.me.seat >= 0 ? st.me.seat : 0);
const rel = (seat) => (seat - mySeat() + 4) % 4;
const seatName = (seat) => (st.seats[seat] && st.seats[seat].name) || 'Свободно';
const teamOf = (seat) => seat % 2;
/** Может ли место положить карту сейчас (заход — один игрок, потом все остальные в любом порядке). */
const canMove = (g, seat) => !!g && g.phase === 'play' && seat >= 0 && (g.waiting || []).includes(seat);
function notTurnMsg(g) {
  if (g.phase !== 'play') return 'Сейчас не ваш ход';
  if (g.trick.some((p) => p.seat === st.me.seat)) return 'Вы уже положили карту — ждём остальных';
  return g.trick.length ? `Сейчас ходит ${seatName(g.turn)}` : `Сейчас заходит ${seatName(g.turn)}`;
}
const waitText = (g) => {
  if (!g.trick.length) return `Заходит ${esc(seatName(g.turn))}`;
  if (!st.freeOrder) return `Ходит ${esc(seatName(g.turn))}`;
  return `Ждём: ${(g.waiting || []).map((s) => esc(seatName(s))).join(', ')}`;
};

function cardHTML(id, cls = '', attrs = '', withStar = false) {
  const c = parse(id);
  // козырь — маленькая звёздочка рядом с номиналом (только в своей руке; на столе — обычная карта)
  const star = withStar && st && st.game && st.game.trump === c.s ? '<i class="tstar">★</i>' : '';
  const rank = `<b>${rankStr(c.r)}${star}</b>`;
  return `<div class="card s-${c.s} ${star ? 'is-trump' : ''} ${cls}" ${attrs}><span class="corner">${rank}${suitIcon(c.s)}</span><span class="pip">${suitIcon(c.s)}</span><span class="corner br">${rank}${suitIcon(c.s)}</span></div>`;
}
/** Значок масти (SVG-силуэт), цвет — от родителя. */
function suitIcon(s, cls = '') {
  return `<svg class="suit ${cls}" viewBox="0 0 100 100" aria-label="${SUIT_NAME[s]}"><use href="#suit-${s}"/></svg>`;
}
const suitInline = (s) => `<span class="s-${s} suit-inline">${suitIcon(s)}</span>`;
const miniCard = (id, cls = '') => {
  const c = parse(id);
  return `<span class="mini s-${c.s} ${cls}">${rankStr(c.r)}${suitIcon(c.s)}</span>`;
};
const cardText = (id) => { const c = parse(id); return `${rankStr(c.r)}${SUIT[c.s]}`; };

function moneyHTML(v, S) {
  if (!S) return '<span class="stake-zero">Ставка 0</span>';
  const segs = 4; // 2×S, по половинке
  const filled = Math.min(segs, Math.round(v.amount / (S / 2)));
  const lockedSegs = Math.min(segs, v.full * 2);
  let bar = '';
  for (let i = 0; i < segs; i++) {
    const cls = i < lockedSegs ? 'full' : i < filled ? 'half' : '';
    bar += `<i class="${cls}"></i>`;
  }
  const team = v.team === null ? '' : `t${v.team}`;
  return `<span class="meter ${team}">${bar}</span><span class="amount ${team}">${v.amount}</span>`;
}

function valueText(v) {
  if (!v || v.team === null) return '0';
  return `${v.amount} сом у ${v.team === 0 ? 'Красных' : 'Чёрных'}`;
}

// ------------------------------------------------------------------ рендер
function render(passive = false) {
  const root = $('#root');
  // Поле ввода с фокусом (имя, ставка) переживает перерисовку: иначе на телефоне пропадает клавиатура
  if (passive && (typing() || scrub.active)) { ui.pendingRender = true; return; }
  ui.pendingRender = false;
  const a = document.activeElement;
  const focus = a && a.id && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA')
    ? { id: a.id, value: a.value, s: a.selectionStart, e: a.selectionEnd } : null;
  if (!st) {
    root.innerHTML = homeHTML(); bindHome();
  } else {
    root.innerHTML = roomHTML();
    syncAnimations(root);
    bindRoom();
  }
  if (focus) {
    const el = document.getElementById(focus.id);
    if (el && !el.readOnly && !el.disabled) {
      el.value = focus.value;
      el.focus({ preventScroll: true });
      try { el.setSelectionRange(focus.s, focus.e); } catch { /* number и т.п. */ }
    }
  }
  if (!st) return;
  afterRender();
}

/**
 * Перерисовка создаёт элементы заново, и CSS-анимации начались бы сначала (стопки «обновлялись»,
 * итоги моргали). Для элементов с data-once запоминаем момент появления и продолжаем
 * анимацию с того же места — для глаза элемент просто стоит дальше.
 */
const born = new Map();
function syncAnimations(root) {
  const now = performance.now();
  const seen = new Set();
  root.querySelectorAll('[data-once]').forEach((el) => {
    const key = el.dataset.once;
    seen.add(key);
    if (!born.has(key)) { born.set(key, now); return; }
    const t = now - born.get(key);
    if (!el.getAnimations) { el.classList.add('seen'); return; }
    for (const an of el.getAnimations({ subtree: true })) {
      try { an.currentTime = t; } catch { /* ignore */ }
    }
  });
  for (const k of born.keys()) if (!seen.has(k)) born.delete(k);
}

function homeHTML() {
  return `
  <div class="home">
    <div class="logo">КҮРТ</div>
    <div class="subtitle">командная карточная игра · 2 на 2</div>
    <div class="field"><span>Ваше имя</span>
      <div class="name-row ${ui.nameEdit ? 'edit' : 'locked'}">
        <input id="name" maxlength="16" placeholder="Имя" value="${esc(ui.nameEdit && ui.nameDraft != null ? ui.nameDraft : myName)}" autocomplete="nickname" ${ui.nameEdit ? '' : 'readonly'}>
        <button class="name-btn" id="nameBtn" aria-label="${ui.nameEdit ? 'Сохранить имя' : 'Изменить имя'}">${ui.nameEdit ? '✓' : '<span class="pencil">✎</span>'}</button>
      </div></div>
    <button class="btn primary big" id="create" ${connected ? '' : 'disabled'}>Создать комнату</button>
    <div class="or">или</div>
    <div class="join-row">
      <input id="code" inputmode="numeric" maxlength="4" placeholder="Код" value="${esc(urlRoom)}">
      <button class="btn big" id="join" ${connected ? '' : 'disabled'}>Войти</button>
    </div>
    ${connected ? '' : '<div class="conn">Подключение к серверу…</div>'}
    <button class="link" id="rules">Правила</button>
  </div>${ui.panel === 'rules' ? panelHTML() : ''}`;
}

function bindHome() {
  const nameEl = $('#name');
  const saveName = () => { myName = nameEl.value.trim().slice(0, 16); store.set('kurt.name', myName); ui.nameDraft = null; };
  const need = () => {
    saveName();
    if (!myName) { toast('Введите имя'); ui.nameEdit = true; render(); $('#name').focus(); return false; }
    ui.nameEdit = false;
    return true;
  };
  $('#nameBtn').onclick = () => {
    if (ui.nameEdit) {
      saveName();
      if (!myName) { toast('Введите имя'); nameEl.focus(); return; }
      ui.nameEdit = false;
      toast('Имя сохранено');
      render();
    } else {
      ui.nameEdit = true;
      render();
      const el = $('#name');
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }
  };
  nameEl.oninput = () => { ui.nameDraft = nameEl.value; };
  nameEl.onkeydown = (e) => { if (e.key === 'Enter' && ui.nameEdit) $('#nameBtn').click(); };
  if (!ui.nameEdit) nameEl.onclick = () => toast('Нажмите ✎, чтобы изменить имя');
  $('#create').onclick = () => need() && send('create', { name: myName });
  $('#join').onclick = () => {
    if (!need()) return;
    const code = $('#code').value.trim();
    if (!/^\d{4}$/.test(code)) return toast('Код — 4 цифры');
    send('join', { code, name: myName });
  };
  $('#code').onkeydown = (e) => { if (e.key === 'Enter') $('#join').click(); };
  $('#rules').onclick = () => { ui.panel = 'rules'; render(); };
  bindPanel();
}

function topbarHTML() {
  const g = st.game;
  const tricks = g ? g.tricks : [0, 0];
  const inPlay = g && ['play', 'trickEnd'].includes(g.phase) && st.me.seat >= 0;
  return `
  <header class="top">
    <button class="code-pill" id="share" title="Поделиться">#${st.code}</button>
    <div class="score" aria-label="Счёт: Красные ${tricks[0]}, Чёрные ${tricks[1]}">
      <span class="sq t0">${tricks[0]}</span><span class="sep">:</span><span class="sq t1">${tricks[1]}</span>
    </div>
    <button class="stake-pill" id="stakeBtn">${moneyHTML(st.stake.value, st.stake.S)}</button>
    <button class="icon-btn free ${st.freeOrder ? 'on' : ''}" id="freeBtn" title="Вне очереди: ${st.freeOrder ? 'включено' : 'выключено'}" aria-label="Вне очереди">🔀</button>
    <button class="icon-btn cheat ${inPlay ? '' : 'off'}" id="cheat" title="Жульничество" aria-label="Жульничество">🐷</button>
    <button class="menu-btn" id="menuBtn" aria-label="Меню">☰</button>
  </header>`;
}

function badgesHTML(seat) {
  const g = st.game;
  const out = [];
  const next = st.nextOrder;
  if (g) {
    if (g.dealer === seat) out.push('<span class="badge">Раздаёт</span>');
    if (g.caller === seat) out.push(`<span class="badge gold">${g.trump ? 'Козырь' : 'Называет'}</span>`);
  } else if (st.phase === 'lobby' && next) {
    if (next.dealer === seat) out.push('<span class="badge">Раздаёт</span>');
    if (next.caller === seat) out.push('<span class="badge gold">Называет</span>');
  }
  return out.join('');
}

/**
 * Взятые стопки — лесенкой рядом со своим полукругом (места указаны на эскизе):
 * у верхнего — справа вдоль дуги, у левого и правого — под полукругом, у меня — справа сверху.
 * start — точка первой стопки от центра полукруга, dir — куда растёт лесенка (в пикселях экрана).
 */
// Мои стопки и напарника начинаются на одной вертикали (справа от полукругов) и растут к полю;
// у соперников — на одной горизонтали (под полукругами) и растут к центру.
const PILE_LAYOUT = {
  top: { start: [104, 26], dir: [0, 1] },
  bottom: { start: [104, -26], dir: [0, -1] },
  left: { start: [26, 108], dir: [1, 0] },
  right: { start: [-26, 108], dir: [-1, 0] },
};
const PILE_STEP = 9;
function pilesHTML(seat, n) {
  const pos = POS[rel(seat)];
  const L = PILE_LAYOUT[pos];
  const [nx, ny] = [-L.dir[1], L.dir[0]]; // поперёк лесенки — лёгкий сдвиг «ступенек»
  let h = '';
  for (let i = 0; i <= n; i++) {
    const j = i % 2 ? 3 : -3;
    const x = L.start[0] + L.dir[0] * PILE_STEP * i + nx * j;
    const y = L.start[1] + L.dir[1] * PILE_STEP * i + ny * j;
    const rot = i % 2 ? 90 : 0; // стопки перпендикулярно друг другу
    if (i === n) { h += `<span class="pile-next" style="left:${x}px;top:${y}px"></span>`; break; }
    h += `<span class="pile" data-once="pile${seat}-${i}" style="left:${x - 7.5}px;top:${y - 10.5}px;transform:rotate(${rot}deg)"><i></i><i></i><i></i></span>`;
  }
  return `<div class="piles2 ppos-${pos}" data-piles="${seat}">${h}</div>`;
}

/**
 * Карты соперников рубашкой к нам — веером по дуге их полукруга со стороны стола.
 * Сколько рубашек, столько у игрока карт.
 */
const BACK_R = 80; // радиус дуги — внутри полукруга (r=94)
const BACK_BASE = { top: 0, left: -90, right: 90 };
function backsHTML(seat) {
  const g = st.game;
  const s = st.seats[seat];
  if (!g || !s || s.empty) return '';
  const n = g.handCounts[seat] || 0;
  const pos = POS[rel(seat)];
  const step = n > 9 ? 4.2 : 5.5;
  let h = '';
  for (let i = 0; i < n; i++) {
    const a = BACK_BASE[pos] + (i - (n - 1) / 2) * step;
    h += `<i style="transform:rotate(${a}deg) translateY(${BACK_R}px)"></i>`;
  }
  return `<div class="backs bpos-${pos}" data-backs="${seat}">${h}</div>`;
}
function seatHTML(seat) {
  const s = st.seats[seat];
  const r = rel(seat);
  const g = st.game;
  const team = teamOf(seat);
  if (!s || s.empty) {
    const clickable = st.canSeat ? 'clickable' : '';
    return `<div class="seat pos-${POS[r]} empty ${clickable}" data-seat="${seat}">
      <div class="who"><div class="avatar t${team}"><span>+</span></div>
      <div class="name">Место ${seat + 1}</div></div></div>`;
  }
  const turn = canMove(g, seat);
  const thinking = g && g.phase === 'trump' && g.caller === seat;
  const res = g && g.result;
  const cheater = res && res.cheaters.includes(seat);
  const ready = res && res.ready[seat];
  const initial = (s.name || '?').replace(/^Бот\s+/, '').slice(0, 1).toUpperCase();
  return `<div class="seat pos-${POS[r]} ${turn || thinking ? 'turn' : ''} ${st.canSeat && !s.me ? 'clickable' : ''}" data-seat="${seat}">
    ${cheater ? `<div class="donuz" data-once="donuz${seat}">ДОҢУЗ КҮРТ 🐷</div>` : ''}
    <div class="who">
      <div class="avatar t${team} ${s.online ? '' : 'offline'}"><span>${s.bot ? '🤖' : esc(initial)}</span>
        ${ready ? '<em class="ready">✓</em>' : ''}
      </div>
      <div class="name">${esc(s.name)}${s.me ? ' (вы)' : ''}</div>
      ${s.online ? '' : '<div class="offline-tag">нет связи</div>'}
      <div class="badges">${badgesHTML(seat)}</div>
    </div>
  </div>`;
}

function centerHTML() {
  const g = st.game;
  if (st.phase === 'lobby') {
    const full = st.seats.every((s) => !s.empty);
    const seated = st.me.seat >= 0;
    return `<div class="center-box lobby">
      <div class="room-title">Комната <b>${st.code}</b></div>
      <button class="btn small" id="share2">Поделиться ссылкой</button>
      <p class="hint">Нажмите на пустое место, чтобы сесть или добавить бота.</p>
      ${seated ? `<button class="btn primary big" id="start" ${full ? '' : 'disabled'}>${full ? 'Начать игру' : 'Нужно 4 игрока'}</button>` : '<p class="hint">Вы зритель — сядьте на свободное место.</p>'}
    </div>`;
  }
  if (st.phase === 'drawing' && st.draw) {
    const d = st.draw;
    return `<div class="center-box draw">
      <div class="draw-title">Кто называет козырь? Тянем карту</div>
      <div class="draw-row">
        ${d.seats.map((s, i) => {
          const mine = s === st.me.seat && !d.cards[i];
          const face = d.cards[i]
            ? `<div class="flip">${cardHTML(d.cards[i])}</div>`
            : `<div class="back-card ${mine ? 'pick' : 'waiting'}" ${mine ? 'id="drawBtn"' : ''}></div>`;
          return `<div class="draw-col t${teamOf(s)} ${d.winner === s ? 'win' : ''}">
            ${face}
            <div class="name">${esc(seatName(s))}</div>
            ${mine ? '<button class="btn primary small" id="drawBtn2">Тянуть карту</button>' : d.cards[i] ? '' : '<div class="hint">тянет…</div>'}
          </div>`;
        }).join('')}
      </div>
      <div class="draw-result">${d.tie ? 'Равные — тянут заново' : d.winner !== null ? `Козырь называет <b>${esc(seatName(d.winner))}</b>` : 'У кого карта старше — тот называет козырь'}</div>
    </div>`;
  }
  if (!g) return '';
  if (g.phase === 'trump') {
    if (g.caller === st.me.seat) return '';
    return `<div class="center-box wait"><div class="pulse">♠♥♣♦</div>Козырь выбирает <b>${esc(seatName(g.caller))}</b>…</div>`;
  }
  if (g.phase === 'reveal8' && g.eighth) {
    return `<div class="center-box eighth">
      <div class="eighth-title">8-я карта · ${esc(seatName(g.eighth.seat))}</div>
      <div class="flip big">${cardHTML(g.eighth.id)}</div>
      <div class="eighth-sub">Козырь — ${SUIT_NAME[g.trump]} ${suitInline(g.trump)}</div>
    </div>`;
  }
  // карты на столе
  const cards = g.trick.map((p) => {
    const r = rel(p.seat);
    const key = `${g.no}-${g.round}-${p.id}`;
    const isNew = !ui.seenTrick.has(key);
    ui.seenTrick.add(key);
    if (isNew) ui.cardSnd = true;
    const win = g.trickWinner === p.seat ? 'winner' : '';
    const lead = g.trick[0].seat === p.seat ? 'lead' : '';
    return `<div class="tslot from-${POS[r]} ${isNew ? 'enter' : ''} ${win} ${lead}" data-tseat="${p.seat}">${lead ? '<span class="lead-tag">заход</span>' : ''}${cardHTML(p.id)}</div>`;
  }).join('');
  // После большого показа КҮРТ / ДОҢУЗ КҮРТ надпись остаётся в центре до новой игры
  let verdict = '';
  const r = g.phase === 'over' && g.result;
  if (r && (r.kurtTeam !== null || r.cheaters.length)) {
    verdict = `<div class="verdict" data-once="verdict${g.no}">
      ${r.kurtTeam !== null ? `<div class="v-kurt t${r.kurtTeam}">${TEAM_UP[r.kurtTeam]} КҮРТ 🤡</div>` : ''}
      ${r.cheaters.length ? `<div class="v-donuz">ДОҢУЗ КҮРТ 🐷<small>${r.cheaters.map((s) => esc(seatName(s))).join(', ')}</small></div>` : ''}
    </div>`;
  }
  return `<div class="trick">${cards}</div>${verdict}`;
}

function handHTML() {
  const g = st.game;
  if (!g || st.me.seat < 0) return '<div class="hand empty"></div>';
  const hand = g.myHand;
  if (ui.handGame !== g.no) { ui.handGame = g.no; ui.seenHand = new Set(); ui.selected = null; }
  const myTurn = canMove(g, st.me.seat);
  const allowed = new Set(g.allowed);
  // Раскладка руки «замораживается» на время раунда: сыгранная карта оставляет пустое место,
  // остальные не сдвигаются. Сжимаем только когда раунд собран или пришли новые карты / пересортировка.
  const L = ui.layout;
  const kept = L && L.game === g.no ? L.ids.filter((id) => id && hand.includes(id)) : null;
  const stable = kept && L.round === g.round && kept.length === hand.length && kept.join() === hand.join();
  if (stable) L.ids = L.ids.map((id) => (id && hand.includes(id) ? id : null));
  else ui.layout = { game: g.no, round: g.round, ids: [...hand] };
  const slots = ui.layout.ids;
  const n = slots.length;
  // Ширина контейнера руки = ширина приложения (макс. 560px)
  const handEl = document.querySelector('.app');
  const full = Math.min(handEl ? handEl.clientWidth : window.innerWidth, window.innerWidth, 560);
  // Больше 7 карт — два ряда: верхний ряд виден своей верхней половиной (достоинство и масть)
  const rows = n > 7 ? 2 : 1;
  const perRow = Math.ceil(n / rows);
  const cw = Math.min(88, Math.max(56, full / 4.9));
  const ch = cw * 1.42;
  // Каждый ряд — дугой (веером). Крайние карты поворачиваются вокруг точки ниже карты — оставляем запас по краям
  const angStep = 3.2;
  const maxAng = (((perRow - 1) / 2) * angStep * Math.PI) / 180;
  const pad = 6 + Math.ceil(Math.sin(maxAng) * ch * 1.2);
  const W = full - pad * 2;
  const rowGap = Math.round(ch * 0.5);
  const top0 = 22;
  if (ui.selected && !hand.includes(ui.selected)) ui.selected = null;
  let newIdx = 0;
  const cards = slots.map((id, i) => {
    if (!id) return '';
    const row = rows === 2 && i >= perRow ? 1 : 0;
    const inRow = row ? n - perRow : perRow;
    const k = row ? i - perRow : i;
    const step = inRow > 1 ? Math.min(cw + 4, (W - cw) / (inRow - 1)) : 0;
    const total = cw + step * (inRow - 1);
    const x = pad + (W - total) / 2 + k * step;
    const y = top0 + row * rowGap;
    const mid = (inRow - 1) / 2;
    const ang = (k - mid) * angStep;
    const dy = (k - mid) ** 2 * 1.1;
    const dim = myTurn && !allowed.has(id);
    const sel = ui.selected === id;
    const isNew = !ui.seenHand.has(id);
    const delay = isNew ? newIdx++ * 0.06 : 0;
    ui.seenHand.add(id);
    const isTrump = g.trump && id[0] === g.trump;
    return `<div class="hcard ${dim ? 'dim' : ''} ${sel ? 'sel' : ''} ${isNew ? 'deal' : ''} ${isTrump ? 'trump' : ''}" data-id="${id}"
      style="left:${x}px;top:${y}px;width:${cw}px;height:${ch}px;--ang:${ang}deg;--dy:${dy}px;animation-delay:${delay}s;z-index:${i + 1}">
      ${cardHTML(id, '', '', true)}</div>`;
  }).join('');
  let tip = '';
  if (myTurn && ui.selected) tip = '<div class="hand-tip">Нажмите ещё раз или смахните вверх, чтобы походить</div>';
  else if (myTurn) tip = `<div class="hand-tip on">${g.trick.length ? (st.freeOrder ? 'Кладите карту' : 'Ваш ход') : g.mustLeadTrump ? 'Ваш заход — козырем!' : 'Ваш заход'}</div>`;
  else if (g.phase === 'play') tip = `<div class="hand-tip wait">${waitText(g)}</div>`;
  return `<div class="hand ${myTurn ? 'my-turn' : g.phase === 'play' || g.phase === 'trickEnd' ? 'not-turn' : ''}" style="height:${top0 + (rows - 1) * rowGap + ch + 14}px">${tip}${cards}</div>`;
}

function trumpChooserHTML() {
  const g = st.game;
  if (!g || g.phase !== 'trump' || g.caller !== st.me.seat) return '';
  return `<div class="sheet trump-sheet">
    <div class="sheet-title">Назовите козырь</div>
    <div class="suit-row">
      ${['S', 'H', 'C', 'D'].map((s) => `<button class="suit-btn s-${s}" data-suit="${s}">${suitIcon(s)}<small>${SUIT_NAME[s]}</small></button>`).join('')}
    </div>
    <button class="btn wide" data-suit="eighth">8-я карта</button>
    <div class="hint">Видны только ваши первые 5 карт. «8-я карта» — козырем станет масть вашей 8-й карты.</div>
  </div>`;
}

function proofHTML(p) {
  const plays = p.plays.map((x) => {
    const cls = x.id === p.card ? 'bad' : '';
    return `${miniCard(x.id, cls)}`;
  }).join(' ');
  return `<div class="proof">
    <div><b>${esc(p.name)}</b> — раунд ${p.round}: заход ${suitInline(p.leadSuit)}, положил ${miniCard(p.card, 'bad')}, имея ${p.held.map((h) => miniCard(h, 'hl')).join(' ')}</div>
    <div class="proof-trick">Раунд ${p.round}: ${plays}</div>
    ${p.proofCard ? `<div>Позже (раунд ${p.proofRound}) сам походил ${miniCard(p.proofCard, 'hl')}</div>` : ''}
  </div>`;
}

/** Открытые карты игрока после игры. Вердикта нет, пока соперник не нажмёт спрятанную карту. */
function revealedHandHTML(s, hand, proofIds) {
  const r = st.game.result;
  const me = st.me.seat;
  const acc = r.accused ? r.accused[s] : null;
  const canTap = me >= 0 && teamOf(me) !== teamOf(s) && !acc && hand.length;
  const cards = hand.length
    ? hand.map((id) => {
      const cls = acc && acc.caught && acc.id === id ? 'bad' : proofIds.has(id) ? 'hl' : '';
      return canTap ? `<button class="acc-card" data-acc="${s}" data-id="${id}">${miniCard(id, cls)}</button>` : miniCard(id, cls);
    }).join(' ')
    : '<i>карт нет</i>';
  let tail = '';
  if (r.cheaters.includes(s)) tail = ' <b class="bad-t">ДОҢУЗ КҮРТ</b>';
  return `<div class="pl-hand">${cards}${tail}</div>`;
}

function resultHTML() {
  const g = st.game;
  if (!g || !g.result) return '';
  const r = g.result;
  if (r.mustReveal) {
    const by = r.revealRequests[st.me.seat];
    return `<div class="modal-back" data-once="reveal"><div class="modal" data-once="reveal-m">
      <div class="modal-title">${esc(seatName(by))} просит открыть ваши карты</div>
      <button class="btn primary big" id="doReveal">Открыть карты</button></div></div>`;
  }
  if (ui.resultGame !== g.no) { ui.resultGame = g.no; ui.resultCollapsed = true; } // по умолчанию свёрнуто
  const w = r.winner;
  let kind = `Счёт ${r.tricks[0]}:${r.tricks[1]}`;
  if (r.kind === 'shutout') kind = `Всухую ${Math.max(...r.tricks)}:0 — ${TEAM_UP[1 - w]} КҮРТ 🤡`;
  if (r.kind === 'caught') kind = r.flipped ? 'Победа перешла: жульничество найдено при вскрытии карт' : 'Поймали на жульничестве — ДОҢУЗ КҮРТ';
  const me = st.me.seat;
  const iReady = me >= 0 && r.ready[me];
  const players = [0, 1, 2, 3].map((s) => {
    const seat = st.seats[s];
    if (!seat || seat.empty) return `<div class="pl"><span class="dot t${teamOf(s)}"></span><span class="pl-name">Свободно</span><span class="pl-st">ждём игрока</span></div>`;
    const revealed = r.revealed[s];
    const requested = r.revealRequests[s] !== null;
    const canAsk = me >= 0 && s !== me && !revealed && !requested;
    const proofIds = new Set(r.proofs.filter((p) => p.seat === s).flatMap((p) => p.held));
    const hand = r.revealedHands[s];
    return `<div class="pl">
      <span class="dot t${teamOf(s)}"></span><span class="pl-name">${esc(seat.name)}${s === me ? ' (вы)' : ''}</span>
      <span class="pl-st">${r.ready[s] ? '✓ готов' : requested ? 'открывает…' : '…'}</span>
      ${canAsk ? `<button class="btn tiny" data-ask="${s}">Попросить открыть карты</button>` : ''}
      ${hand ? revealedHandHTML(s, hand, proofIds) : ''}
    </div>`;
  }).join('');
  const prev = r.preview ? `<div class="res-line">Ставка: ${valueText(r.preview.before)} → <b>${valueText(r.preview.after)}</b></div>` : '';
  const next = r.next ? `<div class="res-line small">Дальше раздаёт ${esc(seatName(r.next.dealer))}, козырь называет ${esc(seatName(r.next.caller))}</div>` : '';
  return `<div data-once="result" class="sheet result ${ui.resultCollapsed ? 'collapsed' : ''}">
    <div class="res-body">
      <div class="res-title t${w}">Победили ${TEAM[w]}</div>
      <div class="res-kind">${kind}</div>
      ${prev}${next}
      ${r.proofs.length ? `<div class="proofs">${r.proofs.map(proofHTML).join('')}</div>` : ''}
      <div class="players">${players}</div>
    </div>
    <div class="res-foot">
      ${me >= 0 ? `<button class="btn primary big" id="ready" ${iReady ? 'disabled' : ''}>${iReady ? 'Ждём остальных…' : 'Готов'}</button>` : '<span></span>'}
      <button class="res-more ${ui.resultCollapsed ? '' : 'open'}" id="collapse" aria-label="${ui.resultCollapsed ? 'Подробнее' : 'Свернуть'}" title="${ui.resultCollapsed ? 'Подробнее' : 'Свернуть'}">${ui.resultCollapsed ? '📋' : '✕'}</button>
    </div>
  </div>`;
}

function overlaysHTML() {
  let h = '';
  const g = st.game;
  // КҮРТ — сухая победа
  if (g && g.result && g.result.kurtTeam !== null && ui.kurtShown !== g.no) {
    h += `<div class="kurt-overlay" id="kurt" data-once="kurt"><div class="kurt-text">${TEAM_UP[g.result.kurtTeam]}<br>КҮРТ</div><div class="clown">🤡</div></div>`;
  }
  // ДОҢУЗ КҮРТ — большой показ один раз
  if (g && g.result && g.result.cheaters.length) {
    const key = `${g.no}:${g.result.cheaters.join(',')}`;
    if (ui.donuzShown !== key) {
      h += `<div class="donuz-overlay" id="donuzOv" data-once="donuzOv"><div class="donuz-big">ДОҢУЗ КҮРТ</div><div class="donuz-who">${g.result.cheaters.map((s) => esc(seatName(s))).join(', ')}</div><div class="pig">🐷</div></div>`;
    }
  }
  // Выплата
  if (st.phase === 'payout' && st.payout) {
    const p = st.payout;
    const me = st.me.seat;
    const done = me >= 0 && p.confirmed[me];
    const btn = me < 0 ? '' : `<button class="btn primary big" id="payBtn" ${done ? 'disabled' : ''}>${done ? 'Ждём остальных…' : p.myRole === 'pay' ? 'Оплатили' : 'Получили'}</button>`;
    h += `<div class="modal-back" data-once="pay"><div class="modal payout" data-once="pay-m">
      <div class="money">💸</div>
      <div class="payout-text">${esc(p.text)}</div>
      <div class="pay-status">${[0, 1, 2, 3].map((s) => `<span class="${p.confirmed[s] ? 'ok' : ''}">${esc(seatName(s))} ${p.confirmed[s] ? '✓' : '…'}</span>`).join('')}</div>
      ${btn}</div></div>`;
  }
  // Голосование за ставку
  const pr = st.stake.proposal;
  if (pr && st.me.seat >= 0 && pr.myVote === undefined) {
    h += `<div class="vote-bar" data-once="vote"><div>${esc(pr.byName)} предлагает ставку <b>${pr.amount} сом</b></div>
      <div><button class="btn small primary" data-vote="1">Согласен</button> <button class="btn small" data-vote="0">Нет</button></div></div>`;
  }
  // Голосование «вне очереди»
  const ov = st.orderVote;
  if (ov && st.me.seat >= 0 && ov.myVote === undefined) {
    h += `<div class="vote-bar" data-once="ovote"><div>${esc(ov.byName)} предлагает ${ov.want ? '<b>🔀 вне очереди</b>: после захода ходит кто угодно' : '<b>строго по очереди</b>'}</div>
      <div><button class="btn small primary" data-ovote="1">Согласен</button> <button class="btn small" data-ovote="0">Нет</button></div></div>`;
  }
  // Обмен местами
  if (st.swap && st.swap.incoming) {
    h += `<div class="vote-bar" data-once="swap"><div>${esc(st.swap.fromName)} предлагает поменяться местами</div>
      <div><button class="btn small primary" data-swap="1">Да</button> <button class="btn small" data-swap="0">Нет</button></div></div>`;
  }
  // Меню места
  if (ui.seatMenu !== null && st.canSeat) {
    const s = ui.seatMenu;
    const seat = st.seats[s];
    let items = '';
    if (seat.empty) {
      items += `<button class="btn wide" data-act="sit">Сесть сюда</button>`;
      items += `<button class="btn wide" data-act="bot">Добавить бота</button>`;
    } else if (seat.bot) {
      items += `<button class="btn wide" data-act="unbot">Убрать бота</button>`;
    } else if (!seat.me && st.me.seat >= 0) {
      items += `<button class="btn wide" data-act="swap">Предложить обмен местами</button>`;
    }
    if (items) {
      h += `<div class="modal-back" data-close="1" data-once="seatmenu"><div class="modal" data-once="seatmenu-m">
        <div class="modal-title">Место ${s + 1} · ${TEAM[teamOf(s)]}</div>${items}
        <button class="btn wide ghost" data-close="1">Отмена</button></div></div>`;
    }
  }
  return h;
}

function panelHTML() {
  if (!ui.panel) return '';
  let body = '';
  if (ui.panel === 'menu') {
    body = `<div class="modal-title">Меню</div>
      <button class="btn wide" data-panel="stake">Ставка</button>
      <button class="btn wide" data-panel="history">Общий счёт / История</button>
      <button class="btn wide" data-panel="rules">Правила</button>
      <button class="btn wide" id="rename">Сменить имя</button>
      <button class="btn wide danger" id="leave">Выйти из комнаты</button>`;
  } else if (ui.panel === 'stake') {
    const sk = st.stake;
    const pr = sk.proposal;
    body = `<div class="modal-title">Ставка</div>
      <div class="stake-now">Ставка: <b>${sk.S} сом</b></div>
      <div class="stake-now">Счётчик: <b>${valueText(sk.value)}</b> ${sk.S ? moneyHTML(sk.value, sk.S) : ''}</div>
      <p class="hint">Половина — временно (S/2), полная — закреплено. При ${sk.S ? 2 * sk.S : '2×S'} сом у одной команды — выплата. Приложение только считает, платежей не проводит.</p>
      ${pr ? `<div class="votes">Голосование за <b>${pr.amount} сом</b>: ${pr.votes.map((v) => `${esc(v.name)} ${v.vote === true ? '✓' : v.vote === false ? '✗' : '…'}`).join(', ')}</div>` : ''}
      ${!pr && st.me.seat >= 0 ? `<div class="join-row"><input id="stakeIn" inputmode="numeric" placeholder="сом" value="${sk.S || ''}" ${sk.zero ? '' : 'disabled'}>
        <button class="btn" id="propose" ${sk.zero ? '' : 'disabled'}>Предложить</button></div>
        ${sk.zero ? '' : '<p class="hint warn">Менять ставку можно только когда счётчик на нуле.</p>'}` : ''}`;
  } else if (ui.panel === 'history') {
    const stats = st.stats.length ? st.stats.map((s) => `<div class="stat"><span>${esc(s.name)}</span><b class="${s.total > 0 ? 'pos' : s.total < 0 ? 'neg' : ''}">${s.total > 0 ? '+' : ''}${s.total} сом</b></div>`).join('') : '<p class="hint">Выплат ещё не было.</p>';
    const hist = st.history.length ? st.history.map((h) => `<div class="hist">
      <b>Игра ${h.no}</b>: победили <span class="t${h.winner}">${TEAM[h.winner]}</span> ${h.tricks[0]}:${h.tricks[1]}
      ${h.kind === 'shutout' ? ' · КҮРТ 🤡' : h.kind === 'caught' ? ' · жульничество' : ''} · козырь ${suitInline(h.trump)}
      ${h.cheaters.length ? `<br><small>ДОҢУЗ КҮРТ: ${h.cheaters.map(esc).join(', ')}</small>` : ''}
      ${h.S ? `<br><small>Счётчик: ${valueText(h.after)}</small>` : ''}</div>`).join('') : '<p class="hint">Игр ещё не было.</p>';
    body = `<div class="modal-title">Общий счёт</div>${stats}<div class="modal-title sm">История игр</div><div class="hist-list">${hist}</div>`;
  } else if (ui.panel === 'rules') {
    body = `<div class="modal-title">Правила КҮРТ</div><div class="rules">
      <p>Две команды по 2 игрока, напарник напротив. Игра идёт <b>против часовой стрелки</b>. Команда, первой взявшая <b>7 стопок</b>, побеждает.</p>
      <p><b>Козырь</b> называет игрок после раздающего, видя только первые 5 карт, — или выбирает «8-я карта»: козырем станет масть его 8-й карты.</p>
      <p><b>Раунд</b> берёт старший козырь, а без козырей — старшая карта масти захода. Первым заходит назвавший козырь, дальше — взявший раунд. Ходят строго по очереди против часовой стрелки. Кнопка 🔀 «вне очереди» (по умолчанию выключена): если все согласны, после захода остальные кладут по одной карте в любом порядке. Предлагать её можно раз в 4 игры.</p>
      <p>Ходить в масть обязательно. На козырный заход нужно класть козырь. Кто зашёл козырем и взял раунд — снова заходит козырем, пока они есть.</p>
      <p><b>ДОҢУЗ КҮРТ</b>: не пошёл в масть, имея её, а потом сам походил этой мастью — соперники могут нажать 🐷 «Жульничество», и его команда проигрывает. После игры можно попросить игрока открыть карты.</p>
      <p><b>КҮРТ</b> — победа всухую 7:0 🤡.</p>
      <p><b>Ставка S</b>: победа с названным козырем — половина (S/2), вторая подряд — закрепляется S. Сухая победа или поимка — сразу полный уровень. На 2×S — выплата.</p>
      <p>Тап по карте — выбрать, второй тап или свайп вверх — походить.</p></div>`;
  }
  return `<div class="modal-back" data-panel-close="1" data-once="panel"><div class="modal panel" data-once="panel-m">${body}
    <button class="btn wide ghost" data-panel-close="1">Закрыть</button></div></div>`;
}

function roomHTML() {
  const g = st.game;
  const trumpMark = g && g.trump ? `<div class="trump-center s-${g.trump}">${suitIcon(g.trump)}</div>` : '';
  const order = [2, 3, 1, 0].map((r) => (mySeat() + r) % 4);
  return `<div class="app ${connected ? '' : 'disconnected'}">
    ${topbarHTML()}
    <main class="table" id="table">
      ${order.map((s) => `<div class="zone zpos-${POS[rel(s)]} t${teamOf(s)} ${canMove(g, s) ? 'turn' : ''}"></div>`).join('')}
      ${trumpMark}
      ${g ? order.filter((s) => POS[rel(s)] !== 'bottom').map(backsHTML).join('') : ''}
      ${g ? order.filter((s) => st.seats[s] && !st.seats[s].empty).map((s) => pilesHTML(s, g.piles[s])).join('') : ''}
      ${order.map(seatHTML).join('')}
      <div class="center">${centerHTML()}</div>
      ${g && g.lastTrick && g.phase === 'play' ? '<button class="last-btn" id="lastBtn">⟲</button>' : ''}
      ${st.me.seat >= 0 ? `<button class="emo-btn ${ui.emoOpen ? 'open' : ''}" id="emoBtn" aria-label="Эмоции">😊</button>` : ''}
      ${st.me.seat >= 0 && ui.emoOpen ? `<div class="emo-pick" data-once="emopick">${EMOTES.map((e, i) => `<button data-emo="${i}">${e}</button>`).join('')}</div>` : ''}
      ${ui.showLast && g && g.lastTrick ? `<div class="last-trick">Прошлый раунд: ${g.lastTrick.plays.map((p) => miniCard(p.id, p.seat === g.lastTrick.winner ? 'hl' : '')).join(' ')}</div>` : ''}
    </main>
    ${handHTML()}
    ${trumpChooserHTML()}
    ${resultHTML()}
    ${overlaysHTML()}
    ${panelHTML()}
    ${connected ? '' : '<div class="reconnect">Переподключение…</div>'}
  </div>`;
}

// ------------------------------------------------------------------ события
function share() {
  const url = `${location.origin}${location.pathname}?room=${st.code}`;
  const text = `Играем в КҮРТ! Комната ${st.code}`;
  if (navigator.share) navigator.share({ title: 'КҮРТ', text, url }).catch(() => {});
  else if (navigator.clipboard) navigator.clipboard.writeText(url).then(() => toast('Ссылка скопирована'), () => toast(url));
  else toast(url);
}

function playCard(id) {
  ui.selected = null;
  send('play', { id }, (r) => { if (!r.ok) render(); });
}

function bindRoom() {
  const on = (sel, fn) => { const el = $(sel); if (el) el.onclick = fn; };
  on('#share', share);
  on('#share2', share);
  on('#start', () => send('start'));
  on('#drawBtn', () => send('drawCard'));
  on('#drawBtn2', () => send('drawCard'));
  on('#cheat', () => {
    const b = $('#cheat');
    b.classList.remove('tap'); void b.offsetWidth; b.classList.add('tap');
    send('cheat'); // если ловить нечего — ничего не происходит
  });
  on('#menuBtn', () => { ui.panel = 'menu'; render(); });
  on('#stakeBtn', () => { ui.panel = 'stake'; render(); });
  on('#ready', () => send('ready'));
  on('#doReveal', () => send('reveal'));
  on('#payBtn', () => send('payoutConfirm'));
  on('#collapse', () => { ui.resultCollapsed = !ui.resultCollapsed; render(); });
  on('#lastBtn', () => { ui.showLast = !ui.showLast; render(); if (ui.showLast) setTimeout(() => { ui.showLast = false; render(); }, 2500); });

  on('#freeBtn', () => {
    if (st.me.seat < 0) return;
    if (st.orderVote) { toast('Уже идёт голосование'); return; }
    if (st.orderCooldown > 0) { toast(`Предлагать можно раз в 4 игры — ещё ${st.orderCooldown}`); return; }
    const want = !st.freeOrder;
    if (!confirm(want ? 'Предложить «вне очереди»: после захода ходит кто угодно? Нужно согласие всех. Предлагать можно раз в 4 игры.' : 'Предложить снова ходить строго по очереди? Нужно согласие всех.')) return;
    send('orderPropose');
  });
  document.querySelectorAll('[data-ovote]').forEach((el) => { el.onclick = () => send('orderVote', { yes: el.dataset.ovote === '1' }); });
  on('#emoBtn', () => { ui.emoOpen = !ui.emoOpen; armEmoClose(); render(); });
  document.querySelectorAll('[data-emo]').forEach((el) => {
    el.onclick = () => { ui.emoOpen = false; send('emote', { e: Number(el.dataset.emo) }); render(); };
  });
  document.querySelectorAll('.seat.clickable').forEach((el) => {
    el.onclick = () => { ui.seatMenu = Number(el.dataset.seat); render(); };
  });
  document.querySelectorAll('[data-act]').forEach((el) => {
    el.onclick = (e) => {
      e.stopPropagation();
      const seat = ui.seatMenu;
      ui.seatMenu = null;
      const a = el.dataset.act;
      if (a === 'sit') send('sit', { seat });
      if (a === 'bot') send('addBot', { seat });
      if (a === 'unbot') send('removeBot', { seat });
      if (a === 'swap') { send('swapRequest', { seat }); toast('Запрос отправлен'); }
      render();
    };
  });
  document.querySelectorAll('[data-close]').forEach((el) => {
    el.onclick = (e) => { if (e.target === el) { ui.seatMenu = null; render(); } };
  });
  document.querySelectorAll('[data-suit]').forEach((el) => { el.onclick = () => send('trump', { choice: el.dataset.suit }); });
  document.querySelectorAll('[data-acc]').forEach((el) => {
    el.onclick = () => {
      const s = Number(el.dataset.acc);
      if (!confirm(`Проверить карту ${cardText(el.dataset.id)} у ${seatName(s)}? Попытка одна.`)) return;
      send('accuse', { seat: s, id: el.dataset.id });
    };
  });
  document.querySelectorAll('[data-ask]').forEach((el) => { el.onclick = () => send('requestReveal', { seat: Number(el.dataset.ask) }); });
  document.querySelectorAll('[data-vote]').forEach((el) => { el.onclick = () => send('voteStake', { yes: el.dataset.vote === '1' }); });
  document.querySelectorAll('[data-swap]').forEach((el) => { el.onclick = () => send('swapAnswer', { accept: el.dataset.swap === '1' }); });

  bindHand();
  bindPanel();
}

function bindPanel() {
  document.querySelectorAll('[data-panel]').forEach((el) => { el.onclick = () => { ui.panel = el.dataset.panel; render(); }; });
  document.querySelectorAll('[data-panel-close]').forEach((el) => {
    el.onclick = (e) => { if (e.target === el) { ui.panel = null; render(); } };
  });
  const p = $('#propose');
  if (p) p.onclick = () => {
    const v = Number($('#stakeIn').value);
    if (!Number.isFinite(v) || v < 0 || v % 2) return toast('Введите чётную сумму');
    send('proposeStake', { amount: v });
    ui.panel = null;
    render();
  };
  const lv = $('#leave');
  if (lv) lv.onclick = () => {
    if (!confirm('Выйти из комнаты? Если идёт игра, она прервётся.')) return;
    ui.panel = null;
    send('leave', {}, () => { st = null; history.replaceState(null, '', location.pathname); render(); });
  };
  const rn = $('#rename');
  if (rn) rn.onclick = () => {
    const n = prompt('Ваше имя', myName);
    if (n && n.trim()) { myName = n.trim().slice(0, 16); store.set('kurt.name', myName); send('rename', { name: myName }); }
    ui.panel = null;
    render();
  };
}

function bindHand() {
  const g = st.game;
  document.querySelectorAll('.hcard').forEach((el) => {
    const id = el.dataset.id;
    el.addEventListener('click', () => {
      if (Date.now() - scrub.endedAt < 400 && scrub.moved) return; // это был просмотр/свайп, а не нажатие
      const myTurn = canMove(g, st.me.seat);
      if (!myTurn && ['play', 'trickEnd'].includes(g.phase)) {
        ui.selected = null;
        if (g.phase === 'play') toast(notTurnMsg(g));
        return;
      }
      if (myTurn && !g.allowed.includes(id)) { toast('Нужно ходить козырем'); return; }
      if (ui.selected === id && myTurn) { playCard(id); return; }
      ui.selected = ui.selected === id ? null : id;
      render();
    });
  });
}

// ------------------------------------------------------------------ анимации после рендера
function afterRender() {
  const g = st.game;
  // Карты раунда улетают к напарнику победителя
  if (g && g.phase === 'trickEnd' && g.trickWinner !== null) {
    const key = `${g.no}-${g.round}`;
    const run = () => {
      const target = document.querySelector(`[data-piles="${(g.trickWinner + 2) % 4}"] .pile-next`);
      if (!target) return;
      const tr = target.getBoundingClientRect();
      if (ui.collectKey !== key) { ui.collectKey = key; collectSound(); }
      document.querySelectorAll('.tslot').forEach((el) => {
        const r = el.getBoundingClientRect();
        const dx = tr.left + tr.width / 2 - (r.left + r.width / 2);
        const dy = tr.top + tr.height / 2 - (r.top + r.height / 2);
        el.style.transition = 'none';
        el.classList.add('flying');
        el.style.setProperty('--fx', `${dx}px`);
        el.style.setProperty('--fy', `${dy}px`);
      });
    };
    if (ui.flyKey !== key) {
      ui.flyKey = key;
      ui.flyAt = Date.now() + 750;
    }
    const wait = ui.flyAt - Date.now();
    if (wait > 0) setTimeout(() => { if (st.game && st.game.phase === 'trickEnd') run(); }, wait);
    else run();
  }
  // Карта соперника вылетает из его веера рубашек (с середины дуги)
  document.querySelectorAll('.tslot.enter').forEach((el) => {
    const seat = Number(el.dataset.tseat);
    if (seat === st.me.seat) return;
    const fan = document.querySelector(`[data-backs="${seat}"]`);
    if (!fan) return;
    const pos = POS[rel(seat)];
    const f = fan.getBoundingClientRect();
    const rad = (BACK_BASE[pos] * Math.PI) / 180;
    const sx0 = f.left + -Math.sin(rad) * BACK_R;
    const sy0 = f.top + Math.cos(rad) * BACK_R;
    // центр слота без его трансформаций (ключевой кадр заменяет transform целиком)
    const par = el.offsetParent ? el.offsetParent.getBoundingClientRect() : { left: 0, top: 0 };
    const cx = par.left + el.offsetLeft + el.offsetWidth / 2;
    const cy = par.top + el.offsetTop + el.offsetHeight / 2;
    el.classList.remove('enter');
    el.style.setProperty('--sx', `${sx0 - cx}px`);
    el.style.setProperty('--sy', `${sy0 - cy}px`);
    el.style.setProperty('--sr', `${BACK_BASE[pos]}deg`);
    el.classList.add('from-back');
  });
  // Победа: на 3 секунды в центре «ПОБЕДИЛИ …» и имена двоих (после КҮРТ / ДОҢУЗ КҮРТ, если они есть)
  if (g && g.phase !== 'over') ui.liveGame = g.no;
  if (g && g.phase === 'over' && g.result && ui.liveGame === g.no && ui.winShown !== g.no) {
    ui.winShown = g.no;
    const r = g.result;
    const delay = r.kurtTeam !== null ? 4800 : r.cheaters.length ? 4200 : 300;
    const w = r.winner;
    const names = [w, w + 2].map((s) => esc(seatName(s)));
    setTimeout(() => showWin(w, names), delay);
  }
  if (ui.cardSnd) { ui.cardSnd = false; cardSound(); }
  // ТҮРП: первая карта раунда — козырь (показываем один раз на раунд и только «вживую»)
  if (g && g.trump && g.trick.length && ['play', 'trickEnd'].includes(g.phase)) {
    const lead = g.trick[0];
    const key = `${g.no}-${g.round}`;
    if (lead.id[0] === g.trump && !ui.turpShown.has(key)) {
      ui.turpShown.add(key);
      if (ui.turpLive) showTurp();
    }
  }
  if (g) ui.turpLive = true; // после первой отрисовки игры (при переподключении старое не показываем)
  // Когда рука сжимается (после раунда), карты плавно переезжают, а не прыгают
  const prev = ui.handRects || {};
  ui.handRects = {};
  document.querySelectorAll('.hcard').forEach((el) => {
    const id = el.dataset.id;
    const r = { x: el.offsetLeft, y: el.offsetTop };
    ui.handRects[id] = r;
    const p = prev[id];
    if (!p || el.classList.contains('deal') || (p.x === r.x && p.y === r.y)) return;
    el.style.transition = 'none';
    el.style.translate = `${p.x - r.x}px ${p.y - r.y}px`;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      el.style.transition = '';
      el.style.translate = '0px 0px';
    }));
  });
  const k = $('#kurt');
  if (k && ui.kurtTimer !== g.no) {
    const no = g.no;
    ui.kurtTimer = no;
    setTimeout(() => { const el = $('#kurt'); if (el) el.classList.add('out'); setTimeout(() => { ui.kurtShown = no; render(); }, 500); }, 4200);
  }
  const d = $('#donuzOv');
  if (d) {
    const key = `${g.no}:${g.result.cheaters.join(',')}`;
    // если одновременно КҮРТ — показываем ДОҢУЗ после него
    if (ui.donuzTimer !== key) {
      ui.donuzTimer = key;
      setTimeout(() => { const el = $('#donuzOv'); if (el) el.classList.add('out'); setTimeout(() => { ui.donuzShown = key; render(); }, 500); }, 3600);
    }
  }
}

// На телефоне открытие клавиатуры меняет размер окна — в этот момент не перерисовываем,
// иначе поле ввода пересоздаётся и клавиатура сразу закрывается.
function typing() { const a = document.activeElement; return !!a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA') && !a.readOnly; }
// Обновления, пришедшие во время набора, показываем, когда поле потеряет фокус
const flushPending = () => { if (ui.pendingRender && !typing()) { ui.pendingRender = false; render(); } };
document.addEventListener('focusout', () => setTimeout(flushPending, 0));
setInterval(flushPending, 1000); // запасной вариант, если событие потери фокуса не пришло
window.addEventListener('resize', () => { if (st && !typing()) render(true); });

// ------------------------------------------------------------------ просмотр карт пальцем
// Ведёте пальцем по руке — карта под пальцем крупно показывается над рукой.
// Не отрывая пальца, ведёте вверх — эта карта играется. Отпустили — просмотр закрылся.
const scrub = { active: false, id: null, x0: 0, y0: 0, baseY: 0, moved: false, played: false, endedAt: 0 };

function cardAt(x, y) {
  const hand = document.querySelector('.hand');
  if (!hand) return null;
  const r = hand.getBoundingClientRect();
  // если палец ушёл выше руки — ищем по нижней части, чтобы карта не терялась
  const yy = Math.min(Math.max(y, r.top + 8), r.bottom - 4);
  const el = document.elementFromPoint(x, yy);
  const c = el && el.closest('.hcard');
  return c ? c.dataset.id : null;
}

function peekShow(id, x, y = null) {
  let el = $('#peek');
  if (!el) {
    el = document.createElement('div');
    el.id = 'peek';
    fxLayer().appendChild(el);
  }
  const g = st && st.game;
  const hand = document.querySelector('.hand');
  if (!g || !hand) return;
  const hr = hand.getBoundingClientRect();
  const w = Math.min(150, Math.round(innerWidth * 0.36));
  const h = Math.round(w * 1.42);
  const bad = canMove(g, st.me.seat) && !g.allowed.includes(id);
  if (el.dataset.id !== id) {
    el.dataset.id = id;
    el.innerHTML = cardHTML(id, '', '', true) + (bad ? '<span class="peek-no">нельзя</span>' : '');
    el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop');
  }
  const left = Math.min(Math.max(x - w / 2, 6), innerWidth - w - 6);
  el.style.width = `${w}px`;
  el.style.height = `${h}px`;
  el.style.left = `${left}px`;
  const rest = hr.top - h * 0.55; // наполовину выше руки
  el.style.top = `${y === null ? rest : Math.min(rest, y - h * 0.6)}px`; // повели вверх — карта едет за пальцем
  el.classList.toggle('armed', !!scrub.armed);
  el.classList.toggle('bad', bad);
  el.classList.add('on');
  document.querySelectorAll('.hcard.peeked').forEach((c) => { if (c.dataset.id !== id) c.classList.remove('peeked'); });
  const hc = document.querySelector(`.hcard[data-id="${id}"]`);
  if (hc) hc.classList.add('peeked');
}

function peekHide() {
  const el = $('#peek');
  if (el) { el.classList.remove('on'); el.dataset.id = ''; }
  document.querySelectorAll('.hcard.peeked').forEach((c) => c.classList.remove('peeked'));
}

function scrubEnd() {
  if (!scrub.active) return;
  scrub.active = false;
  scrub.endedAt = Date.now();
  peekHide();
  if (ui.pendingRender) { ui.pendingRender = false; render(); }
}

document.addEventListener('touchstart', (e) => {
  if (!st || !st.game || e.touches.length !== 1) return;
  if (!e.target.closest || !e.target.closest('.hand')) return;
  const t = e.touches[0];
  Object.assign(scrub, { active: true, armed: false, trail: [{ y: t.clientY, t: performance.now() }], id: null, x0: t.clientX, y0: t.clientY, baseY: t.clientY, moved: false, played: false });
  const id = cardAt(t.clientX, t.clientY);
  if (id) { scrub.id = id; peekShow(id, t.clientX); }
}, { passive: true });

/** Граница своего полукруга: карта играется, только если отпустить палец выше неё (на столе). */
function playLine() {
  const z = document.querySelector('.zone.zpos-bottom');
  if (z) return z.getBoundingClientRect().top;
  const h = document.querySelector('.hand');
  return h ? h.getBoundingClientRect().top - 80 : innerHeight / 2;
}

/**
 * Резкий свайп вверх с места: за последние ~120 мс палец быстро ушёл вверх
 * (не меньше 45 px и быстрее ~0.9 px/мс) и в конце всё ещё двигался вверх.
 */
function isFlick() {
  const tr = scrub.trail || [];
  if (tr.length < 2 || !scrub.id) return false;
  const end = tr[tr.length - 1];
  const from = tr.find((p) => end.t - p.t <= 120) || tr[0];
  const dy = from.y - end.y;
  const dt = Math.max(1, end.t - from.t);
  const prev = tr[tr.length - 2];
  return dy >= 45 && dy / dt >= 0.9 && prev.y >= end.y;
}

document.addEventListener('touchmove', (e) => {
  if (!scrub.active) return;
  const t = e.touches[0];
  if (Math.abs(t.clientX - scrub.x0) > 8 || Math.abs(t.clientY - scrub.y0) > 8) scrub.moved = true;
  scrub.baseY = Math.max(scrub.baseY, t.clientY);
  const up = scrub.baseY - t.clientY;
  // пока палец у руки — выбираем карту; когда повели вверх — карта «в руке» и едет за пальцем
  if (up < 25) {
    const id = cardAt(t.clientX, t.clientY);
    if (id && id !== scrub.id) scrub.id = id;
  }
  scrub.trail.push({ y: t.clientY, t: performance.now() });
  if (scrub.trail.length > 12) scrub.trail.shift();
  scrub.armed = !!scrub.id && t.clientY < playLine();
  if (scrub.id) peekShow(scrub.id, t.clientX, up >= 25 ? t.clientY : null);
}, { passive: true });

document.addEventListener('touchend', () => {
  if (!scrub.active) return;
  const id = scrub.id;
  const armed = scrub.armed || isFlick();
  scrubEnd();
  if (!armed || !id) return; // вернули палец обратно — карта не сыграна
  const g = st.game;
  if (canMove(g, st.me.seat) && g.allowed.includes(id)) playCard(id);
  else if (!canMove(g, st.me.seat)) toast(notTurnMsg(g));
  else toast('Нужно ходить козырем');
}, { passive: true });document.addEventListener('touchcancel', () => scrubEnd(), { passive: true });

render();
