//! 待办：独立任务（随手记里的复选框任务由前端从记录正文解析，不在这里重复存）
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::PathBuf,
    sync::Mutex,
};
use tauri::{AppHandle, Emitter};

static LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone, Serialize, Deserialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Todo {
    pub id: String,
    pub text: String,
    #[serde(default)]
    pub done: bool,
    #[serde(default)]
    pub project: String,
    #[serde(default)]
    pub created_at: u64,
    #[serde(default)]
    pub done_at: u64,
}

fn path() -> PathBuf {
    crate::store::shared_dir().join("todos.json")
}

fn load_raw() -> Vec<Todo> {
    fs::read_to_string(path())
        .ok()
        .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
        .and_then(|v| v.get("todos").cloned())
        .and_then(|t| serde_json::from_value::<Vec<Todo>>(t).ok())
        .unwrap_or_default()
}

fn save_all(app: &AppHandle, todos: &[Todo]) -> Result<(), String> {
    let p = path();
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = p.with_extension("json.tmp");
    let text = serde_json::to_string_pretty(&serde_json::json!({ "todos": todos }))
        .map_err(|e| e.to_string())?;
    fs::write(&tmp, text).map_err(|e| e.to_string())?;
    fs::rename(tmp, p).map_err(|e| e.to_string())?;
    let _ = app.emit("todos-changed", ());
    Ok(())
}

#[tauri::command]
pub fn todos_load() -> Vec<Todo> {
    load_raw()
}

#[tauri::command]
pub fn todo_add(app: AppHandle, text: String, project: String) -> Result<Todo, String> {
    let text = text.trim().to_string();
    if text.is_empty() {
        return Err("待办内容不能为空".into());
    }
    if text.chars().count() > 500 {
        return Err("待办内容过长（上限 500 字）".into());
    }
    let _g = LOCK.lock().map_err(|_| "todos lock")?;
    let mut all = load_raw();
    let todo = Todo {
        id: crate::store::new_uuid(),
        text,
        done: false,
        project: project.trim().to_string(),
        created_at: crate::store::now_ms(),
        done_at: 0,
    };
    all.insert(0, todo.clone());
    save_all(&app, &all)?;
    Ok(todo)
}

#[tauri::command]
pub fn todo_update(
    app: AppHandle,
    id: String,
    done: Option<bool>,
    text: Option<String>,
    project: Option<String>,
) -> Result<Todo, String> {
    let _g = LOCK.lock().map_err(|_| "todos lock")?;
    let mut all = load_raw();
    let item = all.iter_mut().find(|t| t.id == id).ok_or("待办不存在")?;
    if let Some(d) = done {
        item.done = d;
        item.done_at = if d { crate::store::now_ms() } else { 0 };
    }
    if let Some(t) = text {
        let t = t.trim().to_string();
        if t.is_empty() {
            return Err("待办内容不能为空".into());
        }
        item.text = t.chars().take(500).collect();
    }
    if let Some(p) = project {
        item.project = p.trim().to_string();
    }
    let updated = item.clone();
    save_all(&app, &all)?;
    Ok(updated)
}

#[tauri::command]
pub fn todo_remove(app: AppHandle, id: String) -> Result<(), String> {
    let _g = LOCK.lock().map_err(|_| "todos lock")?;
    let mut all = load_raw();
    let before = all.len();
    all.retain(|t| t.id != id);
    if all.len() != before {
        save_all(&app, &all)?;
    }
    Ok(())
}
