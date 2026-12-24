import { Chess } from './chess.js';
import { move, uciOf } from './coach.js';
import { toMistake } from './analyse.js';
import { header, splitPgn, gameId, kindOf } from './pgn.js';
import { Brain } from './pool.js';
import * as store from './store.js';
import { complete, PROVIDERS, getProvider, setProvider, getKey, setKey } from './ai.js';

const $ = id => document.getElementById(id);
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text) e.textContent = text; if (cls) e.className = cls; return e; };
const button = (text, onclick) => { const b = el('button', text); b.onclick = onclick; return b; };
const PIECES = { k: 'king', q: 'queen', r: 'rook', b: 'bishop', n: 'knight', p: 'pawn' };
const key = fen => fen.split(' ').slice(0, 4).join(' ');
const pref = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch { return null; } };

const live = new Brain();      // judges your moves and plays the bot
const LIVE_MS = 800;
const IDLE_MS = 60000;       // a game that reports no move for this long is stuck
let engineName = 'Stockfish';
let records = {};            // analysed games by id: {source, date, opening, result, mistakes:[...]}
let game = new Chess(), history = [game.fen()], me = 'w', selected = null, busy = true, turnId = 0, record, practice = null;

// ---------- storage ----------
// Each game is its own entry, so saving one does not rewrite the whole history.
let report_ = null;           // the last written feedback: {text, chosen, date}
async function loadRecords() {
  try {
    // Move games saved by the first version, which kept them in groups.
    const old = await store.get('chunks');
    if (old) { await store.putGames(Object.values(old).flatMap(c => Object.entries(c.games))); await store.remove('chunks'); }
    records = await store.allGames();
    report_ = await store.get('report') || null;
  } catch (e) { $('status').textContent = 'Could not read saved games: ' + e.message; }
}
const saveAll = entries => {
  for (const [id, g] of entries) records[id] = g;
  return store.putGames(entries).catch(e => { $('status').textContent = 'Could not save on this device: ' + e.message; });
};
const save = (id, data) => saveAll([[id, data]]);
async function saveReport(r) {
  report_ = r;
  await store.set('report', r).catch(e => console.warn(e));
}

// ---------- moving data between devices ----------
function exportData() {
  const games = Object.fromEntries(Object.entries(records));
  const a = el('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify({ games, report: report_ })], { type: 'application/json' }));
  a.download = 'chess-coach-analysis.json'; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
async function importData(file) {
  const note = $('datanote');
  try {
    const data = JSON.parse(await file.text());
    const list = Object.entries(data.games || {}).filter(([, g]) => g && Array.isArray(g.mistakes));
    if (!list.length) throw new Error('there are no analysed games in this file');
    note.textContent = 'Importing…';
    await saveAll(list);
    if (data.report?.text) await saveReport(data.report);
    const newest = list.map(([, g]) => g).filter(g => g.rating && g.t).sort((a, b) => b.t - a.t)[0];
    if (newest) { pref('chess-coach-rating', newest.rating); $('elo').value = Math.min(1900, Math.max(1100, Math.round(newest.rating / 100) * 100)); pref('chess-coach-elo', $('elo').value); }
    $('from').value = '';
    note.textContent = `${list.length} games imported. See Weak spots.`;
    navigator.storage?.persist?.();
  } catch (e) { note.textContent = 'Could not import: ' + e.message; }
}
const allMistakes = () => Object.values(records).flatMap(r => r.mistakes || []);

// ---------- engines ----------
const coachElo = () => Math.min(1900, +$('elo').value + 200);

// ---------- board ----------
function draw() {
  const board = $('board'), files = 'abcdefgh', last = game.history({ verbose: true }).at(-1);
  const targets = selected ? game.moves({ square: selected, verbose: true }).map(m => m.to) : [];
  board.textContent = '';
  for (let i = 0; i < 64; i++) {
    const r = me === 'w' ? 8 - (i >> 3) : 1 + (i >> 3), f = me === 'w' ? i & 7 : 7 - (i & 7);
    const sq = files[f] + r, p = game.get(sq);
    const b = button('', () => click(sq));
    b.className = 'sq ' + ((f + r) % 2 ? 'd' : 'l');
    if (sq === selected) b.classList.add('sel');
    if (targets.includes(sq)) b.classList.add('to');
    if (last && (sq === last.from || sq === last.to)) b.classList.add('last');
    if (p) b.append(el('piece', '', `${PIECES[p.type]} ${p.color === 'w' ? 'white' : 'black'}`));
    b.setAttribute('aria-label', sq + (p ? ' ' + (p.color === 'w' ? 'white ' : 'black ') + p.type : ''));
    board.append(b);
  }
  $('moves').textContent = game.history().map((s, i) => (i % 2 ? '' : (i / 2 + 1) + '. ') + s).join(' ');
}
function warnIfSeen() {
  const past = game.turn() === me && allMistakes().find(m => key(m.fen) === key(game.fen()));
  $('warn').hidden = !past || !!practice;
  if (past && !practice) $('warn').textContent = `⚠️ You've had this position before and played ${past.san}, which was a ${past.label}. Take your time.`;
}

async function click(sq) {
  if (busy || game.turn() !== me) return;
  if (selected && selected !== sq) {
    const m = game.moves({ square: selected, verbose: true }).find(x => x.to === sq && (!x.promotion || x.promotion === $('promo').value));
    if (m) { selected = null; return userMove(uciOf(m)); }
  }
  selected = game.get(sq)?.color === me ? sq : null;
  draw();
}

async function userMove(uci) {
  const id = ++turnId, before = history.slice();
  move(game, uci); history.push(game.fen());
  busy = true; draw(); $('warn').hidden = true;
  $('feedback').replaceChildren(el('div', 'Checking your move…', 'card dim'));
  try {
    const res = await live.call('judge', { history: before, uci, elo: coachElo(), movetime: LIVE_MS });
    if (id !== turnId) return;
    showFeedback(res);
    if (practice) { busy = false; return; }
    if (res?.label && res.label !== 'inaccuracy') { record.mistakes.push(toMistake(res)); save(record.id, record); }
    await botMove(id);
  } catch (e) {
    console.error(e);
    $('feedback').replaceChildren(el('div', 'Something went wrong: ' + e.message, 'card'));
    busy = false;
  }
}

async function botMove(id) {
  if (game.isGameOver()) { busy = false; $('status').textContent = 'Game over: ' + (game.isCheckmate() ? (game.turn() === me ? 'you were mated.' : 'you won!') : 'draw.'); return; }
  busy = true;
  const moves = await live.call('predict', { elo: +$('elo').value, history });
  if (id !== turnId) return;
  // Sample like a human would, ignoring the very unlikely moves.
  const pool = moves.filter(m => m.p >= moves[0].p * 0.1);
  let r = Math.random() * pool.reduce((s, m) => s + m.p, 0);
  const pick = pool.find(m => (r -= m.p) <= 0) || pool[0];
  move(game, pick.uci); history.push(game.fen());
  busy = false; draw(); warnIfSeen();
  if (game.isGameOver()) botMove(id);
}

function showFeedback(r) {
  const box = $('feedback');
  if (!r) return box.replaceChildren();
  const card = el('div', '', 'card ' + (r.label || ''));
  if (!r.label) {
    card.append(el('h2', `✓ ${r.san} is good.`));
  } else {
    card.append(el('h2', `${r.san}: ${r.label}`), el('div', 'What happened: ' + r.tags.join(', ') + '.'));
    const details = el('div'); details.hidden = true;
    details.append(el('div', 'How it gets punished: ' + r.punish.join(' ')));
    details.append(el('div', `Better: ${r.suggest.san} (${r.suggest.line.join(' ')})` + (r.suggest.p !== null ? `. A ${coachElo()} player finds it about ${Math.round(r.suggest.p * 100)}% of the time.` : '')));
    if (r.suggest.san !== r.bestSan) details.append(el('div', `The engine's top choice is ${r.bestSan}, which is harder to find.`, 'dim'));
    if (r.hard) details.append(el('div', 'This one is hard to see at your level, so don\u2019t worry much about it.', 'dim'));
    const row = el('div', '', 'row');
    row.append(button('Show better move', () => { details.hidden = false; }));
    if (getKey()) row.append(button('Explain it', e => { details.hidden = false; explain(e.target, card, r); }));
    card.append(row, details);
  }
  box.replaceChildren(card);
}

async function ask(btn, out, prompt) {
  btn.disabled = true; out.textContent = 'Thinking…';
  try { out.textContent = await complete(prompt); return true; }
  catch (e) { out.textContent = e.message; btn.disabled = false; return false; }
}
function explain(btn, card, r) {
  const out = el('p'); card.append(out);
  const pieces = new Chess(r.fen).board().flat().filter(Boolean).map(p => (p.color === 'w' ? 'White ' : 'Black ') + p.type.toUpperCase() + ' ' + p.square).join(', ');
  ask(btn, out, `You coach a chess player rated about ${$('elo').value}. ${r.fen.split(' ')[1] === 'w' ? 'White' : 'Black'} to move.
Position (FEN): ${r.fen}
Pieces: ${pieces}
The player played ${r.san} (${r.label}). Engine line after it: ${r.punish.join(' ')}.
A better move: ${r.suggest.san}. Engine line: ${r.suggest.line.join(' ')}.
Detected by code: ${r.tags.join(', ')}.
In at most 80 words of plain text, say why ${r.san} is a problem and what idea to remember. Use only these engine lines; do not calculate other variations. If the lines don't show a clear reason, say that you can't tell for sure.`);
}

async function newGame() {
  const id = ++turnId;
  game = new Chess(); history = [game.fen()]; me = $('colour').value; selected = null; practice = null;
  record = { id: 'bot-' + Date.now().toString(36), source: 'bot', date: new Date().toISOString().slice(0, 10), opening: '', mistakes: [] };
  pref('chess-coach-elo', $('elo').value);
  $('feedback').replaceChildren(); $('status').textContent = `${engineName} is judging. You play ${me === 'w' ? 'White' : 'Black'} against Maia ${$('elo').value}.`;
  busy = false; draw(); warnIfSeen();
  if (me === 'b') await botMove(id);
}
function takeBack() {
  if (!history[1]) return;
  turnId++;
  do { game.undo(); history.pop(); } while (history.length > 1 && game.turn() !== me);
  selected = null; busy = false; $('feedback').replaceChildren(); draw(); warnIfSeen();
}
function practise(m) {
  turnId++;
  practice = m; game = new Chess(m.fen); history = [m.fen]; me = game.turn(); selected = null; busy = false;
  show('play'); $('warn').hidden = true;
  $('feedback').replaceChildren(el('div', `Practice: you played ${m.san} here before. Find a better move.`, 'card'));
  draw();
}

// ---------- time controls ----------
const KINDS = ['rapid', 'blitz', 'bullet', 'daily'];           // fixed order, so each keeps its colour
const KIND_COLOUR = { rapid: 'var(--rapid)', blitz: 'var(--blitz)', bullet: 'var(--bullet)', daily: 'var(--daily)' };
const picked = id => [...$(id).querySelectorAll('input:checked')].map(i => i.value);
function choices(id, labels, chosen, onchange) {
  $(id).replaceChildren(...KINDS.map(k => {
    const box = el('input'), label = el('label', '', 'check');
    box.type = 'checkbox'; box.value = k; box.checked = chosen.includes(k); box.onchange = onchange;
    const swatch = el('span', '', 'swatch'); swatch.style.background = KIND_COLOUR[k];
    label.append(box, ...(id === 'show-kinds' ? [swatch] : []), labels(k));
    return label;
  }));
}
const savedKinds = key => { try { return JSON.parse(pref(key)); } catch { return null; } };

// ---------- importing games ----------
let stopping = false, workers = [], loaded = '';
const movetime = () => +$('quality').value;
// A game needs work if it is new, or if asked to redo it and it was checked for less time than chosen now.
const needs = id => !records[id] || ($('redo').checked && (records[id].ms || 100) < movetime() && records[id].source === 'chess.com');
const timeLeft = s => s < 90 ? 'about a minute' : s < 5400 ? `about ${Math.round(s / 60)} minutes` : `about ${(s / 3600).toFixed(1)} hours`;

async function analyseGames() {
  const games = splitPgn($('pgn').value.trim() || loaded);
  if (!games.length) return $('progress').textContent = 'No games found. Get new games, choose a PGN file or paste PGN text.';
  let name = $('name').value.trim().toLowerCase();
  if (!name) {
    const n = {};
    for (const g of games) for (const k of ['White', 'Black']) { const v = header(g, k); if (v) n[v] = (n[v] || 0) + 1; }
    const top = Object.entries(n).sort((a, b) => b[1] - a[1]);
    if (!top.length || (top[1] && top[0][1] === top[1][1])) return $('progress').textContent = 'Please enter your chess.com name.';
    name = top[0][0].toLowerCase(); $('name').value = top[0][0];
  }
  pref('chess-coach-name', $('name').value);
  if (!picked('analyse-kinds').length) return $('progress').textContent = 'Tick at least one kind of game to analyse.';
  const stamp = g => header(g, 'UTCDate') || header(g, 'Date');
  const chosen = games.filter(g => [header(g, 'White'), header(g, 'Black')].some(v => v.toLowerCase() === name) && !header(g, 'Variant') && picked('analyse-kinds').includes(kindOf(g)))
    .sort((a, b) => (stamp(b) + header(b, 'UTCTime')).localeCompare(stamp(a) + header(a, 'UTCTime'))).slice(0, $('count').value === 'all' ? undefined : +$('count').value);
  if (!chosen.length) return $('progress').textContent = `No standard ${picked('analyse-kinds').join(' or ')} games by that name.`;
  // Set the bot and the advice to the player's own rating, taken from their newest game.
  const rating = +header(chosen[0], header(chosen[0], 'White').toLowerCase() === name ? 'WhiteElo' : 'BlackElo');
  if (rating) { pref('chess-coach-rating', rating); $('elo').value = Math.min(1900, Math.max(1100, Math.round(rating / 100) * 100)); pref('chess-coach-elo', $('elo').value); }
  const queue = chosen.filter(g => needs(gameId(g))), total = queue.length, skipped = chosen.length - total;
  if (!total) return $('progress').textContent = 'These games are already analysed.';
  $('analyse').disabled = true; $('stop').hidden = false; stopping = false;
  const lanes = Math.min(+$('cores').value, total), job = { name, elo: coachElo(), movetime: movetime() };
  let done = 0, failed = 0, moves = 0, recovered = 0, problem = '', lock = null;
  const started = Date.now();
  const progress = () => {
    const left = done ? `, ${timeLeft((Date.now() - started) / 1000 / done * (total - done))} left` : '';
    $('progress').textContent = `${done} of ${total} games analysed, ${moves} moves checked, ${lanes} at once${left}` + (recovered ? `, engine restarted ${recovered}×` : '') + (problem ? `. Problem: ${problem}` : '');
  };
  $('progress').textContent = 'Starting the engines…';
  // Keep the screen on: a phone that sleeps stops the analysis.
  const keepAwake = () => document.visibilityState === 'visible' && navigator.wakeLock?.request('screen').then(l => { lock = l; }).catch(() => {});
  keepAwake(); document.addEventListener('visibilitychange', keepAwake);
  // A lane whose worker goes silent gets a new one. The game it was on is tried once more at the end.
  const retried = new Set();
  const lane = async i => {
    let brain = workers[i] = new Brain(), restarts = 0;
    while (!stopping) {
      try { await brain.call('start', { elo: job.elo }, null, 90000); } catch (e) { problem = e.message; return progress(); }
      progress();
      while (queue.length && !stopping && !brain.dead) {
        const pgn = queue.shift();
        try {
          const rec = await brain.call('analyse', { pgn, ...job }, n => {
            moves++; recovered += (n || 0) - restarts; restarts = n || 0;
            if (!stopping) progress();
          }, IDLE_MS);
          await save(gameId(pgn), rec); done++;
        } catch (e) {
          if (stopping) return;
          console.warn(e); problem = e.message;
          if (!brain.dead) failed++;
          else if (retried.has(pgn)) failed++;
          else { retried.add(pgn); queue.push(pgn); recovered++; }
        }
        progress();
      }
      if (!brain.dead || stopping) return;
      brain = workers[i] = new Brain(); restarts = 0;
    }
  };
  try {
    workers = [];
    await Promise.all(Array.from({ length: lanes }, (_, i) => lane(i)));
  } finally {
    workers.forEach(w => w.close()); workers = [];
    document.removeEventListener('visibilitychange', keepAwake); lock?.release();
    $('analyse').disabled = false; $('stop').hidden = true;
  }
  const unfinished = total - done - failed;
  $('progress').textContent = `${stopping ? 'Stopped' : 'Done'}: ${done} games analysed` + (skipped ? `, ${skipped} already were` : '') + (failed ? `, ${failed} could not be read` : '') +
    (unfinished && !stopping ? `. ${unfinished} were not finished (${problem}); try fewer games at once` : '') + '. See Weak spots.';
  navigator.storage?.persist?.();
  if (!stopping && done && allMistakes().length) { show('spots'); $('advise')?.click(); }
}

// ---------- download from chess.com ----------
async function chessCom(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(res.status === 404 ? 'chess.com has no such player' : 'chess.com answered ' + res.status);
  return res;
}
async function download() {
  const user = $('user').value.trim().toLowerCase(), note = $('progress');
  if (!/^[a-z0-9_-]+$/.test(user)) return note.textContent = 'Enter your chess.com username.';
  $('download').disabled = true;
  try {
    note.textContent = 'Looking up your games…';
    const base = `https://api.chess.com/pub/player/${user}/games/`;
    let months = (await (await chessCom(base + 'archives')).json()).archives.filter(u => u.startsWith('https://api.chess.com/pub/player/'));
    const kinds = picked('analyse-kinds');
    if (!kinds.length) return note.textContent = 'Tick at least one kind of game to analyse.';
    // Skip months already analysed for every ticked kind. A kind with nothing analysed yet needs the whole history.
    const done = Math.min(...kinds.map(k => Math.max(0, ...rated().filter(g => g.tc === k).map(g => g.t))));
    if (done && !$('redo').checked) { const from = day(done).slice(0, 7).replace('-', '/'); months = months.filter(u => u.slice(-7) >= from); }
    const parts = [];
    for (let i = 0; i < months.length; i++) {
      note.textContent = `Downloading month ${i + 1} of ${months.length}…`;
      parts.push(await (await chessCom(months[i] + '/pgn')).text());
    }
    const games = splitPgn(parts.join('\n\n')).filter(g => needs(gameId(g)) && kinds.includes(kindOf(g)));
    loaded = games.join('\n\n'); $('pgn').value = ''; $('name').value = user; pref('chess-coach-name', user);
    note.textContent = games.length ? `${games.length} games downloaded. Tap Analyse.` : 'No games left to analyse.';
  } catch (e) { note.textContent = 'Could not download: ' + e.message; }
  finally { $('download').disabled = false; }
}

// ---------- report ----------
function table(head, rows) {
  const t = el('table'), h = el('tr');
  head.forEach(x => h.append(el('th', x))); t.append(h);
  rows.forEach(r => { const tr = el('tr'); r.forEach(x => tr.append(el('td', String(x)))); t.append(tr); });
  return t;
}
function card(title, ...content) { const c = el('div', '', 'card'); c.append(el('h2', title), ...content); return c; }
const count = list => Object.entries(list.reduce((n, k) => (n[k] = (n[k] || 0) + 1, n), {})).sort((a, b) => b[1] - a[1]);

const day = t => new Date(t * 1000).toISOString().slice(0, 10);
const rated = () => Object.values(records).filter(g => g.source === 'chess.com' && g.t && g.rating);

// ---------- rating chart and period choice ----------
function fillFilters() {
  const games = rated();
  $('rating').hidden = !games.length;
  if (!games.length) return;
  const n = Object.fromEntries(count(games.map(g => g.tc)));
  let chosen = $('show-kinds').childElementCount ? picked('show-kinds') : savedKinds('chess-coach-show') || [count(games.map(g => g.tc))[0][0]];
  choices('show-kinds', k => `${k} (${n[k] || 0})`, chosen, () => { pref('chess-coach-show', JSON.stringify(picked('show-kinds'))); setRange(0); report(); });
  if (!$('from').value) setRange(0);
}
const shown = () => rated().filter(g => picked('show-kinds').includes(g.tc));
function setRange(months) {
  const list = shown().map(g => g.t).sort((a, b) => a - b);
  if (!list.length) return;
  const last = list.at(-1);
  $('from').value = day(months ? Math.max(list[0], last - months * 30.44 * 86400) : list[0]);
  $('to').value = day(last);
}
const inRange = g => day(g.t) >= $('from').value && day(g.t) <= $('to').value;
function selection() {
  return rated().length ? shown().filter(inRange) : Object.values(records);
}
function chart() {
  const list = shown().sort((a, b) => a.t - b.t);
  $('ratingtable').replaceChildren();
  if (!list.length) return $('chart').replaceChildren();
  // One line per time control: each has its own rating.
  const series = KINDS.map(k => [k, list.filter(g => g.tc === k)]).filter(([, games]) => games.length);
  const W = Math.max(320, $('chart').clientWidth || 900), H = 260, L = 44, R = 10, T = 10, B = 24;
  const t0 = list[0].t, t1 = Math.max(list.at(-1).t, t0 + 1);
  const lo = Math.floor(Math.min(...list.map(g => g.rating)) / 100) * 100, hi = Math.ceil((Math.max(...list.map(g => g.rating)) + 1) / 100) * 100;
  const x = t => L + (W - L - R) * (t - t0) / (t1 - t0), y = v => T + (H - T - B) * (hi - v) / (hi - lo);
  const NS = 'http://www.w3.org/2000/svg';
  const node = (tag, attrs, text) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (text !== undefined) e.textContent = text; return e; };
  const svg = node('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Rating over time' });
  const step = (hi - lo) > 600 ? 200 : 100;
  for (let v = lo; v <= hi; v += step) svg.append(node('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), stroke: 'var(--line)' }), node('text', { x: L - 6, y: y(v) + 4, 'text-anchor': 'end' }, v));
  const y0 = new Date(t0 * 1000).getUTCFullYear(), y1 = new Date(t1 * 1000).getUTCFullYear();
  for (let yr = y0 + 1; yr <= y1; yr += W < 500 && y1 - y0 > 5 ? 2 : 1) { const t = Date.UTC(yr, 0, 1) / 1000; svg.append(node('text', { x: Math.min(x(t), W - R - 14), y: H - 6, 'text-anchor': 'middle' }, yr)); }
  const band = node('rect', { y: T, height: H - T - B, fill: 'var(--series)', 'fill-opacity': 0.1 });
  const place = (a, b) => { band.setAttribute('x', Math.min(a, b)); band.setAttribute('width', Math.max(2, Math.abs(b - a))); };
  const clamp = t => Math.min(t1, Math.max(t0, t));
  place(x(clamp(Date.parse($('from').value) / 1000 || t0)), x(clamp((Date.parse($('to').value) / 1000 || t1) + 86400)));
  svg.append(band);
  for (const [k, games] of series) {
    const path = games.map((g, i) => (i ? 'L' : 'M') + x(g.t).toFixed(1) + ' ' + y(g.rating).toFixed(1)).join('');
    svg.append(node('path', { d: path, fill: 'none', stroke: KIND_COLOUR[k], 'stroke-width': 2, 'stroke-linejoin': 'round' }));
  }
  const cross = node('line', { y1: T, y2: H - B, stroke: 'var(--dim)', visibility: 'hidden' });
  const dot = node('circle', { r: 4, stroke: 'var(--card)', 'stroke-width': 2, visibility: 'hidden' });
  svg.append(cross, dot);
  const px = e => { const r = svg.getBoundingClientRect(); return Math.min(W - R, Math.max(L, (e.clientX - r.left) * W / r.width)); };
  const py = e => { const r = svg.getBoundingClientRect(); return (e.clientY - r.top) * H / r.height; };
  const at = p => t0 + (p - L) / (W - L - R) * (t1 - t0);
  let from = null;
  svg.onpointerdown = e => { from = px(e); svg.setPointerCapture(e.pointerId); };
  svg.onpointermove = e => {
    const p = px(e), t = at(p), v = py(e);
    // the nearest game of each line, then the line closest to the pointer
    const g = series.map(([, games]) => games.reduce((a, b) => Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a))
      .reduce((a, b) => Math.hypot(x(b.t) - p, y(b.rating) - v) < Math.hypot(x(a.t) - p, y(a.rating) - v) ? b : a);
    cross.setAttribute('x1', x(g.t)); cross.setAttribute('x2', x(g.t)); cross.setAttribute('visibility', 'visible');
    dot.setAttribute('cx', x(g.t)); dot.setAttribute('cy', y(g.rating)); dot.setAttribute('fill', KIND_COLOUR[g.tc]); dot.setAttribute('visibility', 'visible');
    $('hover').textContent = `${day(g.t)}: ${g.tc} rating ${g.rating} (${g.result})`;
    if (from !== null) place(from, p);
  };
  svg.onpointerup = e => {
    if (from === null) return;
    const p = px(e), a = Math.min(from, p), b = Math.max(from, p); from = null;
    if (b - a < 5) return chart();
    $('from').value = day(at(a)); $('to').value = day(at(b)); report();
  };
  $('chart').replaceChildren(svg);
  const months = {};
  for (const g of list) { const m = months[day(g.t).slice(0, 7)] ||= { n: 0 }; m.n++; m[g.tc] = g.rating; }
  $('ratingtable').replaceChildren(table(['Month', 'Games', ...series.map(([k]) => k)], Object.entries(months).reverse().map(([month, m]) => [month, m.n, ...series.map(([k]) => m[k] ?? '')])));
}

// ---------- feedback ----------
function feedbackPrompt(games, all, openings) {
  const imported = games.filter(g => g.source === 'chess.com').sort((a, b) => (a.t || 0) - (b.t || 0));
  const moves = list => list.reduce((s, g) => s + (g.checked || 0), 0);
  const rate = list => moves(list) ? +(100 * list.reduce((s, g) => s + g.mistakes.length, 0) / moves(list)).toFixed(1) : null;
  const ratings = list => Object.fromEntries(KINDS.map(k => [k, list.filter(g => g.tc === k && g.rating)]).filter(([, l]) => l.length).map(([k, l]) => [k, { start: l[0].rating, end: l.at(-1).rating }]));
  const third = Math.ceil(imported.length / 3);
  const periods = third >= 5 ? [0, 1, 2].map(i => imported.slice(i * third, (i + 1) * third)).filter(p => p.length).map(p => ({
    from: p[0].date, to: p.at(-1).date, games: p.length, ratingsByTimeControl: ratings(p), mistakesPer100Moves: rate(p),
    commonTypes: Object.fromEntries(count(p.flatMap(g => g.mistakes.flatMap(m => m.tags))).slice(0, 4)) })) : [];
  const stats = {
    games: games.length,
    timeControls: Object.fromEntries(count(imported.map(g => g.tc))),
    results: Object.fromEntries(count(imported.map(g => g.result))),
    mistakesPer100Moves: rate(imported),
    mistakesPer100MovesAsWhite: rate(imported.filter(g => g.colour === 'w')),
    mistakesPer100MovesAsBlack: rate(imported.filter(g => g.colour === 'b')),
    periodsOldestFirst: periods,
    totalMistakes: all.length,
    typeByPhase: Object.fromEntries(count(all.flatMap(m => m.tags.map(t => m.phase + ': ' + t)))),
    madeWhileClearlyWinning: all.filter(m => m.winning).length,
    madeInTimeTrouble: all.filter(m => m.lowClock).length,
    openings: openings.map(([name, o]) => ({ name, games: o.n, lost: o.lost, mistakesPerGame: +(o.m / o.n).toFixed(1) })),
  };
  const examples = count(all.flatMap(m => m.tags)).slice(0, 4).flatMap(([tag]) =>
    all.filter(m => m.tags.includes(tag)).sort((a, b) => b.loss - a.loss).slice(0, 3)
      .map(m => ({ type: tag, fen: m.fen, played: m.san, punishedBy: m.punish, better: m.line })));
  const newest = imported.at(-1)?.rating || pref('chess-coach-rating') || $('elo').value;
  return `You are a chess coach writing feedback for one player, rated about ${newest} at the end of the chosen period, from an engine analysis of their own games.
Statistics: ${JSON.stringify(stats)}
Example positions (engine lines, not to be extended): ${JSON.stringify(examples)}
Write at most 300 words of plain text, no markdown. Cover: the two or three habits that cost this player most, each backed by a number and one of their own examples; how this changed over the periods; anything specific about openings, colour, phase, time or winning positions that the numbers really show; and a practice plan for the next week. Do not calculate chess variations yourself. Where there are too few games to support a claim, say so.`;
}

function report() {
  fillFilters();
  if (rated().length) chart();
  if (rated().length && !picked('show-kinds').length) return $('report').replaceChildren(el('p', 'Tick at least one kind of game above.'));
  const box = $('report'), games = selection(), all = games.flatMap(g => g.mistakes || []);
  if (!all.length) return box.replaceChildren(el('p', Object.keys(records).length ? 'No mistakes in this selection.' : 'Nothing yet. Play a game or analyse your chess.com games first.'));
  const openings = {};
  for (const g of games.filter(g => g.source === 'chess.com' && g.opening)) {
    const o = openings[g.opening] ||= { n: 0, lost: 0, m: 0 };
    o.n++; o.lost += g.result === 'loss'; o.m += g.mistakes.length;
  }
  const tags = count(all.flatMap(m => m.tags)), phases = count(all.map(m => m.phase)), low = all.filter(m => m.lowClock).length;
  const summary = [card(`${all.length} mistakes and blunders in ${games.length} games`,
    table(['What goes wrong', 'Times'], tags), table(['When', 'Times'], phases))];
  if (low) summary.push(card('Time trouble', el('div', `${low} of them happened with less than 10% of your time left.`)));
  const rows = Object.entries(openings).filter(([, o]) => o.n > 1).sort((a, b) => b[1].n - a[1].n).slice(0, 8);
  if (rows.length) summary.push(card('Your most played openings', table(['Opening', 'Games', 'Lost', 'Mistakes per game'], rows.map(([k, o]) => [k, o.n, o.lost, (o.m / o.n).toFixed(1)]))));
  if (getKey()) {
    const out = el('p'); out.style.whiteSpace = 'pre-wrap';
    const chosen = rated().length ? `${picked('show-kinds').join(' and ')} games from ${$('from').value} to ${$('to').value}` : 'your games';
    const current = report_ && report_.chosen === chosen;
    if (report_) out.textContent = `${report_.text}\n\n(Written ${report_.date} about ${report_.chosen || 'your games'}.)`;
    const btn = button(current ? 'Update my feedback' : 'Write feedback for this selection', async () => {
      if (!await ask(btn, out, feedbackPrompt(games, all, rows))) return;
      btn.disabled = false;
      await saveReport({ text: out.textContent, chosen, date: new Date().toISOString().slice(0, 10) });
    });
    btn.id = 'advise';
    summary.unshift(card('Your feedback', btn, out));
  } else {
    const out = el('p', report_ ? `${report_.text}\n\n(Written ${report_.date} about ${report_.chosen || 'your games'}.)` : 'Add a Groq or Gemini key under Settings to get written feedback.');
    out.style.whiteSpace = 'pre-wrap';
    summary.unshift(card('Your feedback', out));
  }
  const worst = el('div');
  for (const m of [...all].sort((a, b) => b.loss - a.loss).slice(0, 10)) {
    const row = el('div', '', 'row');
    row.append(button('Practise', () => practise(m)), el('span', `${m.phase}: you played ${m.san} (${m.tags.join(', ')})`));
    worst.append(row);
  }
  summary.push(card('Your biggest mistakes', worst));
  box.replaceChildren(...summary);
}

function show(tab) {
  for (const b of document.querySelectorAll('[data-tab]')) b.classList.toggle('on', b.dataset.tab === tab);
  for (const s of ['play', 'games', 'spots', 'settings']) $(s).hidden = s !== tab;
  if (tab === 'spots') report();
}

// ---------- start ----------
for (let e = 1100; e <= 1900; e += 100) $('elo').append(new Option('Maia ' + e, e));
$('elo').value = pref('chess-coach-elo') || 1300;
$('name').value = pref('chess-coach-name') || '';
document.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => show(b.dataset.tab));
choices('analyse-kinds', k => k, savedKinds('chess-coach-analyse') || KINDS, () => pref('chess-coach-analyse', JSON.stringify(picked('analyse-kinds'))));
$('from').onchange = report; $('to').onchange = report;
document.querySelectorAll('[data-months]').forEach(b => b.onclick = () => { setRange(+b.dataset.months); report(); });
$('new').onclick = newGame; $('colour').onchange = newGame; $('elo').onchange = newGame;
$('undo').onclick = takeBack;
$('analyse').onclick = () => analyseGames().catch(e => { $('progress').textContent = 'Something went wrong: ' + e.message; });
$('stop').onclick = () => { stopping = true; workers.forEach(w => w.close()); };
$('file').onchange = async e => { const f = e.target.files[0]; if (f) { loaded = await f.text(); $('pgn').value = ''; $('progress').textContent = `${splitPgn(loaded).length} games loaded. Tap Analyse.`; } };
// Analysis can use all cores but one, so the computer stays usable; phones start with two to limit heat.
const cores = navigator.hardwareConcurrency || 2;
for (let n = 1; n <= cores; n++) $('cores').append(new Option(n, n));
$('cores').value = Math.min(cores, +pref('chess-coach-cores') || (matchMedia('(pointer:coarse)').matches ? 2 : Math.max(1, cores - 1)));
$('cores').onchange = () => pref('chess-coach-cores', $('cores').value);
$('theme').value = pref('chess-coach-theme') || 'auto';
$('theme').onchange = () => { pref('chess-coach-theme', $('theme').value); window.applyTheme(); };
$('quality').value = pref('chess-coach-quality') || '300';
$('quality').onchange = () => pref('chess-coach-quality', $('quality').value);
draw();
$('download').onclick = download;
$('user').value = pref('chess-coach-name') || '';
function showProvider() {
  const p = PROVIDERS[getProvider()];
  $('provider').value = getProvider(); $('key').value = getKey(); $('keylabel').textContent = p.name + ' key';
  $('keylink').href = p.keyPage; $('keylink').textContent = p.keyPage.slice(8);
  $('geminiterms').hidden = getProvider() !== 'gemini'; $('keynote').textContent = '';
}
$('provider').onchange = () => { setProvider($('provider').value); showProvider(); };
$('savekey').onclick = () => { setKey(getProvider(), $('key').value.trim()); $('keynote').textContent = getKey() ? 'Saved on this device.' : 'Key removed.'; };
showProvider();
$('export').onclick = exportData;
$('import').onchange = e => { const f = e.target.files[0]; if (f) importData(f); e.target.value = ''; };
addEventListener('beforeinstallprompt', e => {
  e.preventDefault(); $('install').hidden = false;
  $('install').onclick = () => { e.prompt(); $('install').hidden = true; };
});
navigator.serviceWorker?.register('sw.js').catch(e => console.warn(e));
(async () => {
  try {
    [engineName] = await Promise.all([live.call('start', { elo: +$('elo').value }), loadRecords()]);
    await newGame();
  } catch (e) { console.error(e); $('status').textContent = 'Could not start: ' + e.message; }
})();
