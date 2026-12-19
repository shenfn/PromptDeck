//! 数据层：共享资产目录（prompts/*.md）与设备本地配置（%APPDATA%\PromptDeck）
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Prompt {
    pub id: String,
    pub title: String,
    pub category: String,
    pub tags: Vec<String>,
    pub pinned: bool,
    pub order: i32,
    pub shortcut: String,
    pub body: String,
    pub use_count: u32,
    pub last_used_at: u64,
    #[serde(default)]
    pub file: String,
}

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub shared_dir: String,
    #[serde(default)]
    pub active_project_id: String,
}

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PlatformPaths {
    #[serde(default)]
    pub workspace: String,
    #[serde(default)]
    pub context_paths: Vec<String>,
}

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProjectPaths {
    #[serde(default)]
    pub windows: PlatformPaths,
    #[serde(default)]
    pub macos: PlatformPaths,
}

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub paths: ProjectPaths,
    #[serde(default)]
    pub parent_id: String,
    #[serde(default)]
    pub notes: Vec<String>,
}

/// 管理中心保存指令时的输入
#[derive(Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PromptInput {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub order: i32,
    #[serde(default)]
    pub shortcut: String,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub file: String,
}

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct StatEntry {
    use_count: u32,
    last_used_at: u64,
}

pub fn appdata_dir() -> PathBuf {
    // Windows: %APPDATA%\PromptDeck；macOS: ~/Library/Application Support/PromptDeck
    #[cfg(windows)]
    let base = std::env::var("APPDATA").unwrap_or_else(|_| ".".into());
    #[cfg(target_os = "macos")]
    let base = format!(
        "{}/Library/Application Support",
        std::env::var("HOME").unwrap_or_else(|_| ".".into())
    );
    #[cfg(all(not(windows), not(target_os = "macos")))]
    let base = format!(
        "{}/.config",
        std::env::var("HOME").unwrap_or_else(|_| ".".into())
    );
    PathBuf::from(base).join("PromptDeck")
}

pub fn settings_path() -> PathBuf {
    appdata_dir().join("settings.json")
}

pub fn stats_path() -> PathBuf {
    appdata_dir().join("stats.json")
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

static UUID_COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// 本机唯一 ID（36 位 uuid 形状）：时间 + 进程号 + 递增计数混合，避免额外依赖
pub fn new_uuid() -> String {
    use std::sync::atomic::Ordering;
    let n = UUID_COUNTER.fetch_add(1, Ordering::Relaxed);
    let t = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    let mut x = t ^ n.wrapping_mul(0x9E37_79B9_7F4A_7C15) ^ ((std::process::id() as u64) << 32);
    if x == 0 {
        x = 0x1234_5678_9ABC_DEF0;
    }
    let mut next = move || {
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        x.wrapping_mul(0x2545_F491_4F6C_DD1D)
    };
    let a = next();
    let b = next();
    format!(
        "{:08x}-{:04x}-4{:03x}-{:04x}-{:012x}",
        a as u32,
        (a >> 32) as u16,
        ((a >> 48) as u16) & 0x0fff,
        ((b as u16) & 0x3fff) | 0x8000,
        (b >> 16) & 0x0000_ffff_ffff_ffff
    )
}

/// 共享资产目录：环境变量 PROMPTDECK_DATA > settings.json > 默认 Documents\PromptDeck-Data
pub fn shared_dir() -> PathBuf {
    if let Ok(d) = std::env::var("PROMPTDECK_DATA") {
        if !d.trim().is_empty() {
            return PathBuf::from(d);
        }
    }
    if let Ok(txt) = fs::read_to_string(settings_path()) {
        if let Ok(s) = serde_json::from_str::<Settings>(&txt) {
            if !s.shared_dir.trim().is_empty() {
                return PathBuf::from(s.shared_dir);
            }
        }
    }
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_else(|_| ".".into());
    let dir = PathBuf::from(home)
        .join("Documents")
        .join("PromptDeck-Data");
    let _ = fs::create_dir_all(appdata_dir());
    let s = Settings {
        shared_dir: dir.to_string_lossy().to_string(),
        active_project_id: String::new(),
    };
    let _ = fs::write(
        settings_path(),
        serde_json::to_string_pretty(&s).unwrap_or_default(),
    );
    dir
}

pub fn prompts_dir() -> PathBuf {
    shared_dir().join("prompts")
}

/// 首次运行：创建目录并写入示例指令（目录里已有任意 .md 则不动）
pub fn ensure_shared() -> Vec<String> {
    let mut notes = Vec::new();
    let pdir = prompts_dir();
    if let Err(e) = fs::create_dir_all(&pdir) {
        notes.push(format!("create prompts dir failed: {e}"));
        return notes;
    }
    let has_md = fs::read_dir(&pdir)
        .map(|rd| {
            rd.flatten()
                .any(|e| e.path().extension().map(|x| x == "md").unwrap_or(false))
        })
        .unwrap_or(false);
    if !has_md {
        for (name, text) in SAMPLES {
            let _ = fs::write(pdir.join(name), text);
        }
        notes.push("seeded sample prompts".into());
    }
    notes
}

const SAMPLES: &[(&str, &str)] = &[
    (
        "项目交接文档.md",
        "---\nid: handover-doc\ntitle: 生成项目交接文档\ncategory: 文档\ntags: [交接, 文档, 协作]\npinned: true\norder: 10\nshortcut: F1\n---\n生成一份完整的项目交接文档。\n\n要求：\n- 使用中文。\n- 保存到工作区：{{workspace}}\n- 当前项目：{{project}}\n- 相关上下文：{{context}}\n- 说明项目当前进度（已完成 / 未完成 / 风险）。\n- 给出相关代码、文档、上下文的实际路径。\n- 说明下一步工作与验收要求。\n- 结论必须基于实际源码和文件，不要臆测。\n",
    ),
    (
        "代码审查.md",
        "---\nid: code-review\ntitle: 代码审查\ncategory: 代码审查\ntags: [审查, 风险, 规范]\norder: 20\nshortcut: F2\n---\n请对本次改动做一次代码审查，重点关注：\n\n- 正确性与边界条件。\n- 异常路径与错误处理。\n- 测试覆盖是否足够。\n- 是否有更简单的实现方式。\n\n输出：按严重程度排序的问题清单，每条给出文件与行号，并说明理由。不要修改代码。\n",
    ),
    (
        "先分析再修改.md",
        "---\nid: analyze-first\ntitle: 先分析再修改\ncategory: 协作\ntags: [分析, 最小修改]\norder: 30\nshortcut: F3\n---\n先不要修改代码。请先分析问题并给出根因，再提出最小可行的修改方案。\n\n要求：\n- 先说清楚“为什么”会出问题。\n- 列出涉及的调用方和影响范围。\n- 给出方案后再等我的确认。\n",
    ),
    (
        "完成后先测试.md",
        "---\nid: test-after-change\ntitle: 完成后先测试\ncategory: 测试\ntags: [测试, 验收]\norder: 40\nshortcut: F4\n---\n完成修改后，请先运行相关测试并汇报实际结果。\n\n要求：\n- 说明跑了哪些测试、怎么跑的、实际输出是什么。\n- 区分“已验证 / 未验证 / 风险”。\n- 不要在没有运行验证的情况下宣布完成。\n",
    ),
    (
        "基于证据不要臆测.md",
        "---\nid: no-guess\ntitle: 不要臆测（基于证据）\ncategory: 协作\ntags: [证据, 结论]\norder: 50\nshortcut: F5\n---\n所有结论必须基于实际代码、文件或执行结果，不要臆测。\n\n要求：\n- 区分“事实 / 推测 / 观点”，推测要明确标注。\n- 引用结论时给出实际路径或命令输出。\n- 信息不足时直接说明缺口，不要编造。\n",
    ),
    (
        "中文回答.md",
        "---\nid: reply-zh\ntitle: 始终中文回答\ncategory: 快捷短语\ntags: [中文]\norder: 90\n---\n请始终使用中文回答。\n",
    ),
];

fn unquote(v: &str) -> String {
    let v = v.trim();
    let v = v
        .strip_prefix('"')
        .and_then(|x| x.strip_suffix('"'))
        .or_else(|| v.strip_prefix('\'').and_then(|x| x.strip_suffix('\'')))
        .unwrap_or(v);
    v.trim().to_string()
}

fn parse_list(v: &str) -> Vec<String> {
    let v = v.trim();
    let inner = v
        .strip_prefix('[')
        .and_then(|x| x.strip_suffix(']'))
        .unwrap_or(v);
    inner
        .split(',')
        .map(|s| unquote(s))
        .filter(|s| !s.is_empty())
        .collect()
}

/// 极简 frontmatter 解析：支持 key: value 与 [a, b] 数组，未识别的键忽略
pub fn parse_markdown(text: &str) -> (HashMap<String, String>, String) {
    let mut fm = HashMap::new();
    let normalized = text.replace("\r\n", "\n");
    if !normalized.starts_with("---\n") {
        return (fm, normalized);
    }
    let rest = &normalized[4..];
    let Some(end) = rest.find("\n---") else {
        return (fm, normalized);
    };
    let head = &rest[..end];
    for line in head.lines() {
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim().to_lowercase();
            if key.is_empty() {
                continue;
            }
            fm.insert(key, v.trim().to_string());
        }
    }
    let mut body = rest[end + 4..].to_string();
    while body.starts_with("---") {
        body.remove(0);
    }
    if body.starts_with('\n') {
        body.remove(0);
    }
    (fm, body)
}

fn read_stats() -> HashMap<String, StatEntry> {
    fs::read_to_string(stats_path())
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

fn write_json_atomic(path: &Path, json: &str) {
    let tmp = path.with_extension("json.tmp");
    if fs::write(&tmp, json).is_ok() {
        let _ = fs::rename(&tmp, path);
    }
}

pub fn record_use(id: &str) {
    let mut stats = read_stats();
    let e = stats.entry(id.to_string()).or_default();
    e.use_count += 1;
    e.last_used_at = now_ms();
    let _ = fs::create_dir_all(appdata_dir());
    if let Ok(json) = serde_json::to_string_pretty(&stats) {
        write_json_atomic(&stats_path(), &json);
    }
}

pub fn load_prompts() -> Vec<Prompt> {
    let stats = read_stats();
    let mut out = Vec::new();
    let Ok(rd) = fs::read_dir(prompts_dir()) else {
        return out;
    };
    for entry in rd.flatten() {
        let path = entry.path();
        if path.extension().map(|x| x != "md").unwrap_or(true) {
            continue;
        }
        let Ok(text) = fs::read_to_string(&path) else {
            continue;
        };
        let stem = path
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        let (fm, body) = parse_markdown(&text);
        let id = fm
            .get("id")
            .map(|v| unquote(v))
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| stem.clone());
        let title = fm
            .get("title")
            .map(|v| unquote(v))
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| stem.clone());
        let category = fm
            .get("category")
            .map(|v| unquote(v))
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| "未分类".to_string());
        let tags = fm.get("tags").map(|v| parse_list(v)).unwrap_or_default();
        let pinned = fm
            .get("pinned")
            .map(|v| unquote(v) == "true")
            .unwrap_or(false);
        let order = fm
            .get("order")
            .and_then(|v| unquote(v).parse::<i32>().ok())
            .unwrap_or(999);
        let shortcut = fm
            .get("shortcut")
            .map(|v| unquote(v))
            .unwrap_or_default()
            .to_uppercase();
        let st = stats.get(&id).cloned().unwrap_or_default();
        let file_name = path
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        out.push(Prompt {
            id,
            title,
            category,
            tags,
            pinned,
            order,
            shortcut,
            body: body.trim_end().to_string(),
            use_count: st.use_count,
            last_used_at: st.last_used_at,
            file: file_name,
        });
    }
    out
}

/// 目录签名（文件名 + 大小 + 修改时间），用于热更新轮询
pub fn signature() -> String {
    let mut parts: Vec<String> = Vec::new();
    if let Ok(rd) = fs::read_dir(prompts_dir()) {
        for e in rd.flatten() {
            let p = e.path();
            if p.extension().map(|x| x != "md").unwrap_or(true) {
                continue;
            }
            let name = p
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_default();
            let meta = e.metadata().ok();
            let len = meta.as_ref().map(|m| m.len()).unwrap_or(0);
            let mtime = meta
                .as_ref()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis())
                .unwrap_or(0);
            parts.push(format!("{name}|{len}|{mtime}"));
        }
    }
    if let Ok(meta) = fs::metadata(projects_path()) {
        let mtime = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis())
            .unwrap_or(0);
        parts.push(format!("projects.json|{}|{mtime}", meta.len()));
    }
    parts.sort();
    parts.join("\n")
}

// ============ 项目档案 ============

pub fn projects_path() -> PathBuf {
    shared_dir().join("projects.json")
}

pub fn load_projects() -> Vec<Project> {
    let Ok(txt) = fs::read_to_string(projects_path()) else {
        return Vec::new();
    };
    serde_json::from_str::<serde_json::Value>(&txt)
        .ok()
        .and_then(|v| v.get("projects").cloned())
        .and_then(|p| serde_json::from_value::<Vec<Project>>(p).ok())
        .unwrap_or_default()
}

fn validate_tree(projects: &[Project]) -> Result<(), String> {
    let mut parents = std::collections::HashMap::new();
    for p in projects {
        if p.id.trim().is_empty() || p.name.trim().is_empty() || parents.insert(p.id.as_str(), p.parent_id.as_str()).is_some() {
            return Err("请检查空名称或重复的项目 ID".into());
        }
    }
    for p in projects {
        let mut id = p.parent_id.as_str();
        let mut seen = std::collections::HashSet::new();
        while !id.is_empty() {
            if !seen.insert(id) { return Err("项目不能循环归属".into()); }
            id = *parents.get(id).ok_or("上级项目不存在")?;
        }
    }
    Ok(())
}

#[test]
fn project_tree_compatibility() {
    let mut root: Project = serde_json::from_str(r#"{"id":"a","name":"A"}"#).unwrap();
    let child: Project = serde_json::from_str(r#"{"id":"b","name":"B","parentId":"a"}"#).unwrap();
    assert!(root.parent_id.is_empty());
    assert!(validate_tree(&[root.clone(),child.clone()]).is_ok());
    assert!(validate_tree(&[child.clone()]).is_err());
    root.parent_id = "b".into();
    assert!(validate_tree(&[root,child]).is_err());
}

pub fn save_projects(projects: &[Project]) -> Result<(), String> {
    validate_tree(projects)?;
    fs::create_dir_all(shared_dir()).map_err(|e| e.to_string())?;
    let json = serde_json::json!({ "projects": projects });
    let text = serde_json::to_string_pretty(&json).map_err(|e| e.to_string())?;
    let path = projects_path();
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, text).map_err(|e| e.to_string())?;
    fs::rename(tmp, path).map_err(|e| e.to_string())
}

/// 首次运行：不存在 projects.json 时种一个指向本仓库的示例项目
pub fn ensure_projects() -> Option<String> {
    if projects_path().exists() {
        return None;
    }
    let demo = Project {
        notes: vec![],
        parent_id: String::new(),
        id: "promptdeck".into(),
        name: "PromptDeck".into(),
        paths: ProjectPaths {
            windows: PlatformPaths {
                workspace: "D:\\Apps\\ai-prompt-launcher".into(),
                context_paths: vec!["docs/V1-产品规格.md".into()],
            },
            macos: PlatformPaths {
                workspace: String::new(),
                context_paths: Vec::new(),
            },
        },
    };
    if let Err(e) = save_projects(&[demo]) {
        return Some(format!("seed projects failed: {e}"));
    }
    set_active_project("promptdeck");
    Some("seeded demo project".into())
}

pub fn active_project_id() -> String {
    fs::read_to_string(settings_path())
        .ok()
        .and_then(|t| serde_json::from_str::<Settings>(&t).ok())
        .map(|s| s.active_project_id)
        .unwrap_or_default()
}

pub fn set_active_project(id: &str) {
    let mut s = fs::read_to_string(settings_path())
        .ok()
        .and_then(|t| serde_json::from_str::<Settings>(&t).ok())
        .unwrap_or_default();
    if s.shared_dir.is_empty() {
        s.shared_dir = shared_dir().to_string_lossy().to_string();
    }
    s.active_project_id = id.to_string();
    let _ = fs::create_dir_all(appdata_dir());
    let _ = fs::write(
        settings_path(),
        serde_json::to_string_pretty(&s).unwrap_or_default(),
    );
}

// ============ 指令写入 / 删除 ============

fn fm_quote(v: &str) -> String {
    let v = v.trim();
    if v.contains(':') || v.contains('#') || v.contains('[') || v.contains(']') || v.contains('"') {
        format!("\"{}\"", v.replace('"', "'"))
    } else {
        v.to_string()
    }
}

fn sanitize_filename(s: &str) -> String {
    let cleaned: String = s
        .chars()
        .map(|c| {
            if "\\/:*?\"<>|".contains(c) || c.is_control() {
                '_'
            } else {
                c
            }
        })
        .collect();
    let cleaned = cleaned.trim().trim_matches('.').to_string();
    if cleaned.is_empty() {
        "prompt".to_string()
    } else {
        cleaned
    }
}

fn prompt_file_by_id(id: &str) -> Option<PathBuf> {
    let pdir = prompts_dir();
    let rd = fs::read_dir(&pdir).ok()?;
    for e in rd.flatten() {
        let p = e.path();
        if p.extension().map(|x| x != "md").unwrap_or(true) {
            continue;
        }
        let Ok(t) = fs::read_to_string(&p) else { continue };
        let (fm, _) = parse_markdown(&t);
        if fm.get("id").map(|v| unquote(v) == id).unwrap_or(false) {
            return Some(p);
        }
    }
    None
}

pub fn save_prompt(input: PromptInput) -> Result<Prompt, String> {
    let pdir = prompts_dir();
    fs::create_dir_all(&pdir).map_err(|e| e.to_string())?;
    let mut target: Option<PathBuf> = None;
    if !input.file.trim().is_empty() {
        let p = pdir.join(input.file.trim());
        if p.exists() {
            target = Some(p);
        }
    }
    if target.is_none() && !input.id.trim().is_empty() {
        target = prompt_file_by_id(input.id.trim());
    }
    let id = if input.id.trim().is_empty() {
        format!("p-{}", now_ms())
    } else {
        input.id.trim().to_string()
    };
    let path = match target {
        Some(p) => p,
        None => {
            let base = sanitize_filename(input.title.trim());
            let mut cand = pdir.join(format!("{base}.md"));
            let mut n = 2;
            while cand.exists() {
                cand = pdir.join(format!("{base}-{n}.md"));
                n += 1;
            }
            cand
        }
    };
    let title = input.title.trim().to_string();
    let category = if input.category.trim().is_empty() {
        "未分类".to_string()
    } else {
        input.category.trim().to_string()
    };
    let tags: Vec<String> = input
        .tags
        .iter()
        .map(|t| t.trim().trim_start_matches('#').to_string())
        .filter(|t| !t.is_empty())
        .collect();
    let order = if input.order <= 0 { 999 } else { input.order };
    let shortcut = input.shortcut.trim().to_uppercase();
    let mut text = String::from("---\n");
    text.push_str(&format!("id: {id}\n"));
    text.push_str(&format!("title: {}\n", fm_quote(&title)));
    text.push_str(&format!("category: {}\n", fm_quote(&category)));
    text.push_str(&format!("tags: [{}]\n", tags.join(", ")));
    text.push_str(&format!("pinned: {}\n", input.pinned));
    text.push_str(&format!("order: {order}\n"));
    if !shortcut.is_empty() {
        text.push_str(&format!("shortcut: {shortcut}\n"));
    }
    text.push_str("---\n");
    text.push_str(input.body.trim_end());
    text.push('\n');
    let tmp = path.with_extension("md.tmp");
    fs::write(&tmp, &text).map_err(|e| e.to_string())?;
    fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
    let file = path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    Ok(Prompt {
        id,
        title,
        category,
        tags,
        pinned: input.pinned,
        order,
        shortcut,
        body: input.body.trim_end().to_string(),
        use_count: 0,
        last_used_at: 0,
        file,
    })
}

pub fn delete_prompt(id: &str) -> Result<(), String> {
    let Some(p) = prompt_file_by_id(id) else {
        return Err(format!("找不到 id={id} 的指令文件"));
    };
    fs::remove_file(&p).map_err(|e| e.to_string())
}

// ============ 导入 / 导出 ============

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportBundle {
    version: u32,
    prompts: Vec<Prompt>,
    projects: Vec<Project>,
}

fn prompt_input_from_md(stem: &str, text: &str) -> (PromptInput, String) {
    let (fm, body) = parse_markdown(text);
    let id = fm
        .get("id")
        .map(|v| unquote(v))
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| stem.to_string());
    let input = PromptInput {
        id: id.clone(),
        title: fm
            .get("title")
            .map(|v| unquote(v))
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| stem.to_string()),
        category: fm
            .get("category")
            .map(|v| unquote(v))
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| "未分类".to_string()),
        tags: fm.get("tags").map(|v| parse_list(v)).unwrap_or_default(),
        pinned: fm.get("pinned").map(|v| unquote(v) == "true").unwrap_or(false),
        order: fm
            .get("order")
            .and_then(|v| unquote(v).parse::<i32>().ok())
            .unwrap_or(999),
        shortcut: fm.get("shortcut").map(|v| unquote(v)).unwrap_or_default(),
        body: body.trim_end().to_string(),
        file: String::new(),
    };
    (input, id)
}

pub fn export_json(path: &str) -> Result<String, String> {
    let bundle = ExportBundle {
        version: 1,
        prompts: load_prompts(),
        projects: load_projects(),
    };
    let json = serde_json::to_string_pretty(&bundle).map_err(|e| e.to_string())?;
    fs::write(path, json).map_err(|e| e.to_string())?;
    Ok(format!(
        "已导出 {} 条指令、{} 个项目 -> {}",
        bundle.prompts.len(),
        bundle.projects.len(),
        path
    ))
}

pub fn import_json(path: &str) -> Result<String, String> {
    let txt = fs::read_to_string(path).map_err(|e| e.to_string())?;
    let bundle: ExportBundle = serde_json::from_str(&txt).map_err(|e| format!("JSON 解析失败: {e}"))?;
    let (mut added, mut updated) = (0, 0);
    for p in bundle.prompts {
        let existed = prompt_file_by_id(&p.id).is_some();
        let input = PromptInput {
            id: p.id,
            title: p.title,
            category: p.category,
            tags: p.tags,
            pinned: p.pinned,
            order: p.order,
            shortcut: p.shortcut,
            body: p.body,
            file: String::new(),
        };
        save_prompt(input)?;
        if existed { updated += 1; } else { added += 1; }
    }
    let mut projects = load_projects();
    let merged = bundle.projects.len();
    for pr in bundle.projects {
        if let Some(ex) = projects.iter_mut().find(|x| x.id == pr.id) { *ex = pr; } else { projects.push(pr); }
    }
    if merged > 0 { save_projects(&projects)?; }
    Ok(format!("导入完成：指令 新增 {added} / 更新 {updated}，项目 {merged} 个"))
}

pub fn export_markdown(dir: &str) -> Result<String, String> {
    let d = PathBuf::from(dir);
    fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    let mut n = 0;
    if let Ok(rd) = fs::read_dir(prompts_dir()) {
        for e in rd.flatten() {
            let p = e.path();
            if p.extension().map(|x| x != "md").unwrap_or(true) {
                continue;
            }
            let name = p.file_name().unwrap_or_default();
            fs::copy(&p, d.join(name)).map_err(|e| e.to_string())?;
            n += 1;
        }
    }
    if projects_path().exists() {
        fs::copy(projects_path(), d.join("projects.json")).map_err(|e| e.to_string())?;
    }
    Ok(format!("已导出 {n} 个 Markdown 文件到 {}", d.display()))
}

pub fn import_markdown(dir: &str) -> Result<String, String> {
    let d = PathBuf::from(dir);
    fs::create_dir_all(prompts_dir()).map_err(|e| e.to_string())?;
    let (mut added, mut updated) = (0, 0);
    for e in fs::read_dir(&d).map_err(|e| e.to_string())?.flatten() {
        let p = e.path();
        if p.extension().map(|x| x != "md").unwrap_or(true) {
            continue;
        }
        let text = fs::read_to_string(&p).map_err(|e| e.to_string())?;
        let stem = p
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        let (input, id) = prompt_input_from_md(&stem, &text);
        let existed = prompt_file_by_id(&id).is_some();
        save_prompt(input)?;
        if existed {
            updated += 1;
        } else {
            added += 1;
        }
    }
    let pj = d.join("projects.json");
    if pj.exists() {
        if let Ok(txt) = fs::read_to_string(&pj) {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&txt) {
                if let Some(arr) = v.get("projects").cloned() {
                    if let Ok(incoming) = serde_json::from_value::<Vec<Project>>(arr) {
                        let mut projects = load_projects();
                        for pr in incoming {
                            if let Some(ex) = projects.iter_mut().find(|x| x.id == pr.id) {
                                *ex = pr;
                            } else {
                                projects.push(pr);
                            }
                        }
                        save_projects(&projects)?;
                    }
                }
            }
        }
    }
    Ok(format!("导入完成：指令 新增 {added} / 更新 {updated}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn m2_store_roundtrip() {
        let tmp = std::env::temp_dir().join(format!("promptdeck-test-{}", now_ms()));
        let data = tmp.join("data");
        let appdata = tmp.join("appdata");
        fs::create_dir_all(&data).unwrap();
        fs::create_dir_all(&appdata).unwrap();
        unsafe {
            std::env::set_var("PROMPTDECK_DATA", &data);
            std::env::set_var("APPDATA", &appdata);
            std::env::set_var("HOME", &appdata);
        }

        // 1. seed + load
        ensure_shared();
        assert_eq!(load_prompts().len(), 6, "seeded 6 samples");

        // 2. save new prompt
        let saved = save_prompt(PromptInput {
            id: String::new(),
            title: "测试指令".into(),
            category: "测试".into(),
            tags: vec!["甲".into(), "乙".into()],
            pinned: true,
            order: 7,
            shortcut: "f3".into(),
            body: "hello {{project}}".into(),
            file: String::new(),
        })
        .expect("save new");
        assert!(saved.file.ends_with(".md"));
        assert_eq!(saved.shortcut, "F3");
        assert!(saved.id.starts_with("p-"));
        assert_eq!(load_prompts().len(), 7);
        let loaded = load_prompts().into_iter().find(|p| p.id == saved.id).unwrap();
        assert_eq!(loaded.title, "测试指令");
        assert_eq!(loaded.tags, vec!["甲".to_string(), "乙".to_string()]);
        assert!(loaded.pinned);
        assert_eq!(loaded.order, 7);

        // 3. update same prompt (title changed, file stays)
        let updated = save_prompt(PromptInput {
            id: saved.id.clone(),
            title: "改名指令".into(),
            category: "测试".into(),
            tags: vec!["丙".into()],
            pinned: false,
            order: 8,
            shortcut: String::new(),
            body: "updated body".into(),
            file: String::new(),
        })
        .expect("update");
        assert_eq!(updated.file, saved.file, "file should not be renamed");
        assert_eq!(load_prompts().len(), 7);
        let loaded = load_prompts().into_iter().find(|p| p.id == saved.id).unwrap();
        assert_eq!(loaded.title, "改名指令");
        assert_eq!(loaded.body, "updated body");
        assert!(loaded.shortcut.is_empty());

        // 4. delete
        delete_prompt(&saved.id).expect("delete");
        assert_eq!(load_prompts().len(), 6);
        assert!(delete_prompt(&saved.id).is_err(), "second delete fails");

        // 5. projects roundtrip
        ensure_projects();
        let projects = load_projects();
        assert_eq!(projects.len(), 1);
        assert_eq!(projects[0].id, "promptdeck");
        assert_eq!(
            projects[0].paths.windows.workspace,
            r"D:\Apps\ai-prompt-launcher"
        );
        assert_eq!(projects[0].paths.windows.context_paths, vec!["docs/V1-产品规格.md"]);
        let mut p2 = projects.clone();
        p2[0].paths.macos.workspace = "/Users/x/pd".into();
        save_projects(&p2).unwrap();
        assert_eq!(load_projects()[0].paths.macos.workspace, "/Users/x/pd");

        // 6. export/import JSON
        let exp = tmp.join("export.json");
        export_json(exp.to_str().unwrap()).expect("export json");
        delete_prompt("handover-doc").unwrap();
        assert_eq!(load_prompts().len(), 5);
        let msg = import_json(exp.to_str().unwrap()).expect("import json");
        assert!(msg.contains("新增 1"), "msg={msg}");
        assert_eq!(load_prompts().len(), 6, "restored after import");
        assert!(load_prompts().iter().any(|p| p.id == "handover-doc"));

        // 7. export/import markdown
        let mddir = tmp.join("md");
        let msg = export_markdown(mddir.to_str().unwrap()).expect("export md");
        assert!(msg.contains("6"), "msg={msg}");
        assert_eq!(
            fs::read_dir(&mddir).unwrap().flatten().filter(|e| e.path().extension().map(|x| x == "md").unwrap_or(false)).count(),
            6
        );
        assert!(mddir.join("projects.json").exists());
        let msg = import_markdown(mddir.to_str().unwrap()).expect("import md");
        assert!(msg.contains("更新 6"), "msg={msg}");
        assert_eq!(load_prompts().len(), 6);

        // 8. no stray tmp files
        let strays: Vec<_> = fs::read_dir(&prompts_dir())
            .unwrap()
            .flatten()
            .filter(|e| e.path().extension().map(|x| x == "tmp").unwrap_or(false))
            .collect();
        assert!(strays.is_empty(), "no .tmp files should remain");

        let _ = fs::remove_dir_all(&tmp);
    }
}
