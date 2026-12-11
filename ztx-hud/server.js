// ZTX HUD - local overlay server
// Run:  node server.js     (needs Node.js 22 or newer, no installs required)
// Overlays:      http://localhost:3939/overlay.html?w=session  (see README)
// Control panel: http://localhost:3939/panel.html  (also works from your phone on the same Wi-Fi)

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { createVision } = require('./vision');

const PORT = 3939;
const TIKFINITY_URL = 'ws://localhost:21213/';
const DATA_FILE = path.join(__dirname, 'data.json');
const PUBLIC = path.join(__dirname, 'public');

// ---------- state ----------
const defaults = {
  session: { games: [], rank: 'Mythic', rankProgress: 0, rankMax: 100 },
  comp: { title: 'Current Comp', synergies: [] },
  compPresets: [],
  prediction: { open: false, votes: {}, lastResult: null },
  leaderboard: {}, // uniqueId -> { name, pts, correct, played }
  challenges: {
    minDiamonds: 30,
    list: [
      'No reroll next round',
      'Sell your strongest unit',
      'Must level up this round',
      'Play next round with 1 less unit',
      'Chat picks your next item',
      'Buy the first hero in the shop',
    ],
    active: null, // { text, by, at }
  },
  overlay: { showLeaderboard: true },
  // Wheel of Fate + Go Go cards for the current match
  match: { fate: null, cards: [] }, // cards: [{ name, color }] in pick order
  recentCards: [], // last picked cards, newest first, for the panel's quick list
  settings: {
    vision: true,                      // let the screen reader (vision.ps1) update the overlays
    autoVote: true,                    // open prediction voting when the Wheel of Fate is set (match start)
    voteLockSec: 120,                  // auto-opened voting locks itself after this many seconds (in case no card pick is detected)
    rankAuto: false,                   // add rank points from placement automatically
    rankPoints: [0, 0, 0, 0, 0, 0, 0, 0], // points for 1st..8th (use negative numbers for losses)
  },
  pastSessions: [], // { day, games, avg, top4, wins } for earlier days
};

let state = load();
if (!Array.isArray(state.match?.cards)) state.match = { fate: state.match?.fate || null, cards: [] };
delete state.cardNames;

// A new day's first start of the server begins a fresh session (yesterday is kept in pastSessions).
function startNewDayIfNeeded() {
  const g = state.session.games;
  if (!g.length) return;
  const today = new Date().toDateString(), last = new Date(g[g.length - 1].at).toDateString();
  if (today === last) return;
  const n = g.length;
  state.pastSessions.push({ day: last, games: n, avg: +(g.reduce((a, x) => a + x.place, 0) / n).toFixed(2),
    top4: Math.round(100 * g.filter(x => x.place <= 4).length / n), wins: g.filter(x => x.place === 1).length });
  state.pastSessions = state.pastSessions.slice(-60);
  state.session.games = [];
  state.session.newDay = Date.now();
  console.log(`  New day: started a fresh session (${n} games from ${last} saved).`);
  save();
}
function load() {
  try {
    const saved = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    return deepMerge(structuredClone(defaults), saved);
  } catch {
    return structuredClone(defaults);
  }
}
function deepMerge(base, extra) {
  for (const k of Object.keys(extra)) {
    if (extra[k] && typeof extra[k] === 'object' && !Array.isArray(extra[k]) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) {
      deepMerge(base[k], extra[k]);
    } else base[k] = extra[k];
  }
  return base;
}
let saveTimer;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => fs.writeFile(DATA_FILE, JSON.stringify(state, null, 2), () => {}), 300);
}

// ---------- live push (Server-Sent Events) ----------
const clients = new Set();
let status = { tikfinity: 'connecting' };

function publicState() {
  const p = state.prediction;
  const tally = { top1: 0, top4: 0, bot4: 0 };
  for (const v of Object.values(p.votes)) tally[v.choice]++;
  const lb = Object.entries(state.leaderboard)
    .map(([id, r]) => ({ id, ...r }))
    .sort((a, b) => b.pts - a.pts || b.correct - a.correct)
    .slice(0, 5);
  return { ...state, vision: vision.status(), prediction: { open: p.open, tally, total: Object.keys(p.votes).length, lastResult: p.lastResult }, leaderboardTop: lb, status };
}
function broadcast(extra) {
  const msg = `data: ${JSON.stringify({ state: publicState(), ...extra })}\n\n`;
  for (const res of clients) res.write(msg);
}
function push(event) { broadcast({ event }); }

// ---------- game logic ----------
const POINTS = { top1: 3, top4: 1, bot4: 1 };
function isCorrect(choice, place) {
  if (choice === 'top1') return place === 1;
  if (choice === 'top4') return place <= 4;
  if (choice === 'bot4') return place >= 5;
  return false;
}

function openVoting(auto) {
  state.prediction.autoLockAt = auto && state.settings.voteLockSec > 0 ? Date.now() + state.settings.voteLockSec * 1000 : null;
  state.prediction.open = true; state.prediction.votes = {}; state.prediction.lastResult = null;
  push({ type: 'predictionOpen' });
}

function newMatch() { state.match = { fate: null, cards: [] }; }

function addGame(place) {
  place = Math.max(1, Math.min(8, Number(place) || 0));
  if (!place) return;
  const game = { place, at: Date.now() };
  if (state.settings.rankAuto) {
    game.rankDelta = Number(state.settings.rankPoints[place - 1]) || 0;
    state.session.rankProgress = Math.max(0, (Number(state.session.rankProgress) || 0) + game.rankDelta);
  }
  state.session.games.push(game);
  // resolve prediction automatically if open or has votes
  const p = state.prediction;
  const voters = Object.entries(p.votes);
  if (voters.length) {
    const winners = [];
    for (const [id, v] of voters) {
      const r = state.leaderboard[id] || (state.leaderboard[id] = { name: v.name, pts: 0, correct: 0, played: 0 });
      r.name = v.name;
      r.played++;
      if (isCorrect(v.choice, place)) { r.correct++; r.pts += POINTS[v.choice]; winners.push({ name: v.name, choice: v.choice }); }
    }
    p.lastResult = { place, winners: winners.slice(0, 8), winnerCount: winners.length, total: voters.length, at: Date.now() };
    p.votes = {};
    p.open = false;
    push({ type: 'predictionResult' });
  }
  newMatch();
  push({ type: 'game', place });
}

function triggerChallenge(by, text) {
  const list = state.challenges.list.filter(Boolean);
  if (!text) text = list[Math.floor(Math.random() * list.length)] || 'Mystery challenge!';
  state.challenges.active = { text, by: by || 'Streamer', at: Date.now() };
  push({ type: 'challenge' });
}

function handleChat(user, name, comment) {
  const c = String(comment || '').trim().toLowerCase();
  const m = c.match(/^!(top1|top4|bot4|1st|top 1|top 4|bot 4)\b/);
  if (!m) return;
  const choice = { '1st': 'top1', 'top 1': 'top1', 'top 4': 'top4', 'bot 4': 'bot4' }[m[1]] || m[1];
  if (!state.prediction.open) return;
  state.prediction.votes[user] = { name: name || user, choice };
  save();
  push({ type: 'vote', name: name || user, choice });
}

function handleGift(user, name, giftName, diamonds, repeatCount) {
  const total = (Number(diamonds) || 0) * (Number(repeatCount) || 1);
  if (total >= state.challenges.minDiamonds) triggerChallenge(name || user);
  else push({ type: 'gift', name: name || user, giftName });
}

// ---------- actions from control panel ----------
function act(a) {
  switch (a.type) {
    case 'addGame':
      addGame(a.place);
      if (a.by !== 'vision') vision.manualPlacement(); // entered by hand: the screen reader won't add it again
      break;
    case 'undoGame': {
      const g = state.session.games.pop();
      if (g?.rankDelta) state.session.rankProgress = Math.max(0, state.session.rankProgress - g.rankDelta);
      break;
    }
    case 'resetSession': state.session.games = []; break;
    case 'setRank': Object.assign(state.session, { rank: a.rank, rankProgress: Number(a.rankProgress) || 0, rankMax: Number(a.rankMax) || 100 }); break;
    case 'setComp': state.comp = { title: a.title || 'Current Comp', synergies: (a.synergies || []).slice(0, 6) }; break;
    case 'savePreset': state.compPresets = state.compPresets.filter(p => p.title !== a.preset.title).concat([a.preset]); break;
    case 'deletePreset': state.compPresets = state.compPresets.filter(p => p.title !== a.title); break;
    case 'openPrediction': openVoting(); break;
    case 'closePrediction': state.prediction.open = false; break;
    case 'cancelPrediction': state.prediction.open = false; state.prediction.votes = {}; break;
    case 'resetLeaderboard': state.leaderboard = {}; break;
    case 'setFate':
      state.match.fate = a.fate || null;
      // match start: open voting automatically (only if nothing has been picked yet this match)
      if (state.match.fate && state.settings.autoVote && !state.prediction.open && !state.match.cards.length) openVoting(true);
      push({ type: 'fate' });
      break;
    case 'addCard':
      if (state.match.cards.length < 5 && a.name) {
        const card = { name: String(a.name).slice(0, 60), color: ['orange', 'purple', 'blue'].includes(a.color) ? a.color : 'blue' };
        state.match.cards.push(card);
        state.recentCards = [card, ...state.recentCards.filter(c => c.name !== card.name)].slice(0, 8);
        state.prediction.open = false; // votes lock automatically once the first card is picked
        push({ type: 'card' });
      }
      break;
    case 'removeCard': state.match.cards.splice(Number(a.index), 1); break;
    case 'newMatch': newMatch(); break;
    case 'setSettings': {
      const st = state.settings;
      if ('autoVote' in a) st.autoVote = !!a.autoVote;
      if ('voteLockSec' in a) st.voteLockSec = Math.max(0, Math.min(900, Number(a.voteLockSec) || 0));
      if ('vision' in a) st.vision = !!a.vision;
      if ('rankAuto' in a) st.rankAuto = !!a.rankAuto;
      if (Array.isArray(a.rankPoints)) st.rankPoints = Array.from({ length: 8 }, (_, i) => Math.round(Number(a.rankPoints[i]) || 0));
      break;
    }
    case 'toggleLeaderboard': state.overlay.showLeaderboard = !state.overlay.showLeaderboard; break;
    case 'setChallenges': state.challenges.list = a.list; state.challenges.minDiamonds = Number(a.minDiamonds) || 1; break;
    case 'triggerChallenge': triggerChallenge('Streamer', a.text); break;
    case 'clearChallenge': state.challenges.active = null; break;
    // test buttons
    case 'testChat': handleChat(a.user, a.user, a.comment); break;
    case 'testGift': handleGift(a.user, a.user, 'Test Gift', a.diamonds, 1); break;
    default: return;
  }
  save();
  broadcast();
}

// ---------- screen reader ----------
const vision = createVision({ act, getState: () => state, log: (m) => console.log('  ' + m) });
let visionWasLive = false;
setInterval(() => { // auto-opened voting locks itself after voteLockSec
  const p = state.prediction;
  if (p.open && p.autoLockAt && Date.now() > p.autoLockAt) { p.open = false; p.autoLockAt = null; save(); push({ type: 'predictionLocked' }); }
}, 2000);

setInterval(() => { // tell the panel when the screen reader starts / stops
  const live = vision.status().live;
  if (live !== visionWasLive) { visionWasLive = live; broadcast(); }
}, 2000);

// ---------- TikFinity connection ----------
function setDisconnected() {
  if (status.tikfinity === 'disconnected') return;
  status.tikfinity = 'disconnected';
  console.log('[TikFinity] not connected - retrying every few seconds (is TikFinity open?)');
  broadcast();
}
function connectTikFinity() {
  if (typeof WebSocket === 'undefined') {
    status.tikfinity = 'unsupported (update Node.js to v22+)';
    return;
  }
  let ws;
  try { ws = new WebSocket(TIKFINITY_URL); } catch { return setTimeout(connectTikFinity, 5000); }
  let retried = false;
  const retry = () => { if (retried) return; retried = true; clearTimeout(timeout); setTimeout(connectTikFinity, 5000); };
  const timeout = setTimeout(() => { setDisconnected(); try { ws.close(); } catch {} retry(); }, 6000);
  ws.onopen = () => { clearTimeout(timeout); status.tikfinity = 'connected'; console.log('[TikFinity] connected'); broadcast(); };
  ws.onclose = () => { setDisconnected(); retry(); };
  ws.onerror = () => {};
  ws.onmessage = (msg) => {
    let packet;
    try { packet = JSON.parse(msg.data); } catch { return; }
    const ev = packet.event || packet.type;
    const d = packet.data || packet;
    const user = d.uniqueId || d.userId || d.user?.uniqueId || 'viewer';
    const name = d.nickname || d.user?.nickname || user;
    if (process.env.DEBUG) console.log('[TikFinity]', ev, JSON.stringify(d).slice(0, 200));
    if (ev === 'chat') handleChat(user, name, d.comment);
    else if (ev === 'gift') {
      // streakable gifts send many events; only count when the streak ends
      if (d.giftType === 1 && d.repeatEnd === false) return;
      handleGift(user, name, d.giftName, d.diamondCount, d.repeatCount);
    }
  };
}

// ---------- http ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json' };

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(`data: ${JSON.stringify({ state: publicState() })}\n\n`);
    clients.add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 20000);
    req.on('close', () => { clients.delete(res); clearInterval(ping); });
    return;
  }
  if (url.pathname === '/api/action' && req.method === 'POST') {
    let body = '';
    req.on('data', c => (body += c));
    req.on('end', () => {
      try { act(JSON.parse(body)); res.writeHead(200); res.end('ok'); }
      catch (e) { res.writeHead(400); res.end(String(e)); }
    });
    return;
  }
  if (url.pathname === '/api/vision' && req.method === 'POST') {
    let body = '';
    req.on('data', c => (body += c));
    req.on('end', () => {
      try {
        const out = vision.frame(JSON.parse(body));
        res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(out));
        if (out.save || vision.status().frames === 1) broadcast();
      } catch (e) { res.writeHead(400); res.end(String(e)); }
    });
    return;
  }
  let file = path.normalize(path.join(PUBLIC, url.pathname === '/' ? 'panel.html' : url.pathname));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
}).listen(PORT, '0.0.0.0', () => {
  const ips = Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address);
  console.log('\n  ZTX HUD is running\n');
  startNewDayIfNeeded();
  console.log(`  Control panel (this PC):   http://localhost:${PORT}/panel.html`);
  for (const ip of ips) console.log(`  Control panel (phone):     http://${ip}:${PORT}/panel.html`);
  console.log(`  Overlays: see README.md   e.g. http://localhost:${PORT}/overlay.html?w=session\n`);
  connectTikFinity();
});
