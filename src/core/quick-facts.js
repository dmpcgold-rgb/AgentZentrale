const FACTS = Object.freeze({
  mond: 'Der Mond hat einen Durchmesser von rund 3.475 km.',
  erde: 'Die Erde hat einen mittleren Durchmesser von rund 12.742 km.',
  sonne: 'Die Sonne hat einen Durchmesser von rund 1,4 Millionen km.',
});
const BODY = '(mond|erde|sonne)';
const LABEL = 'NASA · Durchmesser';
const FULL = new RegExp('^(?:wie (?:groß|gross) ist (?:der |die )?' + BODY + '|(?:was ist der |wie (?:groß|gross) ist der )?durchmesser (?:von |vom |des |der )?(?:dem |der )?' + BODY + '(?:es|s)?)[?!. ]*$', 'iu');
const FOLLOW = new RegExp('^(?:und )?(?:der |die )?' + BODY + '[?!. ]*$', 'iu');

export function quickFact(message, chat) {
  const full = FULL.exec(message);
  const last = chat?.at(-1);
  const inContext = last?.role === 'assistant' && last?.scope === 'local' && last?.agent === LABEL;
  const body = (full?.[1] || full?.[2] || (inContext ? FOLLOW.exec(message)?.[1] : undefined))?.toLowerCase();
  return body ? { action: 'fact', message, answer: FACTS[body], agent: LABEL } : null;
}
