// Stockfish (WebAssembly) in its own Web Worker.
export class Engine {
  start() {
    return new Promise((resolve, reject) => {
      const w = this.worker = new Worker(new URL('../engine/stockfish.js', import.meta.url));
      const fail = message => { clearTimeout(timer); w.terminate(); reject(new Error(message)); };
      const timer = setTimeout(() => fail('Stockfish did not start'), 60000);
      w.onerror = () => fail('Stockfish could not start here');
      w.onmessage = e => {
        if (e.data === 'uciok') w.postMessage('isready');
        if (e.data === 'readyok') { clearTimeout(timer); this.name = 'Stockfish 19'; resolve(this); }
      };
      w.postMessage('uci');
    });
  }
  restarts = 0;
  // Returns [{cp, mate, pv}] best first, scored for the side to move.
  // An engine that goes silent or crashes is replaced and asked again; if that fails too, the answer is empty.
  analyze(fen, opts = {}) {
    const attempt = async () => {
      for (let tries = 0; tries < 2; tries++) {
        try { return await this.search(fen, opts); }
        catch (e) {
          console.warn(e.message, fen);
          this.worker.terminate(); this.restarts++;
          await this.start();
        }
      }
      return [];
    };
    const p = (this.queue || Promise.resolve()).then(attempt);
    this.queue = p.catch(() => {});
    return p;
  }
  search(fen, { movetime = 400, multipv = 1, searchmoves }) {
    return new Promise((resolve, reject) => {
      const lines = [];
      const timer = setTimeout(() => reject(new Error('Stockfish stopped answering')), movetime + 10000);
      this.worker.onerror = e => { e.preventDefault(); clearTimeout(timer); reject(new Error('Stockfish crashed')); };
      this.worker.onmessage = e => {
        const s = String(e.data);
        if (s.startsWith('bestmove')) { clearTimeout(timer); return resolve(lines.filter(Boolean)); }
        const m = s.match(/^info .*?multipv (\d+) score (cp|mate) (-?\d+)(?! (?:lower|upper)bound).*? pv (.+)$/);
        if (m) lines[m[1] - 1] = { [m[2]]: +m[3], pv: m[4].split(' ') };
      };
      this.worker.postMessage('setoption name MultiPV value ' + multipv);
      this.worker.postMessage('position fen ' + fen);
      this.worker.postMessage('go movetime ' + movetime + (searchmoves ? ' searchmoves ' + searchmoves.join(' ') : ''));
    });
  }
}
