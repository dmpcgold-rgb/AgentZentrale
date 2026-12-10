import { qs } from '../api/client.js';

export const GITHUB_OWNERS = Object.freeze(['dmpcwien', 'dmpcgold-rgb']);
export const isGithubName = s => typeof s === 'string' && /^[a-z\d][a-z\d._-]{0,99}$/i.test(s);
export const allowedGithubOwner = s => typeof s === 'string' && GITHUB_OWNERS.includes(s.toLowerCase());
export const isGitPath = value => typeof value === 'string' && value.length <= 300 && value.split('/').every(part =>
  part.trim() && part.trim() !== '.' && part.trim() !== '..' && /^[a-z\d ._@()+-]+$/i.test(part));
export const sensitiveGitPath = value => /(?:^|\/)(?:\.env(?:\..*)?|\.git|\.ssh|\.aws|id_(?:rsa|ed25519)|.*(?:credentials|secrets|token|keychain|keystore).*|.*\.(?:pem|p12|pfx|key|jks))(?=\/|$)/i.test(value);
const normalize = s => s.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g, '');
const label = (v, max) => typeof v === 'string' ? v.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,'').trim().slice(0,max) : '';

export function githubProjectIntent(message, connected) {
  const cmd = /^(?:github[ -](?:projekt|repo(?:sitory)?)|projekt auf github)(?:\s*:\s*|\s+|$)(.*)$/iu.exec(message);
  const browse = /^(?:(?:zeig(?:e)?(?: mir)?|liste)\s+(?:meine\s+)?github[ -](?:projekte|repos(?:itories)?|repositorys))(?:\s+von\s+([a-z\d._-]+))?[?!\.]*$/iu.exec(message);
  const natural = /^(?:such(?:e)?(?: mir)?\s+auf github(?:\s+nach)?|schau(?:e)?(?:\s+mal)?\s+(?:auf\s+)?github\s+nach|finde(?:\s+mir)?\s+(?:das\s+)?github[ -](?:projekt|repo))\s+(.+)$/iu.exec(message);
  if (!cmd && !browse && !natural) return null;
  const fail=text=>({action:'hint',message:text});
  const input=(cmd?.[1]??natural?.[1]??'').trim().replace(/[?!]+$/,'').replace(/^„(.+)“$/u,'$1');
  const target=input.split('/');
  const owner=browse?.[1]?.toLowerCase()??(target.length===2?target[0].toLowerCase():undefined);
  if (owner!==undefined&&!allowedGithubOwner(owner)) return fail('Dieses GitHub-Konto ist für den Chat nicht freigegeben.');
  if (target.length!==1&&!(target.length===2&&isGithubName(target[1]))) return fail('Für ein konkretes Projekt: Konto/Repository, ohne Dateipfad.');
  if (!browse&&target.length===1&&(!/^[\p{L}\p{N} ._-]{1,100}$/u.test(input)||normalize(input).length<2))
    return fail('Nenne einen Projektnamen, zum Beispiel: GitHub-Projekt: Gym Coach');
  if (!connected) return fail('Für GitHub-Projekte zuerst den Server in den Einstellungen verbinden.');
  return target.length===2 ? {action:'tool',tool:'github-root',message,owner,repo:target[1]}
    : {action:'tool',tool:'github-project',message,query:input,owner};
}

// Filter only names from the existing private gateway. The search string
// stays on device; the only outgoing parameter is an allowlisted owner.
export async function searchGithubProjects(turn, request) {
  if (turn?.tool!=='github-project'||typeof turn.query!=='string'||turn.query.length>100||
      (turn.owner!==undefined&&!allowedGithubOwner(turn.owner))) throw Error('Ungültige Projektsuche.');
  const owners=turn.owner?[turn.owner.toLowerCase()]:GITHUB_OWNERS;
  const results=await Promise.allSettled(owners.map(async owner=>{
    const d=await request('/github/repos'+qs({owner}),{timeoutMs:8000});
    if(!Array.isArray(d?.repos)||d.repos.length>50)throw Error('Unerwartete Projektliste');
    return d.repos.filter(x=>x?.private===false&&isGithubName(x.name)).map(x=>({
      owner,repo:x.name,branch:label(x.defaultBranch,70)
    }));
  }));
  const items=results.flatMap(x=>x.status==='fulfilled'?x.value:[]);
  const unavailable=results.filter(x=>x.status==='rejected').length;
  if (unavailable===owners.length) throw Error('Projektliste nicht erreichbar');
  const match=normalize(turn.query);
  const seen=new Set();
  const matches=items.filter(x=>{
    const key=x.owner+'/'+x.repo.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return !match||normalize(x.repo).includes(match);
  });
  if(match)matches.sort((a,b)=>Number(normalize(b.repo)===match)-Number(normalize(a.repo)===match)||
    a.repo.localeCompare(b.repo)||a.owner.localeCompare(b.owner));
  return {kind:'projects',entries:matches.slice(0,8),total:matches.length,query:turn.query,unavailable};
}

export async function browseGithubRoot(turn,request) {
  if(turn?.tool!=='github-root'||!allowedGithubOwner(turn.owner)||!isGithubName(turn.repo)) throw Error('Ungültiges Projekt.');
  const {owner,repo}=turn;
  const out=await request('/github/entries'+qs({owner,repo,path:''}),{timeoutMs:10000});
  if(!Array.isArray(out?.items)||out.items.length>150)throw Error('Unerwartete Dateiliste');
  const seen=new Set();
  const entries=out.items.filter(x=>{
    if(!x||!['dir','file'].includes(x.type)||x.name!==x.path||!isGitPath(x.path)||
       x.path.includes('/')||sensitiveGitPath(x.path)||seen.has(x.path))return false;
    seen.add(x.path);
    return true;
  }).map(({name,type})=>({name,type}));
  entries.sort((a,b)=>Number(/^readme(?:\.|$)/i.test(b.name))-Number(/^readme(?:\.|$)/i.test(a.name)));
  return {kind:'root',owner,repo,entries:entries.slice(0,12),total:entries.length};
}
