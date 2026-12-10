/** Pure text generation on the private Docker network. No tools or secrets. */
import { ApiError } from './lib.mjs';

const origin = 'http://agentzentrale-ai:8080';
const model = 'qwen3-0.6b';
const instructions = 'Du bist der Assistent der AgentZentrale. Antworte auf Deutsch, knapp und freundlich. Nutze den Gesprächsverlauf. Wenn du etwas nicht weißt, sag es. Du hast keinen Zugriff auf E-Mails, Kalender, Internet oder Buchungen. Du darfst nie behaupten, eine Aktion ausgeführt zu haben.';
export function createLocalChat(fetchImpl = fetch) {
  let busy = false;
  async function available() {
    try {
      const result = await fetchImpl(origin + '/health', {redirect:'error', signal:AbortSignal.timeout(1500)});
      return result.ok;
    } catch { return false; }
  }
  async function generate(messages) {
    if (busy) throw new ApiError(429, 'Die lokale KI beantwortet gerade eine andere Frage. Versuch es gleich noch einmal.');
    busy = true;
    try {
      // Cap the context as well as output length; a 50-second mobile deadline
      // must not be eaten up by processing a long unbounded transcript.
      const current = messages.at(-1);
      const context = messages.slice(0,-1).slice(-4).map(row=>({role:row.role,content:row.content.slice(0,320)}));
      const safe = [...context,{role:'user',content:current.content.slice(0,1800)}];
      const result = await fetchImpl(origin + '/v1/chat/completions', {
        method:'POST', redirect:'error', signal:AbortSignal.timeout(40_000),
        headers:{'Content-Type':'application/json'},
        body: JSON.stringify({
          model,messages:[{role:'system',content:instructions},...safe],
          temperature:0.35,max_tokens:112,stream:false,chat_template_kwargs:{enable_thinking:false}
        }),
      });
      if (!result.ok) throw new Error('inference failed');
      const data = await result.json();
      const raw = data?.choices?.[0]?.message?.content;
      if (typeof raw !== 'string' || raw.length > 15000 || data.choices[0].message.tool_calls?.length) throw new Error('invalid response');
      const answer=raw.replace(/<think>[\s\S]*?<\/think>/gi,'').trim();
      if (!answer || /<\/?think>/i.test(answer)) throw new Error('invalid response');
      return answer;
    } catch {
      throw new ApiError(503, 'Die lokale KI ist gerade nicht bereit. Deine Nachricht bleibt gespeichert.');
    } finally { busy = false; }
  }
  return {available,generate};
}
