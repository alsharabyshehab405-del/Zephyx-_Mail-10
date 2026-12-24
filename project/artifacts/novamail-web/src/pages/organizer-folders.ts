

type Folder = {id:string;name:string;parent:string;color:string};

const indices=new WeakMap<Folder[],Map<string,Folder>>();

function indexFolders(rows:Folder[]){
  const saved=indices.get(rows);
  if(saved)return saved;
  const index=new Map(rows.map(f=>[f.id,f] as const));
  indices.set(rows,index);
  return index;
}

export function folderPath(f:Folder,rows:Folder[]) {
  const map=indexFolders(rows);
  const names:string[]=[];
  const visited=new Set<string>();
  let current:Folder|undefined=f;
  while(current && !visited.has(current.id)){
    visited.add(current.id);
    names.unshift(current.name);
    current=map.get(current.parent);
  }
  return names.join(" / ");
}

export type { Folder };
