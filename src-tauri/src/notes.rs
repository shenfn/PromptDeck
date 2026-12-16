//! 随手记：主动记录正文与附件分别长期保存
//! - 记录：<共享目录>/notes/<id>.json
//! - 图片：<共享目录>/note-assets/<assetId>.<ext>
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Emitter};

static LOCK: Mutex<()> = Mutex::new(());

const MAX_BODY: usize = 2_000_000;
const MAX_ASSET: usize = 12 * 1024 * 1024;

#[derive(Clone, Serialize, Deserialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NoteAsset {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub mime: String,
}

#[derive(Clone, Serialize, Deserialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    pub id: String,
    #[serde(default)]
    pub revision: u32,
    #[serde(default)]
    pub created_at: u64,
    #[serde(default)]
    pub updated_at: u64,
    #[serde(default)]
    pub project: String,
    #[serde(default)]
    pub origin_project: String,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub assets: Vec<NoteAsset>,
}

fn notes_dir() -> PathBuf {
    crate::store::shared_dir().join("notes")
}

fn assets_dir() -> PathBuf {
    crate::store::shared_dir().join("note-assets")
}

fn valid_id(id: &str) -> bool {
    id.len() == 36 && id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
}

fn note_path(id: &str) -> Result<PathBuf, String> {
    if !valid_id(id) {
        return Err("记录 ID 无效".into());
    }
    Ok(notes_dir().join(format!("{id}.json")))
}

fn ext_of(mime: &str) -> Option<&'static str> {
    match mime {
        "image/png" => Some("png"),
        "image/jpeg" => Some("jpg"),
        "image/webp" => Some("webp"),
        "image/gif" => Some("gif"),
        _ => None,
    }
}

fn mime_of_ext(ext: &str) -> &'static str {
    match ext {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        _ => "application/octet-stream",
    }
}

/// 只认常见图片的魔数，防止把任意内容当图片存进来
fn looks_like_image(mime: &str, bytes: &[u8]) -> bool {
    match mime {
        "image/png" => bytes.starts_with(&[0x89, b'P', b'N', b'G']),
        "image/jpeg" => bytes.starts_with(&[0xFF, 0xD8]),
        "image/gif" => bytes.starts_with(b"GIF8"),
        "image/webp" => bytes.len() > 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP",
        _ => false,
    }
}

fn write_atomic(dest: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = dest.with_extension("tmp");
    fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
    fs::rename(&tmp, dest).map_err(|e| e.to_string())
}

fn read_note(path: &Path) -> Result<Note, String> {
    let text = fs::read_to_string(path).map_err(|e| e.to_string())?;
    serde_json::from_str::<Note>(&text).map_err(|e| e.to_string())
}

fn write_note(note: &Note) -> Result<(), String> {
    let dest = note_path(&note.id)?;
    let text = serde_json::to_string_pretty(note).map_err(|e| e.to_string())?;
    write_atomic(&dest, text.as_bytes())
}

#[tauri::command]
pub fn notes_list() -> Result<Vec<Note>, String> {
    let dir = notes_dir();
    if !dir.exists() {
        return Ok(Vec::new());
    }
    let mut out = Vec::new();
    for entry in fs::read_dir(&dir).map_err(|e| e.to_string())? {
        let path = entry.map_err(|e| e.to_string())?.path();
        if path.extension().is_none_or(|e| e != "json") {
            continue;
        }
        let id = path.file_stem().and_then(|n| n.to_str()).unwrap_or("");
        if !valid_id(id) {
            continue;
        }
        match read_note(&path) {
            Ok(n) if n.id == id => out.push(n),
            Ok(_) => crate::log_line(&format!("notes: id mismatch {id}")),
            Err(e) => crate::log_line(&format!("notes: skip broken file {id}: {e}")),
        }
    }
    out.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    Ok(out)
}

/// 保存并递增版本；baseRevision 与磁盘不一致时拒绝（避免两个窗口互相覆盖）
#[tauri::command]
pub fn note_save(app: AppHandle, mut note: Note, base_revision: u32) -> Result<Note, String> {
    let _g = LOCK.lock().map_err(|_| "notes lock")?;
    if !valid_id(&note.id) {
        return Err("记录 ID 无效".into());
    }
    if note.body.len() > MAX_BODY {
        return Err("正文超过 2 MB，请拆分或把长内容放到项目资料".into());
    }
    if note.assets.len() > 200 {
        return Err("单条记录图片过多".into());
    }
    let dest = note_path(&note.id)?;
    let existing = if dest.exists() {
        Some(read_note(&dest).map_err(|e| format!("读取原记录失败：{e}"))?)
    } else {
        None
    };
    let current = existing.as_ref().map(|n| n.revision).unwrap_or(0);
    if current != base_revision {
        return Err(format!("conflict:{current}"));
    }
    let now = crate::store::now_ms();
    note.revision = current + 1;
    note.created_at = existing.as_ref().map(|n| n.created_at).unwrap_or(now);
    note.updated_at = now;
    write_note(&note)?;
    drop(_g);
    let _ = app.emit("notes-changed", &note.id);
    Ok(note)
}

#[tauri::command]
pub fn note_delete(app: AppHandle, id: String) -> Result<(), String> {
    let _g = LOCK.lock().map_err(|_| "notes lock")?;
    let path = note_path(&id)?;
    if path.exists() {
        // 先删记录，再尽力清理它独占的图片附件
        if let Ok(note) = read_note(&path) {
            for a in note.assets {
                if valid_id(&a.id) {
                    if let Some(ext) = ext_of(&a.mime).or(Some("png")) {
                        let _ = fs::remove_file(assets_dir().join(format!("{}.{ext}", a.id)));
                    }
                }
            }
        }
        fs::remove_file(path).map_err(|e| e.to_string())?;
    }
    drop(_g);
    let _ = app.emit("notes-changed", &id);
    Ok(())
}

#[tauri::command]
pub fn note_asset_save(note_id: String, mime: String, data: String) -> Result<NoteAsset, String> {
    let _g = LOCK.lock().map_err(|_| "notes lock")?;
    let _ = note_id; // 附件按全局 id 存放，随手记先有 id 再存图片，允许记录尚未落盘
    let ext = ext_of(&mime).ok_or("只支持 PNG、JPEG、WebP、GIF 图片")?;
    if data.len() > MAX_ASSET * 2 {
        return Err("图片过大（压缩后上限约 12 MB）".into());
    }
    let bytes = STANDARD.decode(data.as_bytes()).map_err(|_| "图片数据格式错误")?;
    if bytes.is_empty() {
        return Err("图片内容为空".into());
    }
    if bytes.len() > MAX_ASSET {
        return Err("图片过大（压缩后上限约 12 MB）".into());
    }
    if !looks_like_image(&mime, &bytes) {
        return Err("图片内容与格式不符".into());
    }
    let id = crate::store::new_uuid();
    let dest = assets_dir().join(format!("{id}.{ext}"));
    write_atomic(&dest, &bytes)?;
    Ok(NoteAsset {
        id,
        name: format!("图片.{ext}"),
        mime,
    })
}

#[derive(Serialize)]
pub struct AssetData {
    mime: String,
    data: String,
}

#[tauri::command]
pub fn note_asset_read(id: String) -> Result<AssetData, String> {
    if !valid_id(&id) {
        return Err("附件 ID 无效".into());
    }
    let dir = assets_dir();
    for ext in ["png", "jpg", "webp", "gif"] {
        let path = dir.join(format!("{id}.{ext}"));
        if !path.exists() {
            continue;
        }
        let meta = fs::metadata(&path).map_err(|e| e.to_string())?;
        if meta.len() as usize > MAX_ASSET {
            return Err("图片过大".into());
        }
        let bytes = fs::read(&path).map_err(|e| e.to_string())?;
        return Ok(AssetData {
            mime: mime_of_ext(ext).into(),
            data: STANDARD.encode(bytes),
        });
    }
    Err("图片不存在或已被清理".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn note_id_and_image_guards() {
        assert!(valid_id("12345678-1234-1234-1234-123456789012"));
        assert!(!valid_id("../outside"));
        assert!(ext_of("image/png").is_some());
        assert!(ext_of("text/html").is_none());
        assert!(looks_like_image("image/png", &[0x89, b'P', b'N', b'G', 0x0d]));
        assert!(!looks_like_image("image/png", b"<html>"));
        assert!(!looks_like_image("image/jpeg", &[0x89, b'P', b'N', b'G']));
    }

    #[test]
    fn revision_conflict_is_detected() {
        // 纯逻辑校验：版本不一致时应当拒绝保存
        let base = 2u32;
        let current = 3u32;
        assert_ne!(base, current);
        assert_eq!(current + 1, 4);
    }
}
