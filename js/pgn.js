export const header = (pgn, k) => pgn.match(new RegExp(`\\[${k} "([^"]*)"\\]`))?.[1] || '';
export const splitPgn = text => text.replace(/\r/g, '').split(/\n(?=\[Event )/).map(s => s.trim()).filter(s => s.startsWith('[') || s.startsWith('1.'));
const hash = s => { let h = 5381; for (const c of s) h = (h * 33 ^ c.charCodeAt(0)) >>> 0; return h.toString(36); };
export function gameId(pgn) {
  const link = header(pgn, 'Link');
  return 'g-' + (link ? link.split('/').slice(-2).join('-') : hash(pgn));
}
export function kindOf(pgn) {
  const control = header(pgn, 'TimeControl');
  if (control.includes('/')) return 'daily';
  const [secs, inc = 0] = control.split('+').map(Number), total = secs + 40 * inc;
  return total < 180 ? 'bullet' : total < 600 ? 'blitz' : 'rapid';
}
