import {invoke} from "@tauri-apps/api/core";
import {listen} from "@tauri-apps/api/event";

export type Clip={id:string;time:number;project:string;kind:string;body:string;star:boolean;archive?:string};
type Incoming=Pick<Clip,"kind"|"body"|"project">;
const key="inbox-prefs-v1";
export const prefs=()=>JSON.parse(localStorage.getItem(key)??'{"enabled":false,"skip":"1Password.exe, Bitwarden.exe, KeePass.exe, KeePassXC.exe","days":7}') as {enabled:boolean;skip:string;days:number};
export const changed="inbox-refresh";
const bus=new BroadcastChannel("promptdeck-inbox");
function signal(){window.dispatchEvent(new Event(changed))}
bus.onmessage=signal;
function notify(){signal();bus.postMessage(true)}
let db:Promise<IDBDatabase>|undefined;
function open(){
  return db??=new Promise<IDBDatabase>((ok,bad)=>{
    const req=indexedDB.open("promptdeck-inbox",1);
    req.onupgradeneeded=()=>{
      req.result.createObjectStore("items",{keyPath:"id"}).createIndex("time","time");
      req.result.createObjectStore("pictures");
    };
    req.onsuccess=()=>ok(req.result);
    req.onerror=()=>bad(req.error);
  });
}
async function run<T>(write:boolean,fn:(items:IDBObjectStore,pics:IDBObjectStore)=>IDBRequest<T>|void){
  const database=await open();
  return new Promise<T>((ok,bad)=>{
    const tx=database.transaction(["items","pictures"],write?"readwrite":"readonly");
    tx.onabort=()=>bad(tx.error);
    const result=fn(tx.objectStore("items"),tx.objectStore("pictures"));
    tx.oncomplete=()=>ok(result?.result as T);
  })
}
export const entries=()=>run<Clip[]>(false,s=>s.index("time").getAll()).then(all=>all.reverse());
export const picture=(id:string)=>run<string>(false,(_,p)=>p.get(id));
export async function update(c:Clip,remove=false){
  await run(true,(s,p)=>{
    if(remove){s.delete(c.id);p.delete(c.id)}
    else{
      const check=s.getKey(c.id);
      check.onsuccess=()=>{if(check.result)s.put(c)};
    }
  });
  notify();
}
async function cleanup(){
  const before=Date.now()-prefs().days*86400000;
  let count=0;
  await run(true,(s,p)=>{
    const req=s.index("time").openCursor(IDBKeyRange.upperBound(before));
    req.onsuccess=()=>{
      const c=req.result;
      if(!c)return;
      if(!c.value.star){p.delete(c.primaryKey);c.delete();count++}
      c.continue();
    };
  });
  if(count)notify();
}
async function add(item:Incoming){
  if(!prefs().enabled)return;
  const shot=item.kind==="截图";
  const c:Clip={...item,body:shot?"":item.body,id:crypto.randomUUID(),time:Date.now(),star:false};
  await run(true,(s,p)=>{
    const req=s.index("time").openCursor(null,"prev");
    req.onsuccess=()=>{
      const last=req.result?.value as Clip|undefined;
      const save=()=>{s.add(c);if(shot)p.add(item.body,c.id)};
      if(!last||last.kind!==item.kind||last.project!==item.project||last.body!==c.body)return save();
      const bump=()=>s.put({...last,time:c.time});
      if(!shot)return void bump();
      const old=p.get(last.id);
      old.onsuccess=()=>{if(old.result===item.body)bump();else save()};
    };
  });
  notify();
}
function failed(){
  localStorage.setItem("inbox-error","记录失败，请检查本机存储空间");
  notify();
}
export async function configure(next:ReturnType<typeof prefs>){
  await invoke("inbox_watch",{enabled:next.enabled,skip:next.skip.split(/[,，;；\n]+/).filter(Boolean)});
  localStorage.setItem(key,JSON.stringify(next));
  localStorage.removeItem("inbox-error");
  notify();
  await cleanup();
}
export async function startInbox(){
  await listen<Incoming>("inbox-item",({payload})=>{add(payload).catch(failed)});
  await configure(prefs());
  setInterval(()=>cleanup().catch(failed),3600000);
}
