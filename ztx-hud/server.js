// ZTX HUD - local overlay server
// Run:  node server.js     (needs Node.js 22 or newer, no installs required)
// Overlays:      http://localhost:3939/overlay.html?w=session  (see README)
// Control panel: http://localhost:3939/panel.html  (also works from your phone on the same Wi-Fi)

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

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

};

let state = load();
if (!Array.isArray(state.match?.cards)) state.match = { fate: state.match?.fate || null, cards: [] };
delete state.cardNames;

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
  return { ...state, prediction: { open: p.open, tally, total: Object.keys(p.votes).length, lastResult: p.lastResult }, leaderboardTop: lb, status };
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

function newMatch() { state.match = { fate: null, cards: [] }; }

function addGame(place) {
  place = Math.max(1, Math.min(8, Number(place) || 0));
  if (!place) return;
  state.session.games.push({ place, at: Date.now() });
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
    case 'addGame': addGame(a.place); break;
    case 'undoGame': state.session.games.pop(); break;
    case 'resetSession': state.session.games = []; break;
    case 'setRank': Object.assign(state.session, { rank: a.rank, rankProgress: Number(a.rankProgress) || 0, rankMax: Number(a.rankMax) || 100 }); break;
    case 'setComp': state.comp = { title: a.title || 'Current Comp', synergies: (a.synergies || []).slice(0, 6) }; break;
    case 'savePreset': state.compPresets = state.compPresets.filter(p => p.title !== a.preset.title).concat([a.preset]); break;
    case 'deletePreset': state.compPresets = state.compPresets.filter(p => p.title !== a.title); break;
    case 'openPrediction': state.prediction.open = true; state.prediction.votes = {}; state.prediction.lastResult = null; push({ type: 'predictionOpen' }); break;
    case 'closePrediction': state.prediction.open = false; break;
    case 'cancelPrediction': state.prediction.open = false; state.prediction.votes = {}; break;
    case 'resetLeaderboard': state.leaderboard = {}; break;
    case 'setFate': state.match.fate = a.fate || null; push({ type: 'fate' }); break;
    case 'addCard':
      if (state.match.cards.length < 5 && a.name) {
        state.match.cards.push({ name: String(a.name).slice(0, 60), color: ['orange', 'purple', 'blue'].includes(a.color) ? a.color : 'blue' });
        state.prediction.open = false; // votes lock automatically once the first card is picked
        push({ type: 'card' });
      }
      break;
    case 'removeCard': state.match.cards.splice(Number(a.index), 1); break;
    case 'newMatch': newMatch(); break;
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
  console.log(`  Control panel (this PC):   http://localhost:${PORT}/panel.html`);
  for (const ip of ips) console.log(`  Control panel (phone):     http://${ip}:${PORT}/panel.html`);
  console.log(`  Overlays: see README.md   e.g. http://localhost:${PORT}/overlay.html?w=session\n`);
  connectTikFinity();
});
