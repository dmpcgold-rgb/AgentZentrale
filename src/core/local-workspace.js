/** Read-only queries and action proposals for this device. No model or network involved. */
const taskList = /^(?:(?:zeig(?:e)?(?: mir)?|liste(?: mir)?|was sind|welche|was habe ich an)\s+(?:(?:meine|die)\s+)?(?:(offene[n]?|erledigte[n]?|alle)\s+)?(?:aufgaben|to[ -]?dos)(?:\s+(?:auf|habe ich(?: noch)?|sind(?: noch)? offen|sind erledigt|sind offen|noch offen))?|was (?:steht(?: bei mir)? an|ist noch offen)|was (?:muss|soll) ich noch (?:tun|machen)|(?:meine\s+)?(?:(offene[n]?|erledigte[n]?|alle)\s+)?(?:aufgaben|to[ -]?dos)(?!\s*:))[?.!]*$/iu;
const noteList = /^(?:(?:zeig(?:e)?(?: mir)?|liste(?: mir)?|was sind|welche)\s+(?:(?:meine|die|alle)\s+)?notizen(?:\s+(?:auf|habe ich))?|meine notizen|was habe ich (?:mir gemerkt|notiert))[?.!]*$/iu;
const noteSearch = /^(?:such(?:e)?(?: mir)?\s+(?:in (?:meinen |den )?notizen(?:\s+nach)?|(?:eine |meine )?notiz(?:en)?\s+(?:zu|über))|was habe ich\s+(?:zu|über))\s*:?[ \t]*(.+)$/iu;
const mark = /^(?:markier(?:e)?|setz(?:e)?)\s+(?:(?:die |meine )?aufgabe\s+)?(.+?)\s+(?:als|auf)\s+(erledigt|offen)[.!]?$/iu;
const shortMark = /^(?:aufgabe )?(erledigt|wieder öffnen)\s*:\s*(.*)$/iu;
const titleOnly = value => value.trim().replace(/^[„“”"»«]+|[„“”"»«]+$/gu,'').trim();
const fold = value => String(value ?? '').normalize('NFKC').toLocaleLowerCase('de-AT').replace(/\s+/gu,' ').trim();

export function localWorkspaceIntent(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return null;
  const list = taskList.exec(text);
  if (list) {
    const filter = fold(list[1] || list[2]);
    return { tool:'task-list', filter:filter.startsWith('erledigt') || /sind erledigt/i.test(text) ? 'done' : filter === 'alle' ? 'all' : 'open' };
  }
  if (noteList.test(text)) return { tool:'note-list', query:'' };
  const notes = noteSearch.exec(text);
  if (notes) {
    const q = titleOnly(notes[1].replace(/\s+(?:mir gemerkt|notiert)\s*[?!.]*$/iu,'').replace(/[?!.]+$/u,''));
    // "Was habe ich über …" without a note verb is an incomplete question.
    if (/^was habe ich\b/i.test(text) && !/\s+(?:mir gemerkt|notiert)\s*[?!.]*$/iu.test(text)) return null;
    return { tool:'note-list', query:q };
  }
  const exact = mark.exec(text);
  const short = shortMark.exec(text);
  if (exact || short) {
    const query = titleOnly(exact?.[1] ?? short[2]);
    const done = (exact?.[2] ?? short[1]).toLowerCase() === 'erledigt';
    return { tool:'task-action', query, done };
  }
  return null;
}

function safeEntries(data, key, field) {
  return (Array.isArray(data?.[key]) ? data[key] : []).filter(
    item => item && typeof item.id === 'string' && typeof item[field] === 'string'
  );
}

export function inspectWorkspace(intent, data) {
  const limit = 6;
  if (intent.tool === 'note-list') {
    const query = fold(intent.query);
    const matches = safeEntries(data,'notes','content').filter(n => !query || fold(n.content).includes(query));
    return {
      title:query ? 'Passende Notizen' : 'Meine Notizen', count:matches.length,
      entries:matches.slice(0,limit).map(n => ({id:n.id, text:n.content})),
      empty:query ? 'Keine passende lokale Notiz gefunden.' : 'Du hast noch keine lokalen Notizen.',
    };
  }
  const tasks = safeEntries(data,'tasks','title').filter(t => typeof t.done === 'boolean');
  if (intent.tool === 'task-list') {
    const filter = intent.filter;
    const matches = tasks.filter(t => filter === 'all' || t.done === (filter === 'done'));
    return {
      title:filter === 'all' ? 'Alle Aufgaben' : filter === 'done' ? 'Erledigte Aufgaben' : 'Offene Aufgaben',
      count:matches.length,
      entries:matches.slice(0,limit).map(({id,title: text,done}) => ({id,text,done})),
      empty:filter === 'all' ? 'Du hast noch keine Aufgaben.' : filter === 'done' ? 'Noch keine Aufgabe erledigt.' : 'Keine offenen Aufgaben.',
      destination:'Aufgaben',
    };
  }
  if (intent.tool !== 'task-action') return null;
  const query = fold(intent.query);
  const matches = query.length >= 2 ? tasks.filter(t => t.done !== intent.done && fold(t.title).includes(query)) : [];
  const exact = matches.filter(t => fold(t.title) === query);
  const candidates = exact.length ? exact : matches;
  const already = tasks.some(t => t.done === intent.done && fold(t.title) === query);
  return {
    title:intent.done ? 'Aufgabe abhaken' : 'Aufgabe wieder öffnen', count:candidates.length,
    entries:candidates.slice(0,limit).map(t => ({id:t.id,text:t.title,createdAt:t.createdAt,expectedDone:t.done,done:intent.done})),
    confirm:true, destination:'Aufgaben',
    empty:query.length < 2 ? 'Nenne den Namen der Aufgabe.' : already ?
      (intent.done ? 'Diese Aufgabe ist schon erledigt.' : 'Diese Aufgabe ist schon offen.') : 'Keine passende Aufgabe in diesem Status gefunden.',
  };
}
