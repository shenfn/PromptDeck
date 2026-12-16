use serde_json::Value;
use std::{fs, path::{Path,PathBuf},sync::Mutex,io::Read};
static WRITE:Mutex<()>=Mutex::new(());

fn root()->PathBuf { crate::store::shared_dir().join("records") }

#[tauri::command]
pub fn read_source(path:String)->Result<String,String>{
 let file=Path::new(&path);
 if !file.is_absolute() || path.starts_with(r"\\") || path.starts_with("//") ||
 !matches!(file.extension().and_then(|e|e.to_str()).unwrap_or("").to_ascii_lowercase().as_str(),"md"|"markdown"|"txt"){
 return Err("请选择本机 Markdown 或 TXT 文件".into())
 }
 let mut text=String::new();
 let f=fs::File::open(file).map_err(|e|e.to_string())?;
 if !f.metadata().map_err(|e|e.to_string())?.is_file(){return Err("不是普通文件".into())}
 f.take(4194305).read_to_string(&mut text).map_err(|e|e.to_string())?;
 if text.len()>4194304{return Err("文件超过 4 MB".into())}
 Ok(text.trim_start_matches('\u{feff}').to_owned())
}

fn file_at(dir:&Path,id:&str)->Result<PathBuf,String>{
 if id.len()!=36 || !id.bytes().all(|b|b.is_ascii_hexdigit()||b==b'-'){return Err("记录 ID 无效".into())}
 Ok(dir.join(format!("{id}.md")))
}

fn encode(mut doc:Value)->Result<String,String>{
 let key=if doc["snapshot"].is_string(){"snapshot"}else{"body"};
 let body=doc.as_object_mut().ok_or("格式错误")?.remove(key).ok_or("缺少正文")?;
 doc["contentKey"]=key.into();
 let meta=serde_json::to_string(&doc).map_err(|e|e.to_string())?.replace("-->","--\\u003e");
 Ok(format!("<!-- promptdeck {meta} -->\n{}",body.as_str().ok_or("正文格式错误")?))
}

fn decode(text:&str)->Result<Value,String>{
 let (head,body)=text.split_once('\n').ok_or("缺少正文")?;
 let mut doc:Value=serde_json::from_str(head.trim_end().strip_prefix("<!-- promptdeck ").and_then(|s|s.strip_suffix(" -->")).ok_or("缺少元数据")?).map_err(|e|e.to_string())?;
 let key=doc.as_object_mut().ok_or("格式错误")?.remove("contentKey").ok_or("缺少类型")?;
 match key.as_str(){Some("snapshot")=>doc["snapshot"]=body.into(),Some("body")=>doc["body"]=body.into(),_=>return Err("记录类型无效".into())}
 Ok(doc)
}

#[tauri::command]
pub fn records()->Result<Vec<Value>,String>{
 let dir=root();
 fs::create_dir_all(&dir).map_err(|e|e.to_string())?;
 let mut rows=vec![];
 for entry in fs::read_dir(&dir).map_err(|e|e.to_string())?{
 let path=entry.map_err(|e|e.to_string())?.path();
 if path.extension().is_none_or(|e|e!="md"){continue}
 let id=path.file_stem().and_then(|n|n.to_str()).unwrap_or("");
 if file_at(&dir,id).is_err(){continue}
 let text=fs::read_to_string(&path).map_err(|e|e.to_string())?;
 let doc=decode(&text).map_err(|e|format!("{id}：{e}"))?;
 if doc["id"]!=id{return Err(format!("记录 ID 不一致 {id}"))}
 rows.push(doc)
 }
 Ok(rows)
}

fn store(dir:&Path,doc:Value)->Result<(),String>{
 fs::create_dir_all(dir).map_err(|e|e.to_string())?;
 let dest=file_at(dir,doc["id"].as_str().ok_or("缺少 ID")?)?;
 let tmp=dest.with_extension("tmp");
 fs::write(&tmp,encode(doc)?).map_err(|e|e.to_string())?;
 fs::rename(tmp,dest).map_err(|e|e.to_string())
}
#[tauri::command]
pub fn save_record(doc:Value)->Result<(),String>{
 let _lock=WRITE.lock().map_err(|_|"写入锁异常")?;
 store(&root(),doc)
}
#[tauri::command]
pub fn remove_record(id:String)->Result<(),String>{
 let _lock=WRITE.lock().map_err(|_|"写入锁异常")?;
 let path=file_at(&root(),&id)?;
 if path.exists(){fs::remove_file(path).map_err(|e|e.to_string())?}
 Ok(())
}

#[test]
fn history_survives_overwrite(){
 let dir=std::env::temp_dir().join(format!("pd-snapshot-{}",std::process::id()));
 fs::create_dir_all(&dir).unwrap();
 let source=dir.join("交接.md");
 fs::write(&source,"# 第一版\n旧内容").unwrap();
 let id="12345678-1234-1234-1234-123456789012";
 let doc=serde_json::json!({"id":id,"body":"原始回复 -->\n一","snapshot":read_source(source.to_string_lossy().into()).unwrap()});
 store(&dir,doc.clone()).unwrap();
 fs::write(&source,"第二版").unwrap();
 let saved=file_at(&dir,id).unwrap();
 assert_eq!(decode(&fs::read_to_string(&saved).unwrap()).unwrap(),doc);
 assert_eq!(read_source(source.to_string_lossy().into()).unwrap(),"第二版");
 assert!(file_at(&dir,"../outside").is_err());
 fs::remove_file(saved).unwrap();fs::remove_file(source).unwrap();fs::remove_dir(dir).unwrap();
}
#[tauri::command]
pub fn reveal_record_source(path: String) -> Result<(), String> {
    let input = Path::new(&path);
    if !input.is_absolute() || path.starts_with(r"\\") || path.starts_with("//") {
        return Err("请选择本机绝对路径".into());
    }
    let target = if input.is_dir() {
        input
    } else if input.is_file() {
        input.parent().ok_or("没有上级目录")?
    } else {
        return Err("找不到原路径".into());
    };
    #[cfg(windows)]
    {
        std::process::Command::new("explorer.exe")
            .arg(target)
            .spawn()
            .map_err(|e| e.to_string())?;
        Ok(())
    }
    #[cfg(not(windows))]
    Err("当前平台暂不支持".into())
}
