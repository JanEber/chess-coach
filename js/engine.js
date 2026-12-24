// Stockfish in a Web Worker: the WebAssembly build, or the slower asm.js build if WebAssembly is blocked.
export class Engine {
  async start() {
    for (const [url, name] of [['engine/stockfish.js', 'Stockfish 19'], ['engine/stockfish-asm.js', 'Stockfish 19 (slow mode)']]) {
      try { await this.boot(url); this.name = name; return name; } catch (e) { this.worker?.terminate(); }
    }
    throw new Error('Stockfish could not start here');
  }
  boot(url) {
    return new Promise((resolve, reject) => {
      const w = this.worker = new Worker(url);
      const timer = setTimeout(() => reject(new Error('timeout')), 20000);
      w.onerror = e => { clearTimeout(timer); reject(e); };
      w.onmessage = e => {
        if (e.data === 'uciok') w.postMessage('isready');
        if (e.data === 'readyok') { clearTimeout(timer); resolve(); }
      };
      w.postMessage('uci');
    });
  }
  // Returns [{cp, mate, pv}] best first, scored for the side to move.
  analyze(fen, opts = {}) {
    const run = () => new Promise(resolve => {
      const { movetime = 400, multipv = 1, searchmoves } = opts, lines = [];
      this.worker.onmessage = e => {
        const s = String(e.data);
        if (s.startsWith('bestmove')) return resolve(lines.filter(Boolean));
        const m = s.match(/^info .*?multipv (\d+) score (cp|mate) (-?\d+)(?! (?:lower|upper)bound).*? pv (.+)$/);
        if (m) lines[m[1] - 1] = { [m[2]]: +m[3], pv: m[4].split(' ') };
      };
      this.worker.postMessage('setoption name MultiPV value ' + multipv);
      this.worker.postMessage('position fen ' + fen);
      this.worker.postMessage('go movetime ' + movetime + (searchmoves ? ' searchmoves ' + searchmoves.join(' ') : ''));
    });
    const p = (this.queue || Promise.resolve()).then(run);
    this.queue = p.catch(() => {});
    return p;
  }
}
