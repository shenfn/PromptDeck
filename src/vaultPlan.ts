import type {Project} from "./types";
export type Group={name:string;files:string[];skip?:string[];workspace?:string;references?:{path:string;memory?:boolean}[]};
export type Proposal={root:string;groups:Group[]};
export type Row={path:string;enabled:boolean;target:string;workspace:string;external?:boolean;memory?:boolean;skipped?:boolean;invalid?:boolean};

export function prepare(root:string,files:string[],plan?:Proposal){
  const prefix=root.replace(/[\\/]+$/,"")+"\\";
  const assigned=new Map<string,Group>();
  for(const g of plan?.groups??[]){
    if(!g.name?.trim()||!Array.isArray(g.files))throw Error("方案中的分组无效");
    for(const f of g.files){
      const key=f.split("/").join("\\");
      if(assigned.has(key))throw Error("重复分配 "+key);
      assigned.set(key,g);
    }
  }
  const rows:Row[]=files.map(path=>{
    if(!path.startsWith(prefix))throw Error("目录不匹配");
    const key=path.slice(prefix.length);
    const group=assigned.get(key);
    assigned.delete(key);
    const target=group?.name??(key.includes("\\")?key.split("\\")[0]:prefix.split("\\").slice(-2)[0]??"未分类");
    const skipped=!group||!!group.skip?.some(f=>f.split("/").join("\\")===key);
    return {path,target,workspace:group?.workspace??"",enabled:!!group&&!skipped,skipped};
  });
  for(const g of plan?.groups??[]){
    for(const ref of g.references??[]){
      if(!/^[A-Za-z]:[\\/].+\.md$/i.test(ref.path))throw Error("外部引用必须是本机 Markdown 路径");
      rows.push({path:ref.path,target:g.name,workspace:g.workspace??"",external:true,
        memory:!!ref.memory,enabled:true});
    }
  }
  return {rows,missing:assigned.size};
}

export function merge(before:Project[],rows:Row[]){
  const projects=structuredClone(before);
  let added=0;
  for(const row of rows.filter(r=>r.enabled)){
    let parentId="";
    let node:Project|undefined;
    for(const raw of row.target.split("/")){
      const name=raw.trim();
      if(!name)throw Error("请填写完整的项目名称");
      const matches=projects.filter(p=>(p.parentId??"")===parentId&&p.name.trim()===name);
      if(matches.length>1)throw Error("存在多个同名项目 "+name);
      node=matches[0];
      if(!node){
        node={id:crypto.randomUUID(),name,parentId,notes:[],paths:{windows:{workspace:"",contextPaths:[]},macos:{workspace:"",contextPaths:[]}}};
        projects.push(node);
      }
      parentId=node.id;
    }
    if(!node)continue;
    if(!node.paths.windows.workspace&&row.workspace)node.paths.windows.workspace=row.workspace;
    if(row.memory&&!node.paths.windows.contextPaths.includes(row.path)){
      node.paths.windows.contextPaths.push(row.path);
    }
    node.notes??=[];
    if(!node.notes.includes(row.path)){node.notes.push(row.path);added++}
  }
  return {projects,added};
}

