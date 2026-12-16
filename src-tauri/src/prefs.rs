//! 偏好设置：%APPDATA%\PromptDeck\prefs.json（轮盘布局、固定项目、最近项目等）
use serde_json::{json, Value};
use std::{fs, path::PathBuf, sync::Mutex};
use tauri::{AppHandle, Emitter};

static LOCK: Mutex<()> = Mutex::new(());

fn path() -> PathBuf {
    crate::store::appdata_dir().join("prefs.json")
}

pub fn load() -> Value {
    fs::read_to_string(path())
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .filter(|v| v.is_object())
        .unwrap_or_else(|| json!({}))
}

fn save_value(v: &Value) -> Result<(), String> {
    let _g = LOCK.lock().map_err(|_| "prefs lock")?;
    fs::create_dir_all(crate::store::appdata_dir()).map_err(|e| e.to_string())?;
    let tmp = path().with_extension("json.tmp");
    fs::write(
        &tmp,
        serde_json::to_string_pretty(v).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    fs::rename(tmp, path()).map_err(|e| e.to_string())
}

/// 切换当前项目时记下最近使用顺序（去重，最多 8 个）
pub fn push_recent_project(id: &str) {
    if id.trim().is_empty() {
        return;
    }
    let mut v = load();
    let mut list: Vec<String> = v
        .get("recentProjects")
        .and_then(|x| x.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|s| s.as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default();
    list.retain(|x| x != id);
    list.insert(0, id.to_string());
    list.truncate(8);
    if let Some(obj) = v.as_object_mut() {
        obj.insert("recentProjects".into(), json!(list));
    } else {
        v = json!({ "recentProjects": list });
    }
    if let Err(e) = save_value(&v) {
        crate::log_line(&format!("prefs: push_recent_project failed: {e}"));
    }
}

#[tauri::command]
pub fn prefs_load() -> Value {
    load()
}

/// 浅合并保存：只覆盖前端提交的键，未提交的键（如最近项目）保持原值
#[tauri::command]
pub fn prefs_save(app: AppHandle, value: Value) -> Result<Value, String> {
    let mut merged = load();
    if let (Some(dst), Some(src)) = (merged.as_object_mut(), value.as_object()) {
        for (k, v) in src {
            dst.insert(k.clone(), v.clone());
        }
    } else {
        return Err("偏好设置格式错误".into());
    }
    save_value(&merged)?;
    let _ = app.emit("prefs-changed", &merged);
    Ok(merged)
}
