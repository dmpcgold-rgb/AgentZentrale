import { AGENTS, prepareCommand } from './engine.js';
import { qs } from '../api/client.js';
import { quickFact } from './quick-facts.js';
import { localWorkspaceIntent } from './local-workspace.js';

export const suggestions = Object.freeze([
  { label: 'Offene Aufgaben', prompt: 'Was steht an?' },
  { label: 'Aufgabe', prompt: 'Aufgabe: ' },
  { label: 'Notiz', prompt: 'Notiz: ' },
  { label: 'Fähigkeiten', prompt: 'Fähigkeiten prüfen' },
  { label: 'GitHub-Datei', prompt: 'GitHub-Datei: ' },
  { label: 'Recherche', prompt: 'Recherchiere: ' },
]);

export function routeConversation(input, connected, chat = []) {
  const message = typeof input === 'string' ? input.trim() : '';
  if (!message) return { action: 'ignore' };
  if (message.length > 4000) return { action: 'hint', message: 'Die Nachricht darf höchstens 4.000 Zeichen haben.' };
  const fact = quickFact(message, chat);
  if (fact) return fact;
  const workspace = localWorkspaceIntent(message);
  if (workspace) return { action:'workspace', ...workspace };
  if (/^(?:fähigkeiten(?: prüfen)?|was kannst du)\s*[?!.]?$/iu.test(message)) {
    return { action: 'tool', tool: 'capabilities', message, connected: Boolean(connected) };
  }
  const naturalFile = /^(?:lies|öffne|zeig(?:e)?)\s+(?:mir\s+)?(?:auf\s+)?github(?:\s+datei)?\s*:?\s+([a-z\d][a-z\d._-]{0,99})\/([a-z\d][a-z\d._-]{0,99})[ \t]+(.+)$/iu.exec(message);
  if (naturalFile || /^(?:github[ -]datei|datei lesen)(?:\s|:|$)/iu.test(message)) {
    const source = naturalFile || /^(?:github[ -]datei|datei lesen)\s*:\s*([a-z\d][a-z\d._-]{0,99})\/([a-z\d][a-z\d._-]{0,99})[ \t]+(.+)$/iu.exec(message);
    if (!source || !gitPath(source[3])) {
      return { action: 'hint', message: 'Format: GitHub-Datei: Konto/Repository Pfad/zur/Datei.md' };
    }
    const [, owner, repo, path] = source;
    if (!READ_OWNERS.has(owner.toLowerCase())) {
      return { action: 'hint', message: 'Im Chat können nur Dateien aus deinen freigegebenen GitHub-Konten geprüft werden.' };
    }
    if (sensitivePath(path)) {
      return { action: 'hint', message: 'Dateien mit Zugangsdaten oder privaten Schlüsseln werden im Chat nicht geöffnet.' };
    }
    if (!connected) return { action: 'hint', message: 'Zum Lesen einer GitHub-Datei zuerst den Server in den Einstellungen verbinden.' };
    return { action: 'tool', tool: 'github-file', message, owner, repo, path };
  }
  if (/^(?:(?:schau(?:e)?|sieh|such(?:e)?|prüf(?:e)?|zeig(?:e)?|öffne|lies)\b[^\n]{0,220}\bgithub\b|github[?!. ]*)/iu.test(message)) {
    return { action:'github-guide', message,
      answer:'Welches Repository und welche Datei soll ich auf GitHub prüfen? Zum Beispiel: „Lies auf GitHub dmpcgold-rgb/AgentZentrale README.md“. Du kannst auch im GitHub-Agenten ein Repository auswählen.' };
  }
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



const READ_OWNERS = new Set(['dmpcwien', 'dmpcgold-rgb']);
const gitPath = value => value.length <= 300 && value.split('/').every(part =>
  part.trim() && part.trim() !== '.' && part.trim() !== '..' && /^[a-z\d ._@()+-]+$/i.test(part));
const sensitivePath = value => /(?:^|\/)(?:\.env(?:\..*)?|\.git|\.ssh|\.aws|id_(?:rsa|ed25519)|.*(?:credentials|secrets|token|keychain|keystore).*|.*\.(?:pem|p12|pfx|key|jks))(?=\/|$)/i.test(value);
const PREVIEW_LENGTH = 3600;
const LOCAL = 'Offline: Aufgaben und Notizen speichern und wiederfinden, Aufgaben im Chat abhaken. E-Mail- und Termintexte vorbereiten sowie eine Browsersuche öffnen; kein automatischer Versand und keine Kalenderbuchung.';

export async function inspectCapabilities(connected, request) {
  if (!connected) return {
    verified: false,
    text: LOCAL + '\n\nKein Gateway eingerichtet. KI, GitHub und WESTbahn wurden hier nicht geprüft.',
  };
  try {
    const result = await request('/health', { timeoutMs: 8_000 });
    if (result?.online !== true) throw new Error('Unbekannte Statusantwort');
    return {
      verified: true,
      text: LOCAL + '\n\nGateway: erreichbar (geprüft).' +
        '\nKI: ' + (result.aiEnabled === true ? 'laut Gateway eingerichtet; noch keine KI-Anfrage getestet.' : 'laut Gateway nicht eingerichtet.') +
        '\nGitHub: ' + (result.githubReadEnabled === true
          ? 'Leseweg gemeldet; Zugriff erst mit einer konkreten Datei bestätigt.'
          : 'kein Leseweg bestätigt.') +
        '\nWESTbahn: hier nicht geprüft.',
    };
  } catch {
    return {
      verified: false,
      text: LOCAL + '\n\nGateway gespeichert, aber die Prüfung war nicht erfolgreich. KI, GitHub und WESTbahn nicht bestätigt.',
    };
  }
}

export async function readGithubPreview(turn, request) {
  if (turn?.tool !== 'github-file' || typeof turn.owner !== 'string' || typeof turn.repo !== 'string' ||
      typeof turn.path !== 'string' || !READ_OWNERS.has(turn.owner.toLowerCase()) ||
      !/^[a-z\d][a-z\d._-]{0,99}$/i.test(turn.repo) || !gitPath(turn.path) || sensitivePath(turn.path)) {
    throw new Error('Ungültiger GitHub-Lesebefehl.');
  }
  const { owner, repo, path } = turn;
  const result = await request('/github/file' + qs({ owner, repo, path }), { timeoutMs: 15_000 });
  if (result?.path !== path || typeof result.content !== 'string' || result.content.length > 25_000 ||
      result.content.includes('\0') || typeof result.sha !== 'string' || !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(result.sha)) {
    throw new Error('GitHub-Datei konnte nicht verifiziert werden.');
  }
  // Result text is displayed locally only. Never return a raw provider URL.
  // Remove invisible control/bidi overrides without changing normal whitespace.
  const text = result.content.slice(0, PREVIEW_LENGTH).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '');
  return {
    name: owner + '/' + repo + ' · ' + path,
    sha: result.sha.slice(0, 12),
    text,
    truncated: result.content.length > PREVIEW_LENGTH,
  };
}
