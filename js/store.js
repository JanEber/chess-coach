// Small IndexedDB store. A long history is several megabytes, too much for localStorage.
let opened;
const open = () => opened ||= new Promise((resolve, reject) => {
  const q = indexedDB.open('chess-coach', 2);
  q.onupgradeneeded = () => { for (const name of ['kv', 'games']) if (!q.result.objectStoreNames.contains(name)) q.result.createObjectStore(name); };
  q.onsuccess = () => { q.result.onversionchange = () => q.result.close(); resolve(q.result); };
  q.onblocked = () => reject(new Error('close the app’s other windows and reload'));
  q.onerror = () => { opened = null; reject(q.error); };
});
// work() makes its requests and returns a function that reads their results once the transaction is done.
const run = (name, mode, work) => open().then(db => new Promise((resolve, reject) => {
  const t = db.transaction(name, mode), result = work(t.objectStore(name));
  t.oncomplete = () => resolve(result?.());
  t.onerror = t.onabort = () => reject(t.error);
}));
export const get = key => run('kv', 'readonly', s => { const r = s.get(key); return () => r.result; });
export const set = (key, value) => run('kv', 'readwrite', s => { s.put(value, key); });
export const remove = key => run('kv', 'readwrite', s => { s.delete(key); });
export const putGames = entries => run('games', 'readwrite', s => { for (const [id, game] of entries) s.put(game, id); });
export const allGames = () => run('games', 'readonly', s => {
  const keys = s.getAllKeys(), values = s.getAll();
  return () => Object.fromEntries(keys.result.map((k, i) => [k, values.result[i]]));
});
