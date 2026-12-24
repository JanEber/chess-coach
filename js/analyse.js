// Turns one PGN game into the record the app stores: the player's mistakes in it.
import { Chess } from './chess.js';
import { judge, uciOf } from './coach.js';
import { header, kindOf } from './pgn.js';

export const toMistake = r => ({ winning: r.winning, fen: r.fen, san: r.san, label: r.label, loss: +r.loss.toFixed(3), phase: r.phase, tags: r.tags, best: r.suggest.san, punish: r.punish.join(' '), line: r.suggest.line.join(' ') });

export async function analyseOne({ pgn, name, engine, net, map, elo, movetime, onMove }) {
  const g = new Chess(); g.loadPgn(pgn);
  const clocks = {};
  for (const c of g.getComments()) { const m = c.comment.match(/%clk (\d+):(\d+):([\d.]+)/); if (m) clocks[c.fen] = +m[1] * 3600 + +m[2] * 60 + +m[3]; }
  const colour = header(pgn, 'White').toLowerCase() === name ? 'w' : 'b';
  const result = header(pgn, 'Result'), base = parseInt(header(pgn, 'TimeControl'));
  const opening = (header(pgn, 'ECOUrl').split('/').pop() || header(pgn, 'ECO')).replace(/-/g, ' ').replace(/ \d.*$/, '');
  const moves = g.history({ verbose: true });
  const fens = moves.length ? [moves[0].before, ...moves.map(m => m.after)] : [];
  const tc = kindOf(pgn);
  const t = Date.parse((header(pgn, 'UTCDate') || header(pgn, 'Date')).replace(/\./g, '-') + 'T' + (header(pgn, 'UTCTime') || '12:00:00') + 'Z') / 1000 || 0;
  const rec = { source: 'chess.com', t, tc, rating: +header(pgn, colour === 'w' ? 'WhiteElo' : 'BlackElo') || null, date: header(pgn, 'Date'), colour, opening, result: result === '1/2-1/2' ? 'draw' : (result === '1-0') === (colour === 'w') ? 'win' : 'loss', mistakes: [], checked: 0, ms: movetime };
  for (let i = 0; i < moves.length; i++) {
    if (moves[i].color !== colour) continue;
    const r = await judge({ engine, net, map, history: fens.slice(0, i + 1), uci: uciOf(moves[i]), elo, movetime });
    if (!r) continue;
    rec.checked++;
    onMove?.();
    if (r.label && r.label !== 'inaccuracy') {
      const m = toMistake(r), clock = clocks[moves[i].after];
      m.lowClock = clock !== undefined && base > 0 && clock < Math.max(10, base * 0.1);
      rec.mistakes.push(m);
    }
  }
  return rec;
}

