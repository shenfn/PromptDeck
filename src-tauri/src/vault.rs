use std::{fs,path::{Path,PathBuf}};
use crate::store::{self,Project};

fn collect(dir:&Path, files:&mut Vec<String>,depth:usize)->Result<(),String>{
    if depth>32 || files.len()>10000 {return Err("范围过大，请选择更小的目录".into())}
    for entry in fs::read_dir(dir).map_err(|e|e.to_string())? {
        let entry=entry.map_err(|e|e.to_string())?;
        let name=entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') || matches!(name.as_str(),"node_modules"|"attachments"|"target"){continue}
        let path=entry.path();
        let meta=fs::symlink_metadata(&path).map_err(|e|e.to_string())?;
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if meta.file_attributes() & 0x400 != 0 {continue}
        }
        if meta.is_symlink(){continue}
        if meta.is_dir(){collect(&path,files,depth+1)?}
        else if meta.is_file() && name.to_lowercase().ends_with(".md"){
            files.push(path.to_string_lossy().into_owned())
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn vault_scan(root:String)->Result<Vec<String>,String>{
    tauri::async_runtime::spawn_blocking(move ||{
        let path=Path::new(&root);
        if !path.is_absolute()||root.starts_with(r"\\")||root.starts_with("//"){return Err("请选择本机目录".into())}
        let mut files=vec![];
        collect(path,&mut files,0)?;
        files.sort();
        Ok(files)
    }).await.map_err(|e|e.to_string())?
}

#[tauri::command]
pub fn vault_plan(path:Option<String>)->Result<String,String>{
    let file=match path{
        Some(p)=>PathBuf::from(p),
        None=>std::env::current_exe().map_err(|e|e.to_string())?.with_file_name("PromptDeck-Plan.json")
    };
    if file.extension().and_then(|s|s.to_str())!=Some("json") {return Err("请选择 JSON 文件".into())}
    if !file.exists(){return Ok(String::new())}
    fs::read_to_string(file).map_err(|e|e.to_string())
}

#[tauri::command]
pub fn vault_apply(app:tauri::AppHandle,before:Vec<Project>,projects:Vec<Project>)->Result<String,String>{
    use tauri::Emitter;
    let path=store::projects_path();
    let raw=fs::read(&path).map_err(|e|e.to_string())?;
    let current:serde_json::Value=serde_json::from_slice(&raw).map_err(|e|e.to_string())?;
    let actual:Vec<Project>=serde_json::from_value(current["projects"].clone()).map_err(|e|e.to_string())?;
    if serde_json::to_value(&before).unwrap()!=serde_json::to_value(&actual).unwrap(){
        return Err("项目档案已变化，请关闭预览后重新打开".into())
    }
    if actual.iter().any(|p|!projects.iter().any(|n|n.id==p.id&&n.name==p.name&&n.parent_id==p.parent_id&&p.notes.iter().all(|x|n.notes.contains(x)))){
        return Err("导入不能移除或改名已有项目".into())
    }
    let now=std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
    let backup=path.with_file_name(format!("projects.before-{now}.json"));
    fs::write(&backup,raw).map_err(|e|e.to_string())?;
    store::save_projects(&projects)?;
    let _=app.emit("prompts-changed",());
    Ok(backup.to_string_lossy().to_string())
}

#[tauri::command]
pub fn unavailable_refs(paths:Vec<String>)->Vec<String>{
    paths.into_iter().filter(|s|{
        let p=Path::new(s);
        !p.is_absolute() || s.starts_with(r"\\") || s.starts_with("//") || !p.is_file()
    }).collect()
}
