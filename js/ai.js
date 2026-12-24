// Written explanations from Groq or Google Gemini, using the player's own key, which stays on this device.
export const PROVIDERS = {
  groq: {
    name: 'Groq', keyPage: 'https://console.groq.com/keys',
    request: (key, prompt) => ['https://api.groq.com/openai/v1/chat/completions', { authorization: 'Bearer ' + key },
      { model: 'openai/gpt-oss-120b', messages: [{ role: 'user', content: prompt }], reasoning_effort: 'low', include_reasoning: false, max_completion_tokens: 2000 }],
    text: data => data.choices?.[0]?.message?.content,
  },
  gemini: {
    name: 'Gemini', keyPage: 'https://aistudio.google.com/apikey',
    request: (key, prompt) => ['https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent', { 'x-goog-api-key': key },
      { contents: [{ parts: [{ text: prompt }] }], generationConfig: { maxOutputTokens: 4000, thinkingConfig: { thinkingLevel: 'low' } } }],
    text: data => data.candidates?.[0]?.content?.parts?.filter(p => !p.thought).map(p => p.text || '').join(''),
  },
};
const KEY = id => `chess-coach-${id}-key`;
export const getProvider = () => PROVIDERS[localStorage.getItem('chess-coach-provider')] ? localStorage.getItem('chess-coach-provider') : 'groq';
export const setProvider = id => localStorage.setItem('chess-coach-provider', id);
export const getKey = (id = getProvider()) => localStorage.getItem(KEY(id)) || '';
export const setKey = (id, key) => key ? localStorage.setItem(KEY(id), key) : localStorage.removeItem(KEY(id));

export async function complete(prompt) {
  const id = getProvider(), p = PROVIDERS[id];
  const [url, auth, body] = p.request(getKey(id), prompt);
  const res = await fetch(url, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (res.status === 429) {
    const wait = res.headers.get('retry-after');
    throw new Error(`${p.name}’s free limit is used up for now` + (wait ? `, try again in ${Math.ceil(wait)} seconds` : ', try again later') + '.');
  }
  if (!res.ok) {
    const message = (await res.json().catch(() => null))?.error?.message;
    if (res.status === 401 || /api key/i.test(message)) throw new Error(`${p.name} did not accept the key. Check it under Settings.`);
    throw new Error(message || `${p.name} error ${res.status}`);
  }
  const text = p.text(await res.json())?.trim();
  if (!text) throw new Error(`${p.name} sent an empty answer, try again.`);
  return text;
}
