// Runs the Maia-1 networks (lc0 format, 6 blocks x 64 filters) in plain JavaScript.
// Weights: github.com/CSSLab/maia-chess (GPL-3.0).
import { Chess } from './chess.js';

function* fields(b) {
  let i = 0;
  const varint = () => { let s = 0, r = 0, c; do { c = b[i++]; r += (c & 127) * 2 ** s; s += 7; } while (c > 127); return r; };
  while (i < b.length) {
    const t = varint(), f = Math.floor(t / 8), w = t & 7;
    let v;
    if (w === 0) v = varint();
    else if (w === 1) { v = b.subarray(i, i += 8); }
    else if (w === 2) { const n = varint(); v = b.subarray(i, i += n); }
    else { v = b.subarray(i, i += 4); }
    yield [f, w, v];
  }
}
const msg = b => { const m = {}; for (const [f, , v] of fields(b)) (m[f] ||= []).push(v); return m; };
const f32 = v => new DataView(v.buffer, v.byteOffset, 4).getFloat32(0, true);
function layer(bytes) {
  if (!bytes) return null;
  const m = msg(bytes[0]), lo = f32(m[1][0]), hi = f32(m[2][0]), p = m[3][0];
  const out = new Float32Array(p.length / 2), k = (hi - lo) / 65535;
  for (let i = 0; i < out.length; i++) out[i] = lo + (p[2 * i] | (p[2 * i + 1] << 8)) * k;
  return out;
}
function convBlock(bytes) {
  const m = msg(bytes[0]);
  return { w: layer(m[1]), b: layer(m[2]), mean: layer(m[3]), std: layer(m[4]), g: layer(m[5]), beta: layer(m[6]) };
}

// x: Float32Array(inC*64). Kernel 1 or 3, "same" padding.
function conv(x, c, outC, k) {
  const inC = x.length / 64, y = new Float32Array(outC * 64), r = (k - 1) / 2, w = c.w;
  for (let i = 0; i < inC; i++) {
    const ib = i * 64;
    for (let s = 0; s < 64; s++) {
      const v = x[ib + s];
      if (v === 0) continue;
      const rank = s >> 3, file = s & 7;
      for (let dr = -r; dr <= r; dr++) {
        const orank = rank - dr; if (orank < 0 || orank > 7) continue;
        for (let df = -r; df <= r; df++) {
          const ofile = file - df; if (ofile < 0 || ofile > 7) continue;
          const os = orank * 8 + ofile, off = i * k * k + (dr + r) * k + (df + r), stride = inC * k * k;
          for (let o = 0; o < outC; o++) y[o * 64 + os] += v * w[o * stride + off];
        }
      }
    }
  }
  for (let o = 0; o < outC; o++) {
    const g = c.g ? c.g[o] : 1, beta = c.beta ? c.beta[o] : 0, b = c.b ? c.b[o] : 0;
    for (let s = 0; s < 64; s++) {
      let v = y[o * 64 + s] + b;
      if (c.mean) v = (v - c.mean[o]) / Math.sqrt(c.std[o] + 1e-5) * g + beta;
      y[o * 64 + s] = v;
    }
  }
  return y;
}
const relu = a => { for (let i = 0; i < a.length; i++) if (a[i] < 0) a[i] = 0; return a; };
function dense(x, w, b) {
  const y = new Float32Array(b.length);
  for (let o = 0; o < b.length; o++) { let s = b[o]; for (let i = 0; i < x.length; i++) s += w[o * x.length + i] * x[i]; y[o] = s; }
  return y;
}

export async function loadWeights(gzipBytes) {
  const stream = new Blob([gzipBytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  const raw = new Uint8Array(await new Response(stream).arrayBuffer());
  const w = msg(msg(raw)[10][0]);
  return {
    input: convBlock(w[1]),
    blocks: w[2].map(bytes => {
      const m = msg(bytes), se = msg(m[3][0]);
      return { c1: convBlock(m[1]), c2: convBlock(m[2]), w1: layer(se[1]), b1: layer(se[2]), w2: layer(se[3]), b2: layer(se[4]) };
    }),
    policy1: convBlock(w[11]), policy: convBlock(w[3]),
    value: convBlock(w[6]), v1w: layer(w[7]), v1b: layer(w[8]), v2w: layer(w[9]), v2b: layer(w[10]),
  };
}

// fens: oldest first, last one is the position to move in.
export function encode(fens) {
  const planes = new Float32Array(112 * 64);
  const [, turn, castling, , half] = fens[fens.length - 1].split(' ');
  const black = turn === 'b';
  const keys = fens.map(f => f.split(' ').slice(0, 4).join(' '));
  for (let h = 0; h < 8 && h < fens.length; h++) {
    const idx = fens.length - 1 - h;
    const rows = fens[idx].split(' ')[0].split('/');
    rows.forEach((row, r) => {
      let file = 0;
      for (const ch of row) {
        if (ch >= '1' && ch <= '8') { file += +ch; continue; }
        const white = ch === ch.toUpperCase();
        const rank = black ? r : 7 - r;
        const ours = white !== black;
        planes[(h * 13 + (ours ? 0 : 6) + 'pnbrqk'.indexOf(ch.toLowerCase())) * 64 + rank * 8 + file] = 1;
        file++;
      }
    });
    if (keys.indexOf(keys[idx]) < idx) planes.fill(1, (h * 13 + 12) * 64, (h * 13 + 13) * 64);
  }
  const fill = (p, v) => planes.fill(v, p * 64, (p + 1) * 64);
  const [ok, oq, tk, tq] = black ? ['k', 'q', 'K', 'Q'] : ['K', 'Q', 'k', 'q'];
  if (castling.includes(oq)) fill(104, 1);
  if (castling.includes(ok)) fill(105, 1);
  if (castling.includes(tq)) fill(106, 1);
  if (castling.includes(tk)) fill(107, 1);
  if (black) fill(108, 1);
  fill(109, (+half || 0) / 99);
  fill(111, 1);
  return planes;
}

// Returns [{uci, p}] over legal moves, most likely first.
export function predict(net, map, fens) {
  let x = relu(conv(encode(fens), net.input, 64, 3));
  for (const b of net.blocks) {
    const y = conv(relu(conv(x, b.c1, 64, 3)), b.c2, 64, 3);
    const pooled = new Float32Array(64);
    for (let c = 0; c < 64; c++) { let s = 0; for (let q = 0; q < 64; q++) s += y[c * 64 + q]; pooled[c] = s / 64; }
    const se = dense(relu(dense(pooled, b.w1, b.b1)), b.w2, b.b2);
    for (let c = 0; c < 64; c++) {
      const g = 1 / (1 + Math.exp(-se[c])), beta = se[c + 64];
      for (let q = 0; q < 64; q++) x[c * 64 + q] += g * y[c * 64 + q] + beta;
    }
    relu(x);
  }
  const logits = conv(relu(conv(x, net.policy1, 64, 3)), net.policy, 80, 3);
  const fen = fens[fens.length - 1], black = fen.split(' ')[1] === 'b';
  const flip = sq => black ? sq[0] + (9 - +sq[1]) : sq;
  const index = new Map(map.moves.map((m, i) => [m, map.plane[i]]));
  const out = [];
  for (const m of new Chess(fen).moves({ verbose: true })) {
    let from = flip(m.from), to = flip(m.to);
    if (m.flags.includes('k')) to = 'h' + from[1];
    if (m.flags.includes('q')) to = 'a' + from[1];
    const promo = m.promotion && m.promotion !== 'n' ? m.promotion : '';
    out.push({ uci: m.from + m.to + (m.promotion || ''), logit: logits[index.get(from + to + promo)] });
  }
  const top = Math.max(...out.map(o => o.logit));
  let sum = 0;
  for (const o of out) sum += (o.p = Math.exp(o.logit - top));
  return out.map(o => ({ uci: o.uci, p: o.p / sum })).sort((a, b) => b.p - a.p);
}
