import type {Project} from "./types";

export function projectTree(projects: Project[]) {
  const seen=new Set<string>();
  const rows:{project:Project; ancestors:string[]; path:string}[]=[];
  function visit(project:Project, ancestors:string[], prefix:string){
    if(seen.has(project.id)) return;
    seen.add(project.id);
    const path=prefix+project.name;
    rows.push({project,ancestors,path});
    for(const child of projects) if(child.parentId===project.id)
      visit(child,[...ancestors,project.id],path+" / ");
  }
  for(const p of projects) if(!p.parentId) visit(p,[],"");
  for(const p of projects) visit(p,[],"");
  return rows;
}
