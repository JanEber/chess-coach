// Judges one move with Stockfish and picks a lesson that fits the player's level.
import { Chess } from './chess.js';
import { predict } from './maia.js';

const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };
export const winChance = l => l.mate !== undefined ? (l.mate > 0 ? 1 : 0) : 1 / (1 + Math.exp(-0.00368208 * l.cp));
export const move = (game, uci) => game.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
export const uciOf = m => m.from + m.to + (m.promotion || '');
export const sanLine = (fen, pv, n = 6) => {
  const g = new Chess(fen), out = [];
  for (const u of pv.slice(0, n)) { try { out.push(move(g, u).san); } catch { break; } }
  return out;
};
export const label = loss => loss >= 0.2 ? 'blunder' : loss >= 0.1 ? 'mistake' : loss >= 0.05 ? 'inaccuracy' : null;

function material(game, colour) {
  let s = 0;
  for (const row of game.board()) for (const p of row) if (p && p.type !== 'k') s += (p.color === colour ? 1 : -1) * VALUE[p.type];
  return s;
}
// Material change for the mover after up to six plies, stopping once the exchanges are over.
function swing(fen, pv) {
  const g = new Chess(fen), me = g.turn(), start = material(g, me);
  let i = 0;
  for (; i < pv.length; i++) {
    let next; const peek = new Chess(g.fen());
    try { next = move(peek, pv[i]); } catch { break; }
    if (i >= 4 && !next.captured) break;
    if (i >= 10) break;
    move(g, pv[i]);
  }
  return material(g, me) - start;
}
function findTags(fen, played, best) {
  const tags = [], g = new Chess(fen), me = g.turn();
  move(g, played.pv[0]);
  if (played.mate < 0) tags.push('allowed a mate');
  if (best.mate > 0 && !(played.mate > 0)) tags.push('missed a mate');
  if (played.pv[1]) {
    const after = new Chess(g.fen()), reply = move(after, played.pv[1]);
    const targets = after.board().flat().filter(p => p && p.color === me && VALUE[p.type] > VALUE[reply.piece]
      && after.attackers(p.square, reply.color).includes(reply.to));
    const lost = swing(fen, played.pv), gained = swing(fen, best.pv);
    if (targets.length >= 2) tags.push('walked into a fork');
    else if (lost <= -2 && reply.captured) tags.push('left a piece hanging');
    else if (lost <= -2) tags.push('lost material to a tactic');
    if (gained >= 2 && gained - lost >= 2 && lost > -2) tags.push('missed winning material');
  }
  return tags.length ? tags : ['weaker plan or position'];
}
export function phaseOf(fen) {
  const [board, , , , , num] = fen.split(' ');
  const pieces = [...board].reduce((s, c) => s + ({ n: 3, b: 3, r: 5, q: 9 }[c.toLowerCase()] || 0), 0);
  return pieces <= 26 ? 'endgame' : +num <= 10 ? 'opening' : 'middlegame';
}

export async function judge({ engine, net, map, history, uci, elo, movetime = 500 }) {
  const fen = history[history.length - 1];
  const lines = await engine.analyze(fen, { movetime, multipv: 3 });
  const played = lines.find(l => l.pv[0] === uci) || (await engine.analyze(fen, { movetime, searchmoves: [uci] }))[0];
  const best = lines[0];
  if (!best || !played) return null;
  const loss = Math.max(0, winChance(best) - winChance(played));
  const san = sanLine(fen, [uci])[0];
  const result = { fen, uci, san, loss, label: label(loss), phase: phaseOf(fen), winning: winChance(best) >= 0.75 };
  if (!result.label) return result;

  result.tags = findTags(fen, played, best);
  result.punish = sanLine(fen, played.pv);
  result.bestSan = sanLine(fen, best.pv, 1)[0];
  result.bestLine = sanLine(fen, best.pv);
  result.suggest = { uci: best.pv[0], san: result.bestSan, line: result.bestLine, p: null };
  if (net) {
    const human = predict(net, map, history);
    result.bestP = human.find(h => h.uci === best.pv[0])?.p ?? 0;
    result.suggest.p = result.bestP;
    const candidates = human.slice(0, 4).map(h => h.uci).filter(u => u !== uci);
    if (candidates.length) {
      const checked = await engine.analyze(fen, { movetime: movetime * 2, multipv: candidates.length, searchmoves: candidates });
      for (const h of human) {
        const l = checked.find(c => c.pv[0] === h.uci);
        if (l && winChance(best) - winChance(l) <= 0.05) {
          if (h.p > result.bestP) result.suggest = { uci: h.uci, san: sanLine(fen, [h.uci])[0], line: sanLine(fen, l.pv), p: h.p };
          break;
        }
      }
    }
  }
  result.hard = result.suggest.p !== null && result.suggest.p < 0.05;
  return result;
}
