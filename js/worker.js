import { Engine } from './engine.js';
import { loadWeights, predict } from './maia.js';
import { judge } from './coach.js';
import { analyseOne } from './analyse.js';

const file = path => fetch(new URL('../maia/' + path, import.meta.url)).then(r => { if (!r.ok) throw new Error('could not load ' + path); return r; });
let engine, map;
const nets = {};
const getEngine = () => engine ||= new Engine().start();
const getMap = () => map ||= file('policy.json').then(r => r.json());
const getNet = elo => nets[elo] ||= file(`maia-${elo}.bin`).then(r => r.arrayBuffer()).then(b => loadWeights(new Uint8Array(b)));

const jobs = {
  start: async ({ elo }) => (await Promise.all([getEngine(), getNet(elo), getMap()]))[0].name,
  predict: async ({ elo, history }) => predict(await getNet(elo), await getMap(), history),
  judge: async ({ elo, ...rest }) => judge({ ...rest, elo, engine: await getEngine(), net: await getNet(elo), map: await getMap() }),
  analyse: async ({ elo, ...rest }, onMove) => analyseOne({ ...rest, onMove, elo, engine: await getEngine(), net: await getNet(elo), map: await getMap() }),
};
onmessage = async ({ data: { id, type, args } }) => {
  try { postMessage({ id, result: await jobs[type](args, async () => postMessage({ id, move: true, restarts: (await engine)?.restarts })) }); }
  catch (e) { postMessage({ id, error: e.message || String(e) }); }
};
