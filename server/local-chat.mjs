/** Pure text generation on the private Docker network. No tools or secrets. */
import { ApiError } from './lib.mjs';

const origin = 'http://agentzentrale-ai:8080';
const model = 'qwen3-0.6b';
const instructions = 'Du bist der Assistent der AgentZentrale. Beantworte die letzte Frage direkt auf Deutsch. Nenne bei Sachfragen den konkreten Wert mit Einheit, wenn du ihn weißt. Wiederhole die Frage nicht. Beziehe kurze Nachfragen auf die letzte Frage. Wenn du die Antwort nicht weißt, sag das ehrlich. Du kannst weder im Internet suchen noch externe Aktionen ausführen.';
const retryInstructions = 'Gib eine sachliche Antwort auf die letzte Frage, nicht die Frage selbst. Wenn du die Antwort nicht sicher weißt, sage nur: Das weiß ich nicht sicher. Antworte kurz auf Deutsch. Du hast keinen Zugriff auf externe Dienste und führst keine Aktionen aus.';
const noReliableAnswer = 'Darauf habe ich gerade keine verlässliche Antwort.';
const query = /^(?:(?:gut|okay|ok|also|na)\s+)?(?:wie|was|wo|wer|wann|warum|weshalb|wieso|wieviel|welch\p{L}*|(?:erkläre|sage)\s+mir)\b/u;
const followup = /^(?:das frag(?:e)? ich dich|die frage stelle ich dir|antworte(?: bitte)?|bitte antworte|beantworte(?: bitte)? die frage|und(?: jetzt)?|antwort bitte)$/u;
const normalize = s => s.normalize('NFKC').toLocaleLowerCase('de-DE').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const withoutFillers = s => s.replace(/^(?:(?:gut|okay|ok|also|na|klar|gerne|du fragst|deine frage lautet)\s+)+/u,'');
const isQuery = s => query.test(normalize(s)) || /\?\s*$/u.test(s);
function isEcho(text, question) {
  const clean=withoutFillers(normalize(text));
  const target=withoutFillers(normalize(question));
  return isQuery(question) && clean.length>=10 && clean===target;
}
function usableContext(history) {
  const context=[];
  let previousQuestion;
  for(const row of history.slice(-8)){
    if(!['user','assistant'].includes(row?.role) || typeof row.content!=='string') continue;
    const content=row.content.slice(0,320).trim();
    if(!content)continue;
    if(row.role==='user' && isQuery(content))previousQuestion=content;
    // Do not feed previous question-only replies back to the model as good examples.
    if(row.role==='assistant' && previousQuestion && isEcho(content, previousQuestion))continue;
    context.push({role:row.role,content});
  }
  return context.slice(-4);
}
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
      const current = messages.at(-1).content.slice(0,1800).trim();
      const context = usableContext(messages.slice(0,-1));
      const reference = followup.test(normalize(current))
        ? [...context].reverse().find(row=>row.role==='user'&&isQuery(row.content))?.content
        : undefined;
      const question = reference || current;
      // A tiny model can mirror "Antworte" rather than resolving the reference.
      // Replay the actual unresolved question for these explicit reply prompts.
      const convo=reference ? context.slice(0,context.findLastIndex(row=>row.role==='user'&&row.content===reference)) : context;
      const safe = [...convo,{role:'user',content:question}];
      // Retry only once, within the original time limit and while holding the same
      // request lock. A retry or a failed answer must never call another provider.
      const deadline=AbortSignal.timeout(40_000);
      async function complete(history,prompt,retry=false){
        const result = await fetchImpl(origin + '/v1/chat/completions', {
          method:'POST', redirect:'error', signal:deadline,
          headers:{'Content-Type':'application/json'},
          body: JSON.stringify({
            model,messages:[{role:'system',content:prompt},...history],
            temperature:retry?0.25:0,max_tokens:112,stream:false,chat_template_kwargs:{enable_thinking:false}
          }),
        });
        if (!result.ok) throw new Error('inference failed');
        const data = await result.json();
        const raw = data?.choices?.[0]?.message?.content;
        if (typeof raw !== 'string' || raw.length > 15000 || data.choices[0].message.tool_calls?.length) throw new Error('invalid response');
        const answer=raw.replace(/<think>[\s\S]*?<\/think>/gi,'').trim();
        if (!answer || /<\/?think>/i.test(answer)) throw new Error('invalid response');
        return answer;
      }
      const answer=await complete(safe,instructions);
      if(!isEcho(answer,question))return answer;
      // Strip matching old assistant replies so the retry has no echo to emulate.
      // Keep other history for legitimate references such as "Was heißt das?".
      const retried=await complete(safe,retryInstructions,true);
      return isEcho(retried,question)?noReliableAnswer:retried;
    } catch {
      throw new ApiError(503, 'Die lokale KI ist gerade nicht bereit. Deine Nachricht bleibt gespeichert.');
    } finally { busy = false; }
  }
  return {available,generate};
}
