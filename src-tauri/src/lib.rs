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

mod inbox;
mod notes;
mod prefs;
mod todos;
mod vault;
mod records;
mod store;

#[cfg(windows)]
mod win;

const PANEL_WIDTH: f64 = 680.0;
const PANEL_HEIGHT: f64 = 520.0;
const PANEL_TOP_RATIO: f64 = 0.16;

/// 全局热键。tauri 的加速键写法里 Alt 在 macOS 上就是 Option 键，所以两个平台用同一串。
const WHEEL_HOTKEY: &str = "Alt+Q";
const PANEL_HOTKEY: &str = "Ctrl+Alt+Space";
/// 给人看的写法：macOS 上叫 Option，不叫 Alt
#[cfg(target_os = "macos")]
const PANEL_HOTKEY_LABEL: &str = "Ctrl+Option+Space";
#[cfg(not(target_os = "macos"))]
const PANEL_HOTKEY_LABEL: &str = "Ctrl+Alt+Space";

/// 粘贴用的修饰键：Windows 是 Ctrl，macOS 是 Command
#[cfg(target_os = "macos")]
const PASTE_MODIFIER: Key = Key::Meta;
#[cfg(not(target_os = "macos"))]
const PASTE_MODIFIER: Key = Key::Control;

/// macOS 上模拟按键需要「辅助功能」授权，没授权时系统会静默丢弃按键
#[cfg(target_os = "macos")]
fn can_send_keys() -> bool {
    #[link(name = "ApplicationServices", kind = "framework")]
    unsafe extern "C" {
        fn AXIsProcessTrusted() -> u8;
    }
    unsafe { AXIsProcessTrusted() != 0 }
}
#[cfg(not(target_os = "macos"))]
fn can_send_keys() -> bool { true }

/// 把 App 从「整体隐藏」状态恢复：macOS 上 execute_prompt 靠隐藏 App 来还焦点，
/// 之后不显式 show 回来，窗口是看不到的。
fn unhide_app(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    let _ = app.show();
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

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
    orbit: Mutex<OrbitRuntime>,
    // 跨窗口请求：窗口还没加载完时事件会丢，所以同时存一份等它来取
    note_req: Mutex<Option<serde_json::Value>>,
    peek_req: Mutex<Option<serde_json::Value>>,
    nav_req: Mutex<Option<serde_json::Value>>,
}

/// 轮盘可见性与热键会话：每次物理按键只处理一次，收起后的松键被吞掉
#[derive(Default)]
struct OrbitRuntime {
    visible: bool,
    key_down: bool,
    swallow_release: bool,
    docked: bool,
    child: String,
    session: u64,
}

/// 记录“打开前的外部前台窗口”，只认别的进程，避免把 PromptDeck 自己的窗口当目标
#[cfg(windows)]
fn capture_target(app: &AppHandle, fg: isize) {
    if fg == 0 || win::window_pid(fg) == std::process::id() {
        return;
    }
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
    *app.state::<AppState>().target.lock().unwrap() = Some(info);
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
fn show_panel(app: &AppHandle) { show_mode(app, false); }

static WHEEL_AVAILABLE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[tauri::command]
fn wheel_available() -> bool {
    WHEEL_AVAILABLE.load(std::sync::atomic::Ordering::Relaxed)
}

fn mode_label(wheel: bool) -> &'static str {
    if wheel { "orbit" } else { "main" }
}

#[tauri::command]
fn orbit_state(app: AppHandle) -> serde_json::Value {
    let st = app.state::<AppState>();
    let (visible, session, docked) = {
        let rt = st.orbit.lock().unwrap();
        (rt.visible, rt.session, rt.docked)
    };
    serde_json::json!({
        "projects": store::load_projects(),
        "active": store::active_project_id(),
        "prefs": prefs::load(),
        "visible": visible,
        "session": session,
        "docked": docked,
    })
}

fn show_mode(app: &AppHandle, wheel: bool) {
    if let Some(win) = app.get_webview_window(mode_label(wheel)) {
        let state = app.state::<AppState>();
        *state.shown_at.lock().unwrap() = Some(Instant::now());
        #[cfg(windows)]
        let own = win.hwnd().map(|h| h.0 as isize).unwrap_or(0);
        let scale = win.scale_factor().unwrap_or(1.0);
        #[cfg(windows)]
        {
            let fg = win::foreground_window();
            capture_target(app, fg);
        }
        if wheel {
            // 轮盘：先隐藏指令面板，按光标所在显示器居中
            if let Some(panel) = app.get_webview_window("main") {
                if panel.is_visible().unwrap_or(false) {
                    let _ = panel.hide();
                }
            }
            place_orbit_window(app, &win);
        } else {
            // 指令面板：轮盘尚未停靠（刚展开、未执行过动作）时让位；已停靠靠左时保留
            if let Some(orbit) = app.get_webview_window("orbit") {
                let docked = {
                    let st = app.state::<AppState>();
                    let rt = st.orbit.lock().unwrap();
                    rt.visible && rt.docked
                };
                if !docked && orbit.is_visible().unwrap_or(false) {
                    let _ = orbit.hide();
                    let st = app.state::<AppState>();
                    let mut rt = st.orbit.lock().unwrap();
                    rt.visible = false;
                    rt.docked = false;
                }
            }
            // 屏幕上方居中，并强制恢复固定尺寸（防止被误当成 rail 子窗口后一直变大）
            #[cfg(windows)]
            log_line(&format!(
                "pos: {}",
                win::position_top_center(own, PANEL_TOP_RATIO, PANEL_WIDTH, PANEL_HEIGHT, scale)
            ));
            #[cfg(not(windows))]
            if let Ok(Some(m)) = win.primary_monitor() {
                let sz = m.size();
                let sf = m.scale_factor();
                let x = (sz.width as f64 / sf - PANEL_WIDTH) / 2.0;
                let y = (sz.height as f64 / sf) * PANEL_TOP_RATIO;
                let _ = win.set_position(tauri::LogicalPosition::new(x, y));
            }
        }
        unhide_app(app);
        let _ = win.show();
        #[cfg(windows)]
        let ok = win::force_foreground(own);
        #[cfg(not(windows))]
        let ok = win.set_focus().is_ok();
        let webview_focus = win.as_ref().set_focus().is_ok();
        log_line(&format!("shown; foreground_ok={ok} webview_focus={webview_focus}"));
        if !wheel {
            let _ = app.emit("panel-shown", false);
        }
    }
}

/// 按显示器可用区调整并定位轮盘窗口：全尺寸居中，或停靠靠左
fn place_orbit_window(app: &AppHandle, win: &tauri::WebviewWindow) -> String {
    #[cfg(windows)]
    {
        let _ = app;
        let scale = win.scale_factor().unwrap_or(1.0);
        let hwnd = win.hwnd().map(|h| h.0 as isize).unwrap_or(0);
        let (wl, wt, wr, wb) = win::work_area_for_cursor();
        let css_w = (wr - wl) as f64 / scale;
        let css_h = (wb - wt) as f64 / scale;
        let (w, h, x, y) = {
            let w = 640.0_f64.min(css_w - 8.0).max(320.0);
            let h = 700.0_f64.min(css_h - 8.0).max(360.0);
            let x = wl + (((wr - wl) as f64 - w * scale) / 2.0) as i32;
            let y = wt + (((wb - wt) as f64 - h * scale) / 2.0) as i32;
            (w, h, x, y)
        };
        let pw = (w * scale).round() as i32;
        let ph = (h * scale).round() as i32;
        let ok = win::place_window(hwnd, x, y, pw, ph);
        let msg = format!(
            "orbit layout full scale={scale} work=({wl},{wt},{wr},{wb}) size={w}x{h} pos=({x},{y}) ok={ok}"
        );
        log_line(&msg);
        msg
    }
    #[cfg(not(windows))]
    {
        let _ = (app, win);
        String::new()
    }
}

/// 隐藏面板并还原焦点
fn hide_panel_internal(app: &AppHandle) {
    if return_from_child(app,"main") { return; }
    hide_mode(app, false);
}

#[tauri::command]
fn hide_orbit(app: AppHandle) {
    let st = app.state::<AppState>();
    {
        let mut rt = st.orbit.lock().unwrap();
        if !rt.visible && !rt.docked {
            return;
        }
        rt.visible = false;
        rt.docked = false;
    }
    detach_child(&app);
    hide_mode(&app, true);
    let _ = app.emit("orbit-hidden", ());
}

// Toolbar owns only the child launched from the current orbit session.
fn detach_child(app: &AppHandle) {
    let child = std::mem::take(&mut app.state::<AppState>().orbit.lock().unwrap().child);
    if !child.is_empty() {
        if let Some(w) = app.get_webview_window(&child) { let _ = w.hide(); }
    }
}

fn return_from_child(app: &AppHandle, label: &str) -> bool {
    if app.state::<AppState>().orbit.lock().unwrap().child != label { return false; }
    orbit_dock(app.clone(), false, None);
    true
}

fn attach_rail(app: &AppHandle, child: &tauri::WebviewWindow) {
    #[cfg(windows)]
    {
        // 面板（main）是固定的 680x520 弹窗，不是 rail 侧栏的附属窗口，不能被当成子窗口调尺寸。
        // 之前缺这个判断，轮盘点「快捷指令」后 main 被当成子窗口，尺寸被改成 68x462（再叠加缩放）导致面板变大。
        if child.label() == "main" { return; }
        if app.state::<AppState>().orbit.lock().unwrap().child != child.label() { return; }
        let Some(bar) = app.get_webview_window("orbit") else { return };
        let (Ok(pos), Ok(size), Ok(handle)) = (child.outer_position(),child.outer_size(),bar.hwnd()) else {return};
        let scale = child.scale_factor().unwrap_or(1.);
        let (left, top, right, bottom) = win::work_area_for_cursor();
        let width = (68. * scale) as i32;
        let height = ((462. * scale) as i32).min(bottom-top);
        let mut x = pos.x - width;
        if x < left && pos.x + size.width as i32 + width <= right { x = pos.x + size.width as i32; }
        let y = (pos.y + (size.height as i32-height)/2).clamp(top,bottom-height);
        win::place_window(handle.0 as isize,x.max(left),y,width,height);
    }
}

#[tauri::command]
fn orbit_dock(app: AppHandle, docked: bool, child: Option<String>) -> String {
    let next = if docked { child.unwrap_or_default() } else { String::new() };
    if !matches!(next.as_str(), "" | "peek" | "note" | "main" | "projects") { return String::new(); }
    if app.state::<AppState>().orbit.lock().unwrap().child != next { detach_child(&app); }
    let st = app.state::<AppState>();
    {
        let mut rt = st.orbit.lock().unwrap();
        if !rt.visible {
            return String::new();
        }
        rt.docked = docked;
        rt.child = next.clone();
    }
    let Some(win) = app.get_webview_window("orbit") else {
        return String::new();
    };
    let msg = if docked && next != "projects" && next != "main" {
        if let Some(w) = app.get_webview_window(&next) { attach_rail(&app, &w); }
        String::new()
    } else {
        let result = place_orbit_window(&app, &win);
        let _ = win.set_focus();
        result
    };
    let _ = app.emit("orbit-layout", serde_json::json!({"docked": docked}));
    msg
}

fn hide_mode(app: &AppHandle, wheel: bool) {
    let Some(win) = app.get_webview_window(mode_label(wheel)) else {
        return;
    };
    // 轮盘在用户操作别的窗口后收起时不要抢焦点；只有焦点还在轮盘上才还原给打开前的窗口
    let focused = win.is_focused().unwrap_or(false);
    let _ = win.hide();
    if wheel && !focused {
        log_line("hide; skip restore_focus (focus elsewhere)");
        return;
    }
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

fn on_hotkey(app: &AppHandle, wheel: bool) {
    let Some(win) = app.get_webview_window(mode_label(wheel)) else {
        return;
    };
    let visible = win.is_visible().unwrap_or(false);
    let focused = win.is_focused().unwrap_or(false);
    if visible && focused {
        if !wheel && return_from_child(app,"main") { return; }
        hide_mode(app, wheel);
        return;
    }
    show_mode(app, wheel);
}

// ============ 轮盘热键状态机 ============

fn press_orbit(app: &AppHandle) {
    let st = app.state::<AppState>();
    let (session, showing, visible) = {
        let mut rt = st.orbit.lock().unwrap();
        if rt.key_down {
            // 长按产生的重复按下：忽略
            log_line("orbit hotkey repeat ignored");
            return;
        }
        rt.key_down = true;
        if rt.visible {
            rt.visible = false;
            rt.docked = false;
            rt.swallow_release = true;
            (rt.session, false, true)
        } else {
            rt.session += 1;
            rt.visible = true;
            rt.docked = false;
            rt.swallow_release = false;
            (rt.session, true, false)
        }
    };
    log_line(&format!(
        "orbit hotkey down session={session} -> {}",
        if showing { "show" } else { "hide" }
    ));
    if showing {
        show_mode(app, true);
        let _ = app.emit("orbit-shown", serde_json::json!({"session": session}));
        let _ = app.emit(
            "orbit-key",
            serde_json::json!({"state": "down", "session": session}),
        );
    } else if visible {
        // 已展开时再次按下 Alt+Q：收起，后续松键不得再选中或重新打开
        detach_child(app);
        hide_mode(app, true);
        let _ = app.emit("orbit-hidden", ());
    }
}

fn release_orbit(app: &AppHandle) {
    let st = app.state::<AppState>();
    let (visible, session, swallow) = {
        let mut rt = st.orbit.lock().unwrap();
        rt.key_down = false;
        if rt.swallow_release {
            rt.swallow_release = false;
            (false, rt.session, true)
        } else {
            (rt.visible, rt.session, false)
        }
    };
    if swallow {
        log_line("orbit key released after collapse; swallowed");
        return;
    }
    if visible {
        log_line("orbit hotkey released -> emit up");
        let _ = app.emit(
            "orbit-key",
            serde_json::json!({"state": "up", "session": session}),
        );
    }
}

fn find_window(app: &AppHandle, label: &str) -> Result<tauri::WebviewWindow, String> {
    app.get_webview_window(label).ok_or_else(|| format!("{label} window not found"))
}

/// 把随手记放在光标所在显示器的右侧，不挡住中间的工作窗口
fn place_side_window(win: &tauri::WebviewWindow, logical_w: f64, logical_h: f64) {
    #[cfg(windows)]
    {
        let scale = win.scale_factor().unwrap_or(1.0);
        let hwnd = win.hwnd().map(|h| h.0 as isize).unwrap_or(0);
        let (wl, wt, wr, wb) = win::work_area_for_cursor();
        let css_w = (wr - wl) as f64 / scale;
        let css_h = (wb - wt) as f64 / scale;
        let rail = win.app_handle().state::<AppState>().orbit.lock().unwrap().child == win.label();
        let w = logical_w.min(css_w - if rail { 104.0 } else { 16.0 }).max(300.0);
        let h = logical_h.min(css_h - 16.0).max(280.0);
        let pw = (w * scale).round() as i32;
        let ph = (h * scale).round() as i32;
        let x = wl + (wr - wl - pw - (28.0 * scale) as i32).max(0);
        let y = wt + ((wb - wt - ph) / 2).max(0);
        win::place_window(hwnd, x, y, pw, ph);
    }
    #[cfg(not(windows))]
    {
        let _ = (win, logical_w, logical_h);
    }
}

fn place_center_window(win: &tauri::WebviewWindow, logical_w: f64, logical_h: f64) {
    #[cfg(windows)]
    {
        let scale = win.scale_factor().unwrap_or(1.0);
        let hwnd = win.hwnd().map(|h| h.0 as isize).unwrap_or(0);
        let (wl, wt, wr, wb) = win::work_area_for_cursor();
        let css_w = (wr - wl) as f64 / scale;
        let css_h = (wb - wt) as f64 / scale;
        let rail = win.app_handle().state::<AppState>().orbit.lock().unwrap().child == win.label();
        let w = logical_w.min(css_w - if rail { 144.0 } else { 16.0 }).max(320.0);
        let h = logical_h.min(css_h - 16.0).max(280.0);
        let pw = (w * scale).round() as i32;
        let ph = (h * scale).round() as i32;
        let x = wl + (wr - wl - pw) / 2;
        let y = wt + (wb - wt - ph) / 2;
        win::place_window(hwnd, x, y, pw, ph);
    }
    #[cfg(not(windows))]
    {
        let _ = (win, logical_w, logical_h);
    }
}

/// 隐藏面板 → 还焦点 → 写剪贴板 → 模拟 Ctrl+V（失败/管理员窗口自动降级只复制）
#[tauri::command]
fn execute_prompt(app: AppHandle, id: String, text: String, mode: String) -> String {
    let state = app.state::<AppState>();
    let target = state.target.lock().unwrap().clone().unwrap_or_default();
    let win = app.get_webview_window("main");
    if state.orbit.lock().unwrap().child == "main" { hide_orbit(app.clone()); }

    if let Some(w) = &win {
        let _ = w.hide();
    }
    std::thread::sleep(Duration::from_millis(80));

    #[cfg(windows)]
    let focus_ok = win::restore_focus(target.hwnd);
    // macOS：把整个 App 隐藏起来，系统就会把焦点还给刚才那个 App（不用记窗口句柄）
    #[cfg(target_os = "macos")]
    let focus_ok = app.hide().is_ok();
    #[cfg(not(any(windows, target_os = "macos")))]
    let focus_ok = false;

    std::thread::sleep(Duration::from_millis(70));

    let clip_res = app.clipboard().write_text(text.clone());

    let mut pasted = false;
    let mut note = String::new();

    if mode == "paste" {
        if target.elevated {
            note = "target is elevated (UIPI): degraded to copy only".into();
        } else if !can_send_keys() {
            note = "辅助功能未授权，已降级为只复制（系统设置 > 隐私与安全性 > 辅助功能 里勾上 PromptDeck）".into();
        } else {
            match Enigo::new(&EnigoSettings::default()) {
                Ok(mut enigo) => {
                    let a = enigo.key(PASTE_MODIFIER, Press);
                    let b = enigo.key(Key::Unicode('v'), Click);
                    let c = enigo.key(PASTE_MODIFIER, Release);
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
                    let wheel = WHEEL_HOTKEY.parse::<tauri_plugin_global_shortcut::Shortcut>()
                        .is_ok_and(|key| key.id() == _shortcut.id());
                    if event.state() == ShortcutState::Pressed {
                        if wheel {
                            press_orbit(app);
                        } else {
                            on_hotkey(app, false);
                        }
                    } else if wheel {
                        release_orbit(app);
                    }
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            prefs::prefs_load, prefs::prefs_save,
            notes::notes_list, notes::note_save, notes::note_delete, notes::note_asset_save, notes::note_asset_read,
            todos::todos_load, todos::todo_add, todos::todo_update, todos::todo_remove,
            records::records, records::reveal_record_source, records::read_source, records::save_record, records::remove_record,
            inbox::inbox_watch, inbox::inbox_copy,
            vault::unavailable_refs, vault::vault_scan, vault::vault_plan, vault::vault_apply,
            orbit_state,
            hide_orbit,
            orbit_dock,
            wheel_available,
            list_prompts,
            get_context,
            record_use,
            execute_prompt,
            hide_panel_cmd,
            show_panel_cmd,
            open_note,
            note_window_pin,
            note_window_expand,
            open_peek,
            peek_take,
            note_take,
            manager_nav,
            nav_take,
            hide_aux_window,
            start_window_drag,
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
            inbox::start(app.handle().clone());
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

            let alt_q_ok = app.global_shortcut().register(WHEEL_HOTKEY).is_ok();
            WHEEL_AVAILABLE.store(alt_q_ok, std::sync::atomic::Ordering::Relaxed);
            match alt_q_ok {
                true => log_line(&format!("hotkey registered: {WHEEL_HOTKEY}")),
                false => log_line(&format!("hotkey register FAILED: {WHEEL_HOTKEY}")),
            }
            match app.global_shortcut().register(PANEL_HOTKEY) {
                Ok(_) => log_line(&format!("hotkey registered: {PANEL_HOTKEY}")),
                Err(e) => log_line(&format!("hotkey register FAILED: {e:?}")),
            }

            // 托盘：常驻后台
            let show_item = MenuItem::with_id(app, "show", "显示面板", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "退出 PromptDeck", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_item, &quit_item])?;
            TrayIconBuilder::with_id("tray")
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip(format!("PromptDeck · {PANEL_HOTKEY_LABEL}"))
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

            // 点关闭（Alt+F4）= 隐藏到托盘，不退出；指令面板失焦（点面板外空白处）= 直接隐藏
            // 轮盘不再因失焦隐藏：只有再按 Alt+Q 或点轮盘空白才收起
            for win in ["main"].into_iter().filter_map(|label| app.get_webview_window(label)) {
                let w = win.clone();
                let handle = app.handle().clone();
                win.on_window_event(move |event| match event {
                    WindowEvent::CloseRequested { api, .. } => {
                        api.prevent_close();
                        if !return_from_child(&handle,"main") { let _ = w.hide(); }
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
                            #[cfg(windows)]
                            let own = w2.hwnd().map(|h| h.0 as isize).unwrap_or(0);
                            #[cfg(not(windows))]
                            let own = 0;
                            #[cfg(windows)]
                            let fg = win::foreground_window();
                            #[cfg(not(windows))]
                            let fg = 0;
                            if fg != own && st.orbit.lock().unwrap().child != "main" {
                                let _ = w2.hide();
                                log_line(&format!("blur -> hidden; fg={} own={}", fg, own));
                            }
                        });
                    }
                    _ => {}
                });
            }

            // 只有 note / peek 会作为 rail 子窗口跟随轮盘移动；main 面板尺寸固定，不能跟着调
            for label in ["note","peek"] {
                if let Some(w) = app.get_webview_window(label) {
                    let child = w.clone();
                    w.on_window_event(move |event| {
                        if matches!(event,WindowEvent::Moved(_) | WindowEvent::Resized(_)) {
                            attach_rail(child.app_handle(), &child);
                        }
                    });
                }
            }
            // 管理中心窗口：关闭 = 隐藏（保留 webview，下次秒开）
            for label in ["manager", "note", "peek"] {
                if let Some(m) = app.get_webview_window(label) {
                    let mw = m.clone();
                    let tag = label.to_string();
                    m.on_window_event(move |event| {
                        if let WindowEvent::CloseRequested { api, .. } = event {
                            api.prevent_close();
                            if !return_from_child(mw.app_handle(), &tag) { let _ = mw.hide(); }
                            if tag == "peek" {
                                crate::log_line("peek hidden");
                            }
                        }
                    });
                }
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
    let active = store::active_project_id();
    if store::load_projects().iter().any(|p| p.id == active) && !projects.iter().any(|p| p.id == active) {
        return Err("请切换当前项目后再删除".into());
    }
    store::save_projects(&projects)
}

#[tauri::command]
fn set_active_project(app: AppHandle, id: String) -> Result<(), String> {
    if !store::load_projects().iter().any(|p| p.id == id) { return Err("请先保存项目档案".into()); }
    store::set_active_project(&id);
    if store::active_project_id() != id { return Err("当前项目写入失败".into()); }
    prefs::push_recent_project(&id);
    let _ = app.emit("active-project-changed", &id);
    Ok(())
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
    hide_orbit(app.clone());
    let w = app
        .get_webview_window("manager")
        .ok_or("manager window not found")?;
    unhide_app(&app);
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

// ============ 新窗口：随手记 / 资料浮窗 / 工作台导航 ============

#[tauri::command]
fn show_panel_cmd(app: AppHandle) {
    show_mode(&app, false);
}

#[tauri::command]
fn open_note(
    app: AppHandle,
    note_id: Option<String>,
    tray: Option<bool>,
    project: Option<String>,
) -> Result<(), String> {
    let win = find_window(&app, "note")?;
    let payload = serde_json::json!({
        "noteId": note_id,
        "tray": tray.unwrap_or(false),
        "project": project,
    });
    *app.state::<AppState>().note_req.lock().unwrap() = Some(payload.clone());
    if !win.is_visible().unwrap_or(false) {
        place_side_window(&win, 640.0, 580.0);
    }
    unhide_app(&app);
    let _ = win.show();
    #[cfg(windows)]
    if let Ok(h) = win.hwnd() {
        let _ = win::force_foreground(h.0 as isize);
    }
    let _ = win.set_focus();
    attach_rail(&app,&win);
    let _ = app.emit("note-open", payload);
    Ok(())
}

#[tauri::command]
fn note_take(app: AppHandle) -> Option<serde_json::Value> {
    app.state::<AppState>().note_req.lock().unwrap().take()
}

#[tauri::command]
fn note_window_pin(app: AppHandle, pinned: bool) -> Result<(), String> {
    let win = find_window(&app, "note")?;
    win.set_always_on_top(pinned).map_err(|e| e.to_string())
}

#[tauri::command]
fn note_window_expand(app: AppHandle, expanded: bool) -> Result<(), String> {
    let win = find_window(&app, "note")?;
    // 展开/缩小不再搬位置、不再换尺寸：以前从 640x580 侧边窗跳到屏幕中间 1000x720，
    // 关闭中转站又跳回去，视觉上就是一晃。现在只切换中转站侧栏的显隐，窗口原地不动。
    let _ = &win;
    attach_rail(&app, &win);
    let _ = app.emit("note-layout", serde_json::json!({"expanded": expanded}));
    Ok(())
}

#[tauri::command]
fn open_peek(app: AppHandle, mode: String) -> Result<(), String> {
    let win = find_window(&app, "peek")?;
    let payload = serde_json::json!({ "mode": mode });
    *app.state::<AppState>().peek_req.lock().unwrap() = Some(payload.clone());
    if !win.is_visible().unwrap_or(false) {
        place_center_window(&win, 860.0, 620.0);
    }
    unhide_app(&app);
    let _ = win.show();
    #[cfg(windows)]
    if let Ok(h) = win.hwnd() {
        let _ = win::force_foreground(h.0 as isize);
    }
    let _ = win.set_focus();
    attach_rail(&app,&win);
    let _ = app.emit("peek-open", payload);
    Ok(())
}

#[tauri::command]
fn peek_take(app: AppHandle) -> Option<serde_json::Value> {
    app.state::<AppState>().peek_req.lock().unwrap().take()
}

#[tauri::command]
fn manager_nav(app: AppHandle, page: String, section: Option<String>) -> Result<(), String> {
    hide_orbit(app.clone());
    let win = find_window(&app, "manager")?;
    let payload = serde_json::json!({ "page": page, "section": section });
    *app.state::<AppState>().nav_req.lock().unwrap() = Some(payload.clone());
    unhide_app(&app);
    let _ = win.show();
    #[cfg(windows)]
    if let Ok(h) = win.hwnd() {
        let _ = win::force_foreground(h.0 as isize);
    }
    let _ = win.set_focus();
    let _ = app.emit("manager-nav", payload);
    Ok(())
}

#[tauri::command]
fn nav_take(app: AppHandle) -> Option<serde_json::Value> {
    app.state::<AppState>().nav_req.lock().unwrap().take()
}

#[tauri::command]
fn hide_aux_window(window: tauri::WebviewWindow) {
    if !return_from_child(window.app_handle(),window.label()) { let _ = window.hide(); }
}

#[tauri::command]
fn start_window_drag(window: tauri::WebviewWindow) {
    let _ = window.start_dragging();
}


