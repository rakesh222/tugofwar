// Math Tug of War — two players, two devices, played online.
// Run locally:  node server.js   (no npm install needed)
// Every game lives in its own "room" (e.g. /?room=K7QP), so many pairs can play at once.

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const PORT = Number(process.env.PORT) || 3000;
const WIN_STEPS = 5;          // how many pulls from the centre to win
const WRONG_LOCK_MS = 0;      // no freeze after a wrong answer — just try again
const COUNTDOWN_MS = 3000;
const ROOM_IDLE_MS = 30 * 60 * 1000; // forget empty rooms after 30 minutes

// ---------------------------------------------------------------- rooms
const rooms = new Map();      // code -> room

function cleanCode(code) {
  return String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
}
function getRoom(code) {
  let room = rooms.get(code);
  if (!room) {
    room = { code, clients: new Map(), difficulty: 'medium', mode: 'spell', lastWord: null, game: freshGame(), timer: null, emptySince: Date.now() };
    rooms.set(code, room);
  }
  return room;
}
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (room.clients.size === 0 && now - room.emptySince > ROOM_IDLE_MS) {
      clearTimeout(room.timer);
      stopBot(room);
      rooms.delete(code);
    }
  }
}, 60 * 1000).unref();

function freshGame() {
  return {
    status: 'waiting',        // waiting | countdown | playing | over
    rope: 0,                  // negative = towards LEFT, positive = towards RIGHT
    question: null,
    winner: null,
    score: { left: 0, right: 0 },
    lockedUntil: { left: 0, right: 0 },
    lastEvent: null,
    countdownEnd: 0,
    seq: 0,
  };
}

function players(room) {
  const p = { left: null, right: null };
  for (const c of room.clients.values()) if (c.side) p[c.side] = c.name;
  if (room.bot) p[BOT_SIDE] = BOT_NAME;
  return p;
}

// ---------------------------------------------------------------- robot opponent
const BOT_SIDE = 'right';
const BOT_NAME = 'Robot 🤖';
// The robot "reads" the question, then "types" the answer letter by letter, like a person.
// Numbers are per level, in milliseconds.
const BOT_SKILL = {
  //        reaction time   per letter typed   thinking per math digit
  easy:   { react: [900, 1500], perChar: 300, think: 900 },
  medium: { react: [700, 1200], perChar: 220, think: 650 },
  hard:   { react: [500, 900],  perChar: 160, think: 450 },
};
const jitter = (ms, pct) => ms * (1 - pct + Math.random() * pct * 2);
function botDelay(room, q) {
  const s = BOT_SKILL[room.difficulty];
  const answer = String(q.answer);
  let ms = rnd(s.react[0], s.react[1]);
  if (room.mode === 'spell') {
    ms += answer.length * jitter(s.perChar, 0.3);
  } else {
    // working out the sum takes longer for × and ÷ and for bigger answers, then type the digits
    const op = q.text.includes('×') || q.text.includes('÷') ? 1.4 : 1;
    ms += answer.length * jitter(s.think, 0.4) * op + answer.length * s.perChar;
  }
  if (Math.random() < 0.12) ms += rnd(800, 2000);   // sometimes hesitates or makes a typo and fixes it
  // keep games close and fun: ease off when far ahead, try harder when behind
  const lead = room.game.rope * (BOT_SIDE === 'right' ? 1 : -1);
  if (lead >= 2) ms *= 1.25;
  else if (lead <= -2) ms *= 0.85;
  return Math.round(ms);
}
function scheduleBot(room) {
  clearTimeout(room.botTimer);
  const g = room.game;
  if (!room.bot || g.status !== 'playing' || !g.question) return;
  const qid = g.question.id;
  room.botTimer = setTimeout(() => {
    if (!room.bot || room.game !== g || g.status !== 'playing' || !g.question || g.question.id !== qid) return;
    applyAnswer(room, BOT_SIDE, BOT_NAME, g.question.answer);
  }, botDelay(room, g.question));
}
function stopBot(room) {
  room.bot = false;
  clearTimeout(room.botTimer);
}
function setQuestion(room) {
  room.game.question = newQuestion(room);
  scheduleBot(room);
}

// ---------------------------------------------------------------- questions
const rnd = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
const LIMITS = {
  easy:   { add: 20,  mul: 5,  div: 5 },
  medium: { add: 100, mul: 12, div: 12 },
  hard:   { add: 500, mul: 20, div: 20 },
};
// Spelling words live in words.json (easy / medium / hard lists) — edit that file to change them.
const FALLBACK_WORDS = {
  easy: ['apple', 'house', 'water', 'green', 'happy', 'chair', 'bread', 'smile', 'plant', 'river'],
  medium: ['balloon', 'library', 'kitchen', 'giraffe', 'thunder', 'blanket', 'chicken', 'diamond', 'garden', 'holiday'],
  hard: ['necessary', 'restaurant', 'accommodate', 'conscience', 'definitely', 'embarrass', 'February', 'government', 'rhythm', 'separate'],
};
function loadWords() {
  const out = {};
  let data = {};
  try {
    data = JSON.parse(fs.readFileSync(path.join(__dirname, 'words.json'), 'utf8'));
  } catch (e) {
    console.warn('Could not read words.json, using built-in words:', e.message);
  }
  for (const level of ['easy', 'medium', 'hard']) {
    const seen = new Set();
    const list = [];
    for (const w of Array.isArray(data[level]) ? data[level] : []) {
      const word = String(w).trim();
      if (!/^[A-Za-z]{2,20}$/.test(word) || seen.has(word.toLowerCase())) continue;
      seen.add(word.toLowerCase());
      list.push(word);
    }
    out[level] = list.length >= 5 ? list : FALLBACK_WORDS[level];
  }
  return out;
}
const WORDS = loadWords();
console.log(`Spelling words loaded: easy ${WORDS.easy.length}, medium ${WORDS.medium.length}, hard ${WORDS.hard.length}`);

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}
// Each room deals words from a shuffled deck per level: no repeats until the whole list is used.
function nextWord(room) {
  room.decks = room.decks || {};
  let deck = room.decks[room.difficulty];
  if (!deck || deck.length === 0) {
    deck = shuffle(WORDS[room.difficulty].slice());
    // don't start a fresh deck with the word that was just shown
    if (deck.length > 1 && deck[deck.length - 1] === room.lastWord) [deck[0], deck[deck.length - 1]] = [deck[deck.length - 1], deck[0]];
    room.decks[room.difficulty] = deck;
  }
  const word = deck.pop();
  room.lastWord = word;
  return word;
}

let qCounter = 0;
function newQuestion(room) {
  if (room.mode === 'spell') {
    const word = nextWord(room);
    return { id: ++qCounter, text: word, answer: word };
  }
  const L = LIMITS[room.difficulty];
  const op = ['+', '-', '×', '÷'][rnd(0, 3)];
  let a, b, ans;
  if (op === '+') { a = rnd(1, L.add); b = rnd(1, L.add); ans = a + b; }
  else if (op === '-') { a = rnd(1, L.add); b = rnd(0, a); ans = a - b; }
  else if (op === '×') { a = rnd(2, L.mul); b = rnd(2, L.mul); ans = a * b; }
  else { b = rnd(2, L.div); ans = rnd(1, L.div); a = b * ans; }
  return { id: ++qCounter, text: `${a} ${op} ${b}`, answer: ans };
}

// ---------------------------------------------------------------- broadcast
function publicState(room) {
  const g = room.game;
  return {
    room: room.code,
    status: g.status,
    rope: g.rope,
    winSteps: WIN_STEPS,
    question: g.question ? { id: g.question.id, text: g.question.text } : null,
    winner: g.winner,
    score: g.score,
    lockedUntil: g.lockedUntil,
    lastEvent: g.lastEvent,
    countdownEnd: g.countdownEnd,
    players: players(room),
    bot: !!room.bot,
    difficulty: room.difficulty,
    mode: room.mode,
    now: Date.now(),
  };
}
function broadcast(room) {
  const data = `data: ${JSON.stringify(publicState(room))}\n\n`;
  for (const c of room.clients.values()) c.res.write(data);
}

function maybeStart(room) {
  const p = players(room);
  const g = room.game;
  if (g.status === 'waiting' && p.left && p.right) {
    g.status = 'countdown';
    g.countdownEnd = Date.now() + COUNTDOWN_MS;
    clearTimeout(room.timer);
    room.timer = setTimeout(() => {
      if (room.game !== g || g.status !== 'countdown') return;
      g.status = 'playing';
      setQuestion(room);
      broadcast(room);
    }, COUNTDOWN_MS);
  }
}
function checkPlayersPresent(room) {
  // the robot leaves when its human opponent leaves
  if (room.bot && ![...room.clients.values()].some((c) => c.side && c.side !== BOT_SIDE)) stopBot(room);
  const p = players(room);
  const g = room.game;
  if ((g.status === 'playing' || g.status === 'countdown') && (!p.left || !p.right)) {
    clearTimeout(room.timer);
    g.status = 'waiting';
    g.question = null;
  }
}

// ---------------------------------------------------------------- actions
function handleAnswer(room, client, body) {
  const g = room.game;
  const side = client.side;
  if (!side || g.status !== 'playing' || !g.question) return { ok: false, reason: 'not playing' };
  if (Number(body.qid) !== g.question.id) return { ok: false, reason: 'too late' };
  if (Date.now() < g.lockedUntil[side]) return { ok: false, reason: 'locked' };
  return applyAnswer(room, side, client.name, body.answer);
}

function applyAnswer(room, side, name, answer) {
  const g = room.game;
  const now = Date.now();
  const q = g.question;
  const raw = String(answer ?? '').trim();
  const correct = room.mode === 'spell'
    ? raw.toLowerCase() === String(q.answer).toLowerCase()
    : raw !== '' && Number(raw) === q.answer;
  g.seq++;
  if (correct) {
    g.rope += side === 'left' ? -1 : 1;
    g.score[side]++;
    g.lastEvent = { type: 'pull', side, seq: g.seq, text: q.text, answer: q.answer, by: name };
    if (Math.abs(g.rope) >= WIN_STEPS) {
      g.status = 'over';
      g.winner = side;
      g.question = null;
      clearTimeout(room.botTimer);
    } else {
      g.lockedUntil = { left: 0, right: 0 };
      setQuestion(room);
    }
    broadcast(room);
    return { ok: true, correct: true };
  }
  g.lockedUntil[side] = now + WRONG_LOCK_MS;
  g.lastEvent = { type: 'wrong', side, seq: g.seq, by: name };
  broadcast(room);
  return { ok: true, correct: false };
}

// ---------------------------------------------------------------- http
const INDEX = path.join(__dirname, 'public', 'index.html');

function readBody(req) {
  return new Promise((resolve) => {
    let s = '';
    req.on('data', (d) => { s += d; if (s.length > 1e4) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(s || '{}')); } catch { resolve({}); } });
  });
}
function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}
function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')) out.push(a.address);
    }
  }
  return out;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');

  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    return fs.createReadStream(INDEX).pipe(res);
  }

  if (req.method === 'GET' && url.pathname === '/healthz') return json(res, 200, { ok: true });

  if (req.method === 'GET' && url.pathname === '/info') {
    return json(res, 200, { port: PORT, addresses: lanAddresses() });
  }

  if (req.method === 'GET' && url.pathname === '/events') {
    const id = url.searchParams.get('id');
    const code = cleanCode(url.searchParams.get('room'));
    if (!id || !code) return json(res, 400, { error: 'id and room required' });
    const room = getRoom(code);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
      Connection: 'keep-alive',
    });
    res.write('retry: 1000\n\n');
    const old = room.clients.get(id);
    if (old) { try { old.res.end(); } catch {} }
    const client = { res, side: old ? old.side : null, name: old ? old.name : null };
    room.clients.set(id, client);
    res.write(`data: ${JSON.stringify(publicState(room))}\n\n`);
    const ping = setInterval(() => res.write(': ping\n\n'), 15000);
    req.on('close', () => {
      clearInterval(ping);
      if (room.clients.get(id) === client) {
        room.clients.delete(id);
        if (room.clients.size === 0) room.emptySince = Date.now();
        checkPlayersPresent(room);
        broadcast(room);
      }
    });
    return;
  }

  if (req.method === 'POST') {
    const body = await readBody(req);
    const room = rooms.get(cleanCode(body.room));
    const client = room && room.clients.get(body.clientId);
    if (!client) return json(res, 400, { error: 'not connected' });

    if (url.pathname === '/join') {
      const side = body.side === 'left' || body.side === 'right' ? body.side : null;
      if (!side) return json(res, 400, { error: 'bad side' });
      const takenBy = (s) => [...room.clients.values()].some((c) => c !== client && c.side === s) || (room.bot && s === BOT_SIDE);
      if (takenBy(side)) return json(res, 409, { error: 'That side is already taken' });
      if (body.vsBot) {
        // single player: the robot takes the other side
        if (side === BOT_SIDE || takenBy(BOT_SIDE)) return json(res, 409, { error: 'Someone else is already in this room' });
      }
      client.side = side;
      client.name = String(body.name || '').trim().slice(0, 16) || (side === 'left' ? 'Blue' : 'Red');
      if (body.vsBot) {
        if (LIMITS[body.difficulty]) room.difficulty = body.difficulty;
        if (body.mode === 'math' || body.mode === 'spell') room.mode = body.mode;
        room.bot = true;
      }
      maybeStart(room);
      broadcast(room);
      return json(res, 200, { ok: true });
    }
    if (url.pathname === '/answer') {
      return json(res, 200, handleAnswer(room, client, body));
    }
    if (url.pathname === '/settings') {
      // game type / level can change only before a game starts or after it ends
      if (room.game.status === 'playing' || room.game.status === 'countdown') {
        return json(res, 409, { error: 'Game in progress' });
      }
      // once someone has joined, only the players can change the game (not people opening the invite)
      const p = players(room);
      if ((p.left || p.right) && !client.side) {
        return json(res, 403, { error: 'The game was already chosen by the room creator' });
      }
      if (body.mode === 'math' || body.mode === 'spell') room.mode = body.mode;
      if (LIMITS[body.difficulty]) room.difficulty = body.difficulty;
      broadcast(room);
      return json(res, 200, { ok: true });
    }
    if (url.pathname === '/restart') {
      if (!client.side) return json(res, 403, { error: 'players only' });
      if (LIMITS[body.difficulty]) room.difficulty = body.difficulty;
      if (body.mode === 'math' || body.mode === 'spell') room.mode = body.mode;
      clearTimeout(room.timer);
      clearTimeout(room.botTimer);
      room.game = freshGame();
      maybeStart(room);
      broadcast(room);
      return json(res, 200, { ok: true });
    }
  }

  res.writeHead(404); res.end('Not found');
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('\n  Math Tug of War is running!\n');
  console.log(`  On this computer:  http://localhost:${PORT}`);
  for (const a of lanAddresses()) console.log(`  On the same Wi-Fi: http://${a}:${PORT}`);
  console.log('\n  Press Ctrl+C to stop.\n');
});
