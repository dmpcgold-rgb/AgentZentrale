const finite=Number.isFinite;
const LABELS=['Scanner','News','Trader','Risiko','Kontrolle','Skeptiker'];

export function deskBrief(desk){
  const supplied=Array.isArray(desk?.roles)?desk.roles:[];
  const roles=LABELS.map(label=>supplied.find(role=>role?.label===label&&
    typeof role.detail==='string'&&typeof role.state==='string')??{
    label,state:'Offen',detail:'Kein bestätigter Bericht für diese Rolle.'
  });
  const volume=roles[0].state==='Datenlücke'?null:roles[0].detail.match(/\bVolumen ([\d,]+)× Basis\./)?.[1]??null;
  const news=Array.isArray(desk?.candidates)?desk.candidates:[];
  return {roles,volume,news,checks:[
    {label:'Kurs und Handelsdatum',state:roles[4].state==='Datierung OK'?'Belegt':'Offen',detail:roles[4].detail},
    {label:'Vergleichbares Volumen',state:volume?'Belegt':'Offen',detail:roles[0].detail},
    {label:'Wirtschaftsmeldungen',state:news.length?'Kontext':'Offen',detail:roles[1].detail},
    {label:'Marktrisiko',state:roles[3].state==='Geprüft'?'Geprüft':roles[3].state==='Erhöht'?'Erhöht':'Offen',detail:roles[3].detail}
  ]};
}

// Plot only real closes. A missing or malformed sequence is not fabricated.
export function priceLine(points,width,height){
  if(!Array.isArray(points)||!finite(width)||!finite(height)||width<20||height<20)return [];
  const values=points.slice(-21);
  if(values.length<2||values.some(v=>!finite(v)||v<=0))return [];
  const min=Math.min(...values),max=Math.max(...values);
  return values.map((v,i)=>({
    x:4+i*(width-8)/(values.length-1),
    y:max===min?height/2:height-6-(v-min)/(max-min)*(height-12),
  }));
}
