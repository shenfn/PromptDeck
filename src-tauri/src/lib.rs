//! PromptDeck M1：正式面板 + 指令数据读取 + 热更新
use std::io::Write;
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use enigo::{
    Direction::{Click, Press, Release},
    Enigo, Key, Keyboard, Settings as EnigoSettings,
};
use serde::Serialize;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

mod store;

#[cfg(windows)]
mod win;

const PANEL_WIDTH: f64 = 680.0;
const PANEL_TOP_RATIO: f64 = 0.16;

#[derive(Clone, Serialize, Default)]
struct TargetInfo {
    hwnd: isize,
    pid: u32,
    elevated: bool,
}

#[derive(Default)]
struct AppState {
    target: Mutex<Option<TargetInfo>>,
    shown_at: Mutex<Option<Instant>>,
}

pub fn log_line(msg: &str) {
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let _ = std::fs::create_dir_all(store::appdata_dir());
    if let Ok(mut f) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(store::appdata_dir().join("app.log"))
    {
        let _ = writeln!(f, "[{}] {}", ts, msg);
    }
}

#[tauri::command]
fn list_prompts() -> Vec<store::Prompt> {
    store::load_prompts()
}

#[tauri::command]
fn get_context(state: State<'_, AppState>) -> serde_json::Value {
    let target = state.target.lock().unwrap().clone().unwrap_or_default();
    serde_json::json!({
        "target": target,
        "sharedDir": store::shared_dir().to_string_lossy(),
    })
}

#[tauri::command]
fn record_use(id: String) {
    store::record_use(&id);
}

/// 把面板提到前台（托盘点击 / 热键唤起共用）
fn show_panel(app: &AppHandle) {
    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    let state = app.state::<AppState>();
    *state.shown_at.lock().unwrap() = Some(Instant::now());
    let own = win.hwnd().map(|h| h.0 as isize).unwrap_or(0);
    #[cfg(windows)]
    {
        let fg = win::foreground_window();
        log_line(&format!("show_panel; fg={} own={}", fg, own));
        if fg != 0 && fg != own {
            let pid = win::window_pid(fg);
            let elevated = win::target_is_higher_integrity(pid);
            let info = TargetInfo {
                hwnd: fg,
                pid,
                elevated,
            };
            log_line(&format!(
                "show; captured hwnd={} pid={} elevated={}",
                info.hwnd, info.pid, info.elevated
            ));
            *state.target.lock().unwrap() = Some(info);
        }
    }
    // 屏幕上方居中（参考 Win+V 位置）
    #[cfg(windows)]
    log_line(&format!(
        "pos: {}",
        win::position_top_center(own, PANEL_TOP_RATIO)
    ));
    #[cfg(not(windows))]
    if let Ok(Some(m)) = win.primary_monitor() {
        let sz = m.size();
        let sf = m.scale_factor();
        let x = (sz.width as f64 / sf - PANEL_WIDTH) / 2.0;
        let y = (sz.height as f64 / sf) * PANEL_TOP_RATIO;
        let _ = win.set_position(tauri::LogicalPosition::new(x, y));
    }
    let _ = win.show();
    #[cfg(windows)]
    let ok = win::force_foreground(own);
    #[cfg(not(windows))]
    let ok = win.set_focus().is_ok();
    // 把键盘焦点交给 webview，否则按键到不了前端
    let webview_focus = win.as_ref().set_focus().is_ok();
    log_line(&format!("shown; foreground_ok={ok} webview_focus={webview_focus}"));
    let _ = app.emit("panel-shown", ());
}

/// 隐藏面板并还原焦点
fn hide_panel_internal(app: &AppHandle) {
    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    let _ = win.hide();
    let state = app.state::<AppState>();
    let target = state.target.lock().unwrap().clone();
    if let Some(t) = target {
        #[cfg(windows)]
        let ok = win::restore_focus(t.hwnd);
        #[cfg(not(windows))]
        let ok = false;
        log_line(&format!("hide; restore_focus={ok}"));
    }
}

fn on_hotkey(app: &AppHandle) {
    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    let visible = win.is_visible().unwrap_or(false);
    let focused = win.is_focused().unwrap_or(false);
    if visible && focused {
        hide_panel_internal(app);
        return;
    }
    show_panel(app);
}

/// 隐藏面板 → 还焦点 → 写剪贴板 → 模拟 Ctrl+V（失败/管理员窗口自动降级只复制）
#[tauri::command]
fn execute_prompt(app: AppHandle, id: String, text: String, mode: String) -> String {
    let state = app.state::<AppState>();
    let target = state.target.lock().unwrap().clone().unwrap_or_default();
    let win = app.get_webview_window("main");

    if let Some(w) = &win {
        let _ = w.hide();
    }
    std::thread::sleep(Duration::from_millis(80));

    #[cfg(windows)]
    let focus_ok = win::restore_focus(target.hwnd);
    #[cfg(not(windows))]
    let focus_ok = false;

    std::thread::sleep(Duration::from_millis(70));

    let clip_res = app.clipboard().write_text(text.clone());

    let mut pasted = false;
    let mut note = String::new();

    if mode == "paste" {
        if target.elevated {
            note = "target is elevated (UIPI): degraded to copy only".into();
        } else {
            match Enigo::new(&EnigoSettings::default()) {
                Ok(mut enigo) => {
                    let a = enigo.key(Key::Control, Press);
                    let b = enigo.key(Key::Unicode('v'), Click);
                    let c = enigo.key(Key::Control, Release);
                    match (a, b, c) {
                        (Ok(_), Ok(_), Ok(_)) => pasted = true,
                        _ => note = "enigo key send failed".into(),
                    }
                }
                Err(e) => note = format!("enigo init failed: {e:?}"),
            }
        }
    } else {
        note = "copy only".into();
    }

    store::record_use(&id);

    let summary = format!(
        "exec id={} mode={} chars={} focus_ok={} clipboard_ok={} pasted={} target(pid={}, elevated={}) {}",
        id,
        mode,
        text.chars().count(),
        focus_ok,
        clip_res.is_ok(),
        pasted,
        target.pid,
        target.elevated,
        note
    );
    log_line(&summary);
    summary
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(AppState::default())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        on_hotkey(app);
                    }
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            list_prompts,
            get_context,
            record_use,
            execute_prompt,
            hide_panel_cmd,
            js_log,
            save_prompt,
            delete_prompt,
            load_projects,
            save_projects,
            set_active_project,
            render_context,
            open_manager,
            export_json,
            import_json,
            export_markdown,
            import_markdown
        ])
        .setup(|app| {
            for n in store::ensure_shared() {
                log_line(&format!("store: {n}"));
            }
            if let Some(n) = store::ensure_projects() {
                log_line(&format!("store: {n}"));
            }
            log_line(&format!(
                "shared dir = {}",
                store::shared_dir().to_string_lossy()
            ));

            match app.global_shortcut().register("Ctrl+Alt+Space") {
                Ok(_) => log_line("hotkey registered: Ctrl+Alt+Space"),
                Err(e) => log_line(&format!("hotkey register FAILED: {e:?}")),
            }

            // 托盘：常驻后台
            let show_item = MenuItem::with_id(app, "show", "显示面板", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "退出 PromptDeck", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_item, &quit_item])?;
            TrayIconBuilder::with_id("tray")
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip("PromptDeck · Ctrl+Alt+Space")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => show_panel(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_panel(tray.app_handle());
                    }
                })
                .build(app)?;

            // 点关闭（Alt+F4）= 隐藏到托盘，不退出；失焦（点面板外空白处）= 直接隐藏
            if let Some(win) = app.get_webview_window("main") {
                let w = win.clone();
                let handle = app.handle().clone();
                win.on_window_event(move |event| match event {
                    WindowEvent::CloseRequested { api, .. } => {
                        api.prevent_close();
                        let _ = w.hide();
                        log_line("window close intercepted -> hidden");
                    }
                    WindowEvent::Focused(false) => {
                        // 注意：WebView2 内部输入框获焦时，顶层 HWND 也会收到失焦；
                        // 真正的“点到外部”只能看 GetForegroundWindow 是否已不是自己。
                        let st = handle.state::<AppState>();
                        let recently_shown = st
                            .shown_at
                            .lock()
                            .unwrap()
                            .map(|t| t.elapsed().as_millis() < 350)
                            .unwrap_or(false);
                        if recently_shown {
                            return;
                        }
                        let h2 = handle.clone();
                        let w2 = w.clone();
                        std::thread::spawn(move || {
                            std::thread::sleep(Duration::from_millis(120));
                            let st = h2.state::<AppState>();
                            let still_recent = st
                                .shown_at
                                .lock()
                                .unwrap()
                                .map(|t| t.elapsed().as_millis() < 450)
                                .unwrap_or(false);
                            if still_recent || !w2.is_visible().unwrap_or(false) {
                                return;
                            }
                            let own = w2.hwnd().map(|h| h.0 as isize).unwrap_or(0);
                            #[cfg(windows)]
                            let fg = win::foreground_window();
                            #[cfg(not(windows))]
                            let fg = 0;
                            if fg != own {
                                let _ = w2.hide();
                                log_line(&format!("blur -> hidden; fg={} own={}", fg, own));
                            }
                        });
                    }
                    _ => {}
                });
            }

            // 管理中心窗口：关闭 = 隐藏（保留 webview，下次秒开）
            if let Some(m) = app.get_webview_window("manager") {
                let mw = m.clone();
                m.on_window_event(move |event| {
                    if let WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                        let _ = mw.hide();
                    }
                });
            }

            // 热更新：每 700ms 比对 prompts / projects.json 签名，变化则通知前端重载
            let handle = app.handle().clone();
            let mut last = store::signature();
            std::thread::spawn(move || loop {
                std::thread::sleep(Duration::from_millis(700));
                let sig = store::signature();
                if sig != last {
                    last = sig;
                    log_line("prompts changed -> frontend reload");
                    let _ = handle.emit("prompts-changed", ());
                }
            });

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[tauri::command]
fn js_log(msg: String) {
    log_line(&format!("js: {msg}"));
}

// ============ M2：指令写入 / 项目档案 / 变量上下文 / 管理中心 / 导入导出 ============

#[tauri::command]
fn save_prompt(input: store::PromptInput) -> Result<store::Prompt, String> {
    store::save_prompt(input)
}

#[tauri::command]
fn delete_prompt(id: String) -> Result<(), String> {
    store::delete_prompt(&id)
}

#[tauri::command]
fn load_projects() -> Vec<store::Project> {
    store::load_projects()
}

#[tauri::command]
fn save_projects(projects: Vec<store::Project>) -> Result<(), String> {
    store::save_projects(&projects)
}

#[tauri::command]
fn set_active_project(id: String) {
    store::set_active_project(&id);
}

/// 变量渲染所需的上下文（项目按当前平台取路径）
#[tauri::command]
fn render_context(app: AppHandle) -> serde_json::Value {
    #[cfg(windows)]
    let platform = "windows";
    #[cfg(target_os = "macos")]
    let platform = "macos";
    #[cfg(all(not(windows), not(target_os = "macos")))]
    let platform = "linux";

    let projects = store::load_projects();
    let active = store::active_project_id();
    let proj = projects.iter().find(|p| p.id == active).cloned();
    let (workspace, context) = match &proj {
        Some(p) => {
            let pp = if platform == "macos" {
                &p.paths.macos
            } else {
                &p.paths.windows
            };
            (pp.workspace.clone(), pp.context_paths.join("、"))
        }
        None => (String::new(), String::new()),
    };
    let clipboard = app.clipboard().read_text().unwrap_or_default();
    serde_json::json!({
        "platform": platform,
        "clipboard": clipboard,
        "activeProjectId": active,
        "project": proj.as_ref().map(|p| serde_json::json!({"id": p.id, "name": p.name})),
        "workspace": workspace,
        "context": context,
        "sharedDir": store::shared_dir().to_string_lossy(),
    })
}

#[tauri::command]
fn open_manager(app: AppHandle) -> Result<(), String> {
    let w = app
        .get_webview_window("manager")
        .ok_or("manager window not found")?;
    w.show().map_err(|e| e.to_string())?;
    #[cfg(windows)]
    if let Ok(h) = w.hwnd() {
        log_line(&format!("manager {}", win::position_center(h.0 as isize)));
    }
    w.set_focus().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn export_json(path: String) -> Result<String, String> {
    store::export_json(&path)
}

#[tauri::command]
fn import_json(path: String) -> Result<String, String> {
    store::import_json(&path)
}

#[tauri::command]
fn export_markdown(dir: String) -> Result<String, String> {
    store::export_markdown(&dir)
}

#[tauri::command]
fn import_markdown(dir: String) -> Result<String, String> {
    store::import_markdown(&dir)
}

#[tauri::command]
fn hide_panel_cmd(app: AppHandle) {
    hide_panel_internal(&app);
}
