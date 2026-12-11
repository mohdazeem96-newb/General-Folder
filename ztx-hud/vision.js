// ZTX Vision: turns what the screen reader (vision.ps1) sees into overlay updates.
// vision.ps1 captures a few areas of the game screen, reads their text with Windows OCR,
// and posts one "frame" per second. This file decides what that text means.
//
// Frame format (all positions are fractions 0..1 of the screen):
// { regions: { select:[line], cards:[line], placed:[line], placement:[line], winner:[line], fate:[line] },
//   clicks: [{ x, y }] }
// line = { text, x, y, w, h, color?: [r,g,b] }   (color = average non-white colour around a card name)

const path = require('path');
const fs = require('fs');

// ---------- data ----------
function loadBrowserData(file, name) {
  // public/*.js files set window.X = [...]; evaluate them without a browser
  const src = fs.readFileSync(path.join(__dirname, 'public', file), 'utf8');
  const window = {};
  new Function('window', src)(window);
  return window[name];
}
const CARDS = loadBrowserData('cards.js', 'CARDS');
const FATES = loadBrowserData('fates.js', 'FATES');

// In-game Wheel of Fate texts (title + description) used for matching.
const FATE_TEXT = {
  'hero-awakening':      'Hero Awakening. The first Go Go Card selection round offers only Hero enhancement cards.',
  'synergy-awakening':   'Synergy Awakening. The second Go Go Card selection round offers only Synergy enhancement cards.',
  'crystal-legend':      'Crystal Legend. The first Go Go Card selection round offers only Synergy Badge Cards.',
  'commanders-power':    "Commander's Power. The first Go Go Card selection round offers only Power Cards.",
  'tycoon':              'Tycoon. All Go Go Cards in this match are Economy Cards.',
  'gold-galore':         'Gold Galore. All Go Go Cards in this match are of Gold Quality.',
  'oracle-vision':       'Oracle Vision. Players will know the Quality of all Go Go Cards in advance.',
  'hero-reinforcement':  'Hero Reinforcement. After each Go Go Card selection, obtain 1 random 3-Gold, 4-Gold, and 5-Gold Hero in order.',
  'early-reinforcement': "Early Reinforcement. This match's 3 Go Go Card rounds are moved to Rounds I-2, I-3, and I-4.",
  'fate-sync':           'Fate Sync. All players in this match will be offered the same cards.',
};

// ---------- text helpers ----------
const ROMAN = { 'Ⅰ': ' i', 'Ⅱ': ' ii', 'Ⅲ': ' iii', 'Ⅳ': ' iv', 'Ⅴ': ' v' };
function norm(s) {
  return String(s || '').replace(/[ⅠⅡⅢⅣⅤ]/g, c => ROMAN[c]).toLowerCase()
    .replace(/['’`´]/g, '').replace(/\s*[+＋]/g, ' plus ').replace(/[^a-z0-9]+/g, ' ').trim();
}
// OCR often turns roman numerals into l / 1 / | / ]
function normOcr(s) {
  // OCR often reads the "+" at the end of a card name ("Experienced Shuffle+") as * or #
  return norm(String(s || '').replace(/[|\]\[!]/g, 'I').replace(/\s*[*#‡†]\s*$/, '+'))
    .split(' ').map(t => (/^[il1]{1,3}$/.test(t) ? 'i'.repeat(t.length) : t)).join(' ');
}
function lev(a, b) {
  if (a === b) return 0;
  const m = a.length, n = b.length; if (!m) return n; if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j), cur = new Array(n + 1);
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    [prev, cur] = [cur, prev];
  }
  return prev[n];
}
const sim = (a, b) => (a || b ? 1 - lev(a, b) / Math.max(a.length, b.length) : 0);
const words = s => new Set(norm(s).split(' ').filter(w => w.length > 1));
function overlap(a, b) { // share of b's words found in a
  const A = words(a), B = words(b); let k = 0; for (const w of B) if (A.has(w)) k++; return B.size ? k / B.size : 0;
}

// ---------- card matching ----------
const CARD_KEYS = CARDS.map(c => ({
  card: c,
  full: norm(c.n),
  short: norm(c.n.replace(/\s*\(.*\)\s*$/, '')), // "Franco's Power (Franco commander)" shows in game as "Franco's Power"
}));
function colorName(rgb) {
  if (!rgb) return null;
  const [r, g, b] = rgb;
  if (r > b + 30 && g > b + 10) return 'orange';         // gold / orange frame
  if (b > g + 30 && r > g + 15) return 'purple';         // purple frame
  if (b > r + 30 && b >= g) return 'blue';               // blue frame
  return null;
}
function matchCard(text, rgb) {
  const t = normOcr(text);
  if (t.length < 4) return null;
  const color = colorName(rgb);
  let best = null;
  for (const k of CARD_KEYS) {
    let s = Math.max(sim(t, k.full), sim(t, k.short));
    if (color && k.card.c !== color) s -= 0.12; // frame colour decides I / II / III
    if (!best || s > best.score) best = { card: k.card, score: s };
  }
  return best && best.score >= 0.78 ? best : null;
}

// ---------- fate matching ----------
function jaccard(a, b) { const A = words(a), B = words(b); let k = 0; for (const w of A) if (B.has(w)) k++; return k / (A.size + B.size - k || 1); }
function matchFate(text) {
  const t = norm(text);
  if (t.length < 12) return null;
  const scored = Object.entries(FATE_TEXT).map(([id, ref]) => {
    const [title, ...rest] = ref.split('. ');
    const desc = rest.join('. ');
    const tw = t.split(' '), n = norm(title).split(' ').length;
    const titleSim = Math.max(0, ...tw.map((_, i) => sim(tw.slice(i, i + n).join(' '), norm(title))));
    // description: words in common vs all words (so "Power" vs "Synergy Badge" matters)
    const words = jaccard(t, desc), cover = overlap(t, desc);
    return { id, score: Math.max(cover >= 0.85 ? words + 0.25 : words, titleSim >= 0.8 ? 0.9 : 0) };
  }).sort((a, b) => b.score - a.score);
  const [a, b] = scored;
  return a.score >= 0.6 && a.score - b.score >= 0.1 ? a : null;
}

// ---------- placement ----------
function readOrdinal(text) {
  // the place must be a word of its own ("7th", "1st"), so words like "History" are not read as "1st"
  const words = String(text || '').toLowerCase()
    .replace(/(\S)\s+(st|nd|rd|th)\b/g, '$1$2')   // "7 th" -> "7th"
    .split(/[\s,.:;'"()·•\-]+/).filter(Boolean);
  for (let w of words) {
    w = w.replace(/(st|nd|rd|th)[!?]+$/, '$1').replace(/^\//, '7')                        // italic 7 is often read as "/"
      .replace(/^[til|!](?=st$)/, '1').replace(/^z(?=nd$)/, '2').replace(/^s(?=th$)/, '5').replace(/^b(?=th$)/, '6');
    const m = w.match(/^([1-8])(st|nd|rd|th)$/);
    if (!m) continue;
    const n = +m[1], suf = m[2];
    if ((n === 1 && suf === 'st') || (n === 2 && suf === 'nd') || (n === 3 && suf === 'rd') || (n >= 4 && suf === 'th')) return n;
  }
  return null;
}

// ---------- the watcher ----------
function createVision({ act, getState, log }) {
  const v = {
    lastFrame: 0, frames: 0,
    fateSeen: { id: null, n: 0 },
    offer: null,          // { options: [{card, x}], chosen, lastSeen }
    reveal: { name: null, n: 0 },
    lastOfferEnd: 0, offerId: 0, endedOfferId: 0,
    placeSeen: { n: null, k: 0 },
    placedLock: false,
    events: [],           // recent detections for the panel
    notice: null,
  };
  const event = (msg, extra = {}) => {
    v.events = [{ at: Date.now(), msg, ...extra }, ...v.events].slice(0, 10);
    log && log('[Vision] ' + msg);
  };
  const lines = (f, r) => (f.regions && f.regions[r]) || [];
  const joined = (f, r) => lines(f, r).map(l => l.text).join(' ');
  const alreadyPicked = name => getState().match.cards.some(c => c.name === name);

  function addCard(card, how) {
    if (alreadyPicked(card.n)) return;
    act({ type: 'addCard', name: card.n, color: card.c, by: 'vision' });
    v.lastAdd = { name: card.n, offer: v.offer ? v.offer.id : v.endedOfferId, how };
    event(`Go Go card: ${card.n} (${how})`, { kind: 'card' });
  }

  function frame(f) {
    const st = getState();
    if (!st.settings.vision) return { ok: true, off: true };
    v.lastFrame = Date.now(); v.frames++;
    const out = { ok: true, save: null };

    // 1) Wheel of Fate: needs the same result twice in a row
    const fate = matchFate(joined(f, 'fate'));
    if (fate) {
      v.fateSeen = v.fateSeen.id === fate.id ? { id: fate.id, n: v.fateSeen.n + 1 } : { id: fate.id, n: 1 };
      if (v.fateSeen.n === 2 && st.match.fate !== fate.id && !st.match.cards.length) {
        act({ type: 'setFate', fate: fate.id, by: 'vision' });
        v.placedLock = false; // a new match has started
        const name = (FATES.find(x => x.id === fate.id) || {}).name || fate.id;
        event(`Wheel of Fate: ${name}`, { kind: 'fate' }); out.save = 'fate';
      }
    } else v.fateSeen = { id: null, n: 0 };

    // 2) Go Go card offer: "Please select a Go Go Card." + card names, pick = where you click
    const selecting = /select\s*a\s*go\s*go\s*card/i.test(joined(f, 'select'));
    const seenCards = lines(f, 'cards').map(l => ({ m: matchCard(l.text, l.color), x: l.x + l.w / 2, y: l.y + l.h / 2 })).filter(o => o.m);
    if (selecting) {
      v.placedLock = false;
      if (!v.offer) { v.offer = { id: ++v.offerId, options: [], chosen: null, how: null, lastSeen: 0 }; out.save = 'offer'; }
      v.offer.lastSeen = Date.now();
      // keep one card per position; a refresh (dice) replaces the card at that position
      for (const o of seenCards) {
        const i = v.offer.options.findIndex(p => Math.abs(p.x - o.x) < 0.08);
        if (i >= 0) v.offer.options[i] = { card: o.m.card, x: o.x }; else v.offer.options.push({ card: o.m.card, x: o.x });
      }
      for (const c of f.clicks || []) {
        if (c.y < 0.15 || c.y > 0.78) continue; // refresh buttons sit below the cards
        const near = v.offer.options.map(o => ({ o, d: Math.abs(o.x - c.x) })).sort((a, b) => a.d - b.d)[0];
        if (near && near.d < 0.14 && v.offer.how !== 'stayed on screen') { v.offer.chosen = near.o.card; v.offer.how = 'your click'; }
      }
    } else if (v.offer) {
      // closing: the cards you did not pick fade out first, so a card left alone on screen is your pick
      if (seenCards.length === 1) { v.offer.chosen = seenCards[0].m.card; v.offer.how = 'stayed on screen'; out.save = 'pick'; }
      if (Date.now() - v.offer.lastSeen > 1500) {
        if (v.offer.chosen) addCard(v.offer.chosen, v.offer.how);
        else if (v.offer.options.length === 1) addCard(v.offer.options[0].card, 'only option');
        else { event('Go Go card pick not seen: tap it in the panel'); out.save = 'pick-missed'; }
        v.lastOfferEnd = Date.now(); v.endedOfferId = v.offer.id;
        v.offer = null;
      }
    }

    // 2b) single big card shown right after picking (e.g. a commander card reveal): confirms the pick,
    //     catches a pick that was not seen, or corrects a guess made only from your click
    if (!selecting && !v.offer && seenCards.length === 1 && Date.now() - v.lastOfferEnd < 12000) {
      const card = seenCards[0].m.card;
      v.reveal = v.reveal.name === card.n ? { name: card.n, n: v.reveal.n + 1 } : { name: card.n, n: 1 };
      const guess = v.lastAdd && v.lastAdd.offer === v.endedOfferId ? v.lastAdd : null;
      if (v.reveal.n === 2 && !alreadyPicked(card.n) && (!guess || guess.how === 'your click')) {
        if (guess) {
          const idx = getState().match.cards.findIndex(c => c.name === guess.name);
          if (idx >= 0) { act({ type: 'removeCard', index: idx }); event(`Corrected card: ${guess.name} → ${card.n}`); }
        }
        addCard(card, 'card reveal');
      }
    } else v.reveal = { name: null, n: 0 };

    // 3) Placement: "You Placed 7th", or the winner screen "1st"
    if (!v.placedLock) {
      let place = null;
      if (/you\s*placed|vou\s*placed|placed/i.test(joined(f, 'placed'))) place = readOrdinal(joined(f, 'placement'));
      const w = readOrdinal(joined(f, 'winner'));
      if (!place && w === 1) place = 1;
      const unreadable = /you\s*placed/i.test(joined(f, 'placed')) && !place;
      if (place) {
        v.placeSeen = v.placeSeen.n === place ? { n: place, k: v.placeSeen.k + 1 } : { n: place, k: 1 };
        if (v.placeSeen.k === 2) {
          act({ type: 'addGame', place, by: 'vision' });
          v.placedLock = true; v.notice = null; v.offer = null;
          event(`Placement: ${place}${['st', 'nd', 'rd'][place - 1] || 'th'}`, { kind: 'place' }); out.save = 'placement';
        }
      } else if (unreadable && !v.notice) {
        v.notice = 'Saw "You Placed" but could not read the number: tap your placement.';
        event('Placement number unclear'); out.save = 'placement-unclear';
      }
    }
    return out;
  }

  // a placement entered by hand (panel / hotkey) also ends the match for the watcher
  function manualPlacement() { v.placedLock = true; v.notice = null; v.offer = null; }
  function newMatch() { v.placedLock = false; }

  function status() {
    const live = Date.now() - v.lastFrame < 5000;
    return { live, frames: v.frames, events: v.events, notice: v.notice, offerOpen: !!v.offer };
  }
  return { frame, status, manualPlacement, newMatch };
}

module.exports = { createVision, matchCard, matchFate, readOrdinal, normOcr };
