use serde::Serialize;
use std::sync::Mutex;
#[cfg(windows)]
use std::time::Duration;
use tauri::AppHandle;
#[cfg(windows)]
use tauri::Emitter;
use tauri_plugin_clipboard_manager::ClipboardExt;
use base64::{Engine, engine::general_purpose::STANDARD};
use image::{ImageEncoder, codecs::png::PngEncoder};
#[cfg(windows)]
use windows_sys::Win32::System::DataExchange::*;

#[derive(Serialize, Clone)]
struct Item {
    kind: &'static str,
    body: String,
    project: String,
}

static WATCH: Mutex<Option<u32>> = Mutex::new(None);

#[cfg(windows)]
fn sequence() -> u32 { unsafe { GetClipboardSequenceNumber() } }
#[cfg(not(windows))]
fn sequence() -> u32 { 0 }

static SKIP: Mutex<Vec<String>> = Mutex::new(Vec::new());

#[cfg(windows)]
fn excluded(hwnd:isize)->bool {
    use windows_sys::Win32::System::Threading::*;
    if hwnd==0{return false}
    let pid=crate::win::window_pid(hwnd);
    let mut buf=[0u16;1024];
    let mut size=buf.len() as u32;
    unsafe{
        let handle=OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION,0,pid);
        if handle.is_null(){return true}
        let ok=QueryFullProcessImageNameW(handle,0,buf.as_mut_ptr(),&mut size);
        windows_sys::Win32::Foundation::CloseHandle(handle);
        if ok==0{return true}
    }
    let path=String::from_utf16_lossy(&buf[..size as usize]);
    let name=std::path::Path::new(&path).file_stem().unwrap_or_default().to_string_lossy().to_lowercase();
    SKIP.lock().unwrap().iter().any(|x|x==&name)
}

#[tauri::command]
pub fn inbox_watch(enabled: bool, skip:Vec<String>) {
    *SKIP.lock().unwrap()=skip.into_iter().map(|s|s.trim().to_lowercase().trim_end_matches(".exe").to_string()).collect();
    *WATCH.lock().unwrap() = enabled.then(sequence);
}

fn sensitive(text: &str) -> bool {
    let s = text.trim();
    if (4..=8).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit()) { return true; }
    let lower=s.to_ascii_lowercase();
    ["password=", "password:", "passwd=", "密码：", "密码:", "验证码", "bearer ", "private key",
     "api_key=", "access_token=", "sk-", "authorization:", "://root:"]
        .iter().any(|marker| lower.contains(marker))
}

fn text_kind(s:&str)-> &'static str {
    let t=s.trim().to_ascii_lowercase();
    if (t.starts_with("https://") || t.starts_with("http://")) && !t.contains(char::is_whitespace) {
        "链接"
    } else { "文字" }
}

fn png_data(bytes:&[u8],w:u32,h:u32)->Option<String>{
    if w as u64*h as u64>16_000_000 {return None}
    let mut out=Vec::new();
    PngEncoder::new(&mut out).write_image(bytes,w,h,image::ExtendedColorType::Rgba8).ok()?;
    Some(STANDARD.encode(out))
}

fn capture(app:&AppHandle)->Option<Item> {
    let project=crate::store::active_project_id();
    if let Ok(body)=app.clipboard().read_text() {
        if !body.trim().is_empty(){
            if body.len()>1_048_576 || sensitive(&body) {return None}
            return Some(Item{kind:text_kind(&body),body,project});
        }
    }
    let img=app.clipboard().read_image().ok()?;
    Some(Item{kind:"截图",body:png_data(img.rgba(),img.width(),img.height())?,project})
}

#[tauri::command]
pub fn inbox_copy(app:AppHandle,body:String,picture:bool)->Result<(),String>{
    let mut watch=WATCH.lock().unwrap();
    if picture {
        let bytes=STANDARD.decode(body).map_err(|e|e.to_string())?;
        let img=image::load_from_memory_with_format(&bytes,image::ImageFormat::Png)
            .map_err(|e|e.to_string())?.into_rgba8();
        let (w,h)=img.dimensions();
        app.clipboard().write_image(&tauri::image::Image::new_owned(img.into_raw(),w,h))
            .map_err(|e|e.to_string())?;
    } else {
        app.clipboard().write_text(body).map_err(|e|e.to_string())?;
    }
    if watch.is_some(){*watch=Some(sequence())}
    Ok(())
}

#[cfg(windows)]
pub fn start(app:AppHandle){
    std::thread::spawn(move || {
        let blocked=["ExcludeClipboardContentFromMonitorProcessing","CanIncludeInClipboardHistory",
            "Clipboard Viewer Ignore","CanUploadToCloudClipboard"].map(|name|{
            let wide:Vec<u16>=name.encode_utf16().chain([0]).collect();
            unsafe{RegisterClipboardFormatW(wide.as_ptr())}
        });
        loop {
            std::thread::sleep(Duration::from_millis(180));
            let seq={
                let mut state=WATCH.lock().unwrap();
                let Some(last)=*state else {continue};
                let now=sequence();
                if now==0 || last==now {continue}
                *state=Some(now);
                now
            };
            if blocked.iter().any(|&id|id!=0&&unsafe{IsClipboardFormatAvailable(id)}!=0){continue}
            let owner=unsafe{GetClipboardOwner()};
            if !owner.is_null() && crate::win::window_pid(owner as isize)==std::process::id(){continue}
            if excluded(owner as isize)||excluded(crate::win::foreground_window()){continue}
            if let Some(item)=capture(&app){
                if sequence()==seq && *WATCH.lock().unwrap()==Some(seq){
                    let _=app.emit_to("main","inbox-item",item);
                }
            }
        }
    });
}

// ponytail: 上限是「Mac 上收件箱不自动记录」——macOS 还没有剪贴板变更监听，
// 只能靠用户手动复制收件箱；升级路径是用 NSPasteboard.changeCount 轮询替换这个空实现。
#[cfg(not(windows))]
pub fn start(_app:AppHandle){}

#[test]
fn inbox_types_and_png(){
    assert!(sensitive("582916"));
    assert!(sensitive("Authorization: Bearer secret"));
    assert!(!sensitive("今天的交接"));
    assert_eq!(text_kind(" https://example.org/test "),"链接");
    assert_eq!(text_kind("see https://example.org"),"文字");
    let data=png_data(&[5,10,15,255],1,1).unwrap();
    let img=image::load_from_memory(&STANDARD.decode(data).unwrap()).unwrap();
    assert_eq!(img.to_rgba8().as_raw(),&[5,10,15,255]);
}
