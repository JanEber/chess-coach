// Written explanations from Groq's API, using the player's own key, which stays on this device.
const KEY = 'chess-coach-groq-key';
export const getKey = () => localStorage.getItem(KEY) || '';
export const setKey = k => k ? localStorage.setItem(KEY, k) : localStorage.removeItem(KEY);

export async function complete(prompt) {
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + getKey(), 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'openai/gpt-oss-120b', messages: [{ role: 'user', content: prompt }], reasoning_effort: 'low', include_reasoning: false, max_completion_tokens: 2000 }),
  });
  if (res.status === 401) throw new Error('Groq did not accept the key. Check it under Settings.');
  if (res.status === 429) {
    const wait = res.headers.get('retry-after');
    throw new Error('Groq’s free limit is used up for now' + (wait ? `, try again in ${Math.ceil(wait)} seconds` : ', try again later') + '.');
  }
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error?.message || 'Groq error ' + res.status);
  const text = (await res.json()).choices?.[0]?.message?.content?.trim();
  if (!text) throw new Error('Groq sent an empty answer, try again.');
  return text;
}
