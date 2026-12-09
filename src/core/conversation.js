import { AGENTS, prepareCommand } from './engine.js';

export const suggestions = Object.freeze([
  { label: 'Aufgabe', prompt: 'Aufgabe: ' },
  { label: 'Notiz', prompt: 'Notiz: ' },
  { label: 'Recherche', prompt: 'Recherchiere: ' },
]);

export function routeConversation(input, connected) {
  const message = typeof input === 'string' ? input.trim() : '';
  if (!message) return { action: 'ignore' };
  if (message.length > 4000) return { action: 'hint', message: 'Die Nachricht darf höchstens 4.000 Zeichen haben.' };
  const recognition = prepareCommand(message.slice(0, 1000));
  if (recognition.kind !== 'unsupported') {
    const plan = prepareCommand(message);
    if (plan.kind === 'invalid') return { action: 'hint', message: plan.message };
    return {
      action: 'local',
      message,
      agent: AGENTS.find(agent => agent.id === plan.agent)?.name || 'AgentZentrale',
      status: plan.kind === 'approval' ? 'Freigabe nötig' : 'Gespeichert',
      destination: plan.kind === 'approval' ? 'Freigaben' : plan.kind === 'task' ? 'Aufgaben' : undefined,
    };
  }
  return connected
    ? { action: 'remote', message }
    : { action: 'hint', message: 'Für freie Fragen muss der KI-Server eingerichtet sein. Aufgaben, Notizen und Entwürfe kannst du hier auch offline vorbereiten.' };
}

export function remoteHistory(chat) {
  return chat.filter(m => !m.scope || m.scope === 'remote')
    .filter(m => ['user', 'assistant'].includes(m.role) && typeof m.content === 'string' && m.content.length < 4000)
    .slice(-8).map(({role, content}) => ({role, content}));
}

