// Small IndexedDB key-value store. A long history is several megabytes, too much for localStorage.
let opened;
const open = () => opened ||= new Promise((resolve, reject) => {
  const q = indexedDB.open('chess-coach', 1);
  q.onupgradeneeded = () => q.result.createObjectStore('kv');
  q.onsuccess = () => resolve(q.result);
  q.onerror = () => { opened = null; reject(q.error); };
});
const run = (mode, work) => open().then(db => new Promise((resolve, reject) => {
  const t = db.transaction('kv', mode), result = work(t.objectStore('kv'));
  t.oncomplete = () => resolve(result.result);
  t.onerror = t.onabort = () => reject(t.error);
}));
export const get = key => run('readonly', s => s.get(key));
export const set = (key, value) => run('readwrite', s => s.put(value, key));
