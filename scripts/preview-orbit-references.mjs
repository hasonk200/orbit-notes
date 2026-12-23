// Offline, read-only: counts (not titles, IDs or note bodies) for explicitly named dates.
import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { createServer } from 'vite';
const [path, ...dates] = process.argv.slice(2);
if (!path || !dates.length || dates.some(s => !/^\d{4}-\d{2}-\d{2}$/.test(s))) throw Error('Usage: node scripts/preview-orbit-references.mjs BACKUP.zip YYYY-MM-DD [YYYY-MM-DD ...]');
const file = await readFile(path);
let payload;
if (path.toLowerCase().endsWith('.json')) payload=JSON.parse(file.toString('utf8'));
else {
  const backup=await JSZip.loadAsync(file), data=backup.file('data.json');
  if (!data) throw Error('Missing backup data.json');
  payload=JSON.parse(await data.async('string'));
}
if (payload.app!=='orbit' || !Array.isArray(payload.objects)) throw Error('Not an Orbit backup');
const vite=await createServer({configFile:false,server:{middlewareMode:true,hmr:false},appType:'custom',logLevel:'error'});
try {
  const {referenceInline,markdownNoteIds}=await vite.ssrLoadModule('/src/lib/markdown.ts');
  const {availableNoteIds}=await vite.ssrLoadModule('/src/lib/orbitReferences.ts');
  const ok=availableNoteIds(payload.objects), result=[];
  for (const date of dates) {
    const obj=payload.objects.find(x=>ok.has(x.id)&&!x.private&&x.typeId==='daily'&&(x.id==='daily-'+date||x.dailyDate===date));
    if (!obj) { result.push({date,status:'unavailable'}); continue; }
    const candidates={objectLink:0,tag:0,dateRef:0}, unresolved=new Set();
    function walk(n) {
      if (!n || n.type==='codeBlock'||n.marks?.some(m=>m.type==='code'||m.type==='link')) return;
      if (n.type==='text' && typeof n.text==='string') {
        for(const id of markdownNoteIds(n.text,true)) if(!ok.has(id)) unresolved.add(id);
        for(const chip of referenceInline(n.text,{hasNote:id=>ok.has(id)})) if(Object.hasOwn(candidates,chip.type)) candidates[chip.type]++;
      } else n.content?.forEach(walk);
    }
    walk(obj.content);
    result.push({date,status:'inspected',candidates,unresolvedUnique:unresolved.size});
  }
  console.log(JSON.stringify({mode:'read-only',dates:result},null,2));
} finally { await vite.close(); }
