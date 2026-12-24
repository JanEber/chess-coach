// A Brain is one background worker with its own Stockfish and Maia, so several can work at the same time.
export class Brain {
  constructor() {
    this.calls = new Map(); this.next = 0; this.dead = null;
    this.worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    this.worker.onmessage = ({ data }) => {
      const call = this.calls.get(data.id);
      if (!call) return;
      if (data.move) { call.alive?.(); return call.onMove?.(data.restarts); }
      clearTimeout(call.timer);
      this.calls.delete(data.id);
      data.error ? call.reject(new Error(data.error)) : call.resolve(data.result);
    };
    this.worker.onerror = e => this.close(e.message || 'the background worker stopped');
  }
  // With idleMs, a worker that reports nothing for that long is shut down.
  call(type, args, onMove, idleMs) {
    if (this.dead) return Promise.reject(new Error(this.dead));
    return new Promise((resolve, reject) => {
      const call = { resolve, reject, onMove };
      if (idleMs) (call.alive = () => { clearTimeout(call.timer); call.timer = setTimeout(() => this.close('the engine went silent'), idleMs); })();
      this.calls.set(++this.next, call);
      this.worker.postMessage({ id: this.next, type, args });
    });
  }
  close(reason = 'stopped') {
    this.dead = reason; this.worker.terminate();
    for (const c of this.calls.values()) { clearTimeout(c.timer); c.reject(new Error(reason)); }
    this.calls.clear();
  }
}
