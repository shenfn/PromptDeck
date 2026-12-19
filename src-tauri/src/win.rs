//! Win32 底层：前台窗口、焦点还原、进程完整性级别（UIPI 判断）
#![cfg(windows)]

use std::time::Duration;
use windows_sys::Win32::Foundation::{CloseHandle, POINT, RECT};
use windows_sys::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MonitorFromPoint, MONITORINFO, MONITOR_DEFAULTTONEAREST,
};
use windows_sys::Win32::Security::{
    GetSidSubAuthority, GetSidSubAuthorityCount, GetTokenInformation, TokenIntegrityLevel,
    TOKEN_MANDATORY_LABEL, TOKEN_QUERY,
};
use windows_sys::Win32::System::Threading::{
    AttachThreadInput, GetCurrentProcessId, GetCurrentThreadId, OpenProcess, OpenProcessToken,
    PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::SetFocus;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    BringWindowToTop, GetCursorPos, GetForegroundWindow, GetWindowRect, GetWindowThreadProcessId,
    IsIconic, SetForegroundWindow, SetWindowPos, ShowWindow, SwitchToThisWindow,
    SystemParametersInfoW, SWP_NOACTIVATE, SWP_NOSIZE, SWP_NOZORDER, SPI_GETWORKAREA, SW_RESTORE,
    SW_SHOW,
};

/// 光标位置（物理像素）
pub fn cursor_pos() -> (i32, i32) {
    unsafe {
        let mut p = POINT { x: 0, y: 0 };
        if GetCursorPos(&mut p) != 0 {
            (p.x, p.y)
        } else {
            (0, 0)
        }
    }
}

/// 光标所在显示器的可用工作区（物理像素，不含任务栏）
pub fn work_area_for_cursor() -> (i32, i32, i32, i32) {
    unsafe {
        let (x, y) = cursor_pos();
        let mon = MonitorFromPoint(POINT { x, y }, MONITOR_DEFAULTTONEAREST);
        if !mon.is_null() {
            let mut info: MONITORINFO = std::mem::zeroed();
            info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
            if GetMonitorInfoW(mon, &mut info) != 0 {
                let r = info.rcWork;
                return (r.left, r.top, r.right, r.bottom);
            }
        }
        let mut wa = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        SystemParametersInfoW(SPI_GETWORKAREA, 0, &mut wa as *mut _ as *mut _, 0);
        (wa.left, wa.top, wa.right, wa.bottom)
    }
}

/// 移动并调整窗口大小（物理像素），不改 Z 序也不激活
pub fn place_window(hwnd: isize, x: i32, y: i32, w: i32, h: i32) -> bool {
    unsafe {
        SetWindowPos(
            hwnd as _,
            std::ptr::null_mut(),
            x,
            y,
            w,
            h,
            SWP_NOZORDER | SWP_NOACTIVATE,
        ) != 0
    }
}

pub fn foreground_window() -> isize {
    unsafe { GetForegroundWindow() as isize }
}

pub fn window_pid(hwnd: isize) -> u32 {
    unsafe {
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd as _, &mut pid);
        pid
    }
}

/// 读取进程令牌的完整性级别 RID（Medium=0x2000, High=0x3000, System=0x4000）
pub fn integrity_level_of_pid(pid: u32) -> Option<u32> {
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h.is_null() {
            return None;
        }
        let mut tok = std::ptr::null_mut();
        if OpenProcessToken(h, TOKEN_QUERY, &mut tok) == 0 {
            CloseHandle(h);
            return None;
        }
        let mut size: u32 = 0;
        GetTokenInformation(tok, TokenIntegrityLevel, std::ptr::null_mut(), 0, &mut size);
        let mut buf: Vec<u8> = vec![0; size as usize];
        let ok = GetTokenInformation(
            tok,
            TokenIntegrityLevel,
            buf.as_mut_ptr() as *mut _,
            size,
            &mut size,
        );
        CloseHandle(tok);
        CloseHandle(h);
        if ok == 0 || buf.is_empty() {
            return None;
        }
        let label = &*(buf.as_ptr() as *const TOKEN_MANDATORY_LABEL);
        let sid = label.Label.Sid;
        if sid.is_null() {
            return None;
        }
        let count = *GetSidSubAuthorityCount(sid) as usize;
        if count == 0 {
            return None;
        }
        let rid = *GetSidSubAuthority(sid, (count - 1) as u32);
        Some(rid)
    }
}

pub fn own_integrity_level() -> Option<u32> {
    integrity_level_of_pid(unsafe { GetCurrentProcessId() })
}

/// 目标是否比本进程权限高（例如目标为管理员窗口）
pub fn target_is_higher_integrity(pid: u32) -> bool {
    match (own_integrity_level(), integrity_level_of_pid(pid)) {
        (Some(me), Some(theirs)) => theirs > me,
        _ => false,
    }
}

/// 把窗口放到主屏工作区上方居中，并强制恢复固定尺寸（全部物理像素，绕开 Tauri 位置/DPI 换算差异）
pub fn position_top_center(hwnd: isize, top_ratio: f64, fixed_w: f64, fixed_h: f64, scale: f64) -> String {
    unsafe {
        let mut wa = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        SystemParametersInfoW(
            SPI_GETWORKAREA,
            0,
            &mut wa as *mut _ as *mut _,
            0,
        );
        let mut wr = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        GetWindowRect(hwnd as _, &mut wr);
        let old_w = wr.right - wr.left;
        let old_h = wr.bottom - wr.top;
        // 逻辑尺寸 → 物理像素，避免 200% 缩放时尺寸翻倍
        let w = (fixed_w * scale).round() as i32;
        let h = (fixed_h * scale).round() as i32;
        let x = wa.left + ((wa.right - wa.left) - w) / 2;
        let y = wa.top + (((wa.bottom - wa.top) as f64) * top_ratio) as i32;
        let ok = SetWindowPos(
            hwnd as _,
            std::ptr::null_mut(),
            x,
            y,
            w,
            h,
            SWP_NOZORDER | SWP_NOACTIVATE,
        );
        format!(
            "workarea=({},{})-({},{}) old={}x{} fixed={}x{} scale={scale} pos=({},{}) ok={}",
            wa.left, wa.top, wa.right, wa.bottom, old_w, old_h, w, h, x, y, ok
        )
    }
}



/// 把窗口放到主屏工作区正中间
pub fn position_center(hwnd: isize) -> String {
    unsafe {
        let mut wa = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        SystemParametersInfoW(SPI_GETWORKAREA, 0, &mut wa as *mut _ as *mut _, 0);
        let mut wr = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        GetWindowRect(hwnd as _, &mut wr);
        let w = wr.right - wr.left;
        let h = wr.bottom - wr.top;
        let x = wa.left + ((wa.right - wa.left) - w) / 2;
        let y = wa.top + ((wa.bottom - wa.top) - h) / 2;
        let ok = SetWindowPos(
            hwnd as _,
            std::ptr::null_mut(),
            x,
            y,
            0,
            0,
            SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
        );
        format!(
            "center size={}x{} pos=({},{}) ok={}",
            w, h, x, y, ok
        )
    }
}

/// 把自己的窗口强行提到前台（热键唤起面板用）
pub fn force_foreground(hwnd: isize) -> bool {
    unsafe {
        let h = hwnd as _;
        if IsIconic(h) != 0 {
            ShowWindow(h, SW_RESTORE);
        } else {
            ShowWindow(h, SW_SHOW);
        }
        if GetForegroundWindow() == h {
            return true;
        }
        BringWindowToTop(h);
        SetForegroundWindow(h);
        std::thread::sleep(Duration::from_millis(30));
        if GetForegroundWindow() == h {
            return true;
        }
        let fg = GetForegroundWindow();
        let fg_tid = GetWindowThreadProcessId(fg, std::ptr::null_mut());
        let cur_tid = GetCurrentThreadId();
        let our_tid = GetWindowThreadProcessId(h, std::ptr::null_mut());
        AttachThreadInput(cur_tid, fg_tid, 1);
        AttachThreadInput(cur_tid, our_tid, 1);
        BringWindowToTop(h);
        SetForegroundWindow(h);
        SetFocus(h);
        AttachThreadInput(cur_tid, our_tid, 0);
        AttachThreadInput(cur_tid, fg_tid, 0);
        std::thread::sleep(Duration::from_millis(30));
        if GetForegroundWindow() == h {
            return true;
        }
        // 最后手段：系统级窗口切换（类似 Alt+Tab 的效果）
        SwitchToThisWindow(h, 1);
        std::thread::sleep(Duration::from_millis(30));
        GetForegroundWindow() == h
    }
}

/// 把焦点还给目标窗口：直接尝试 → 失败再用 AttachThreadInput 强制
pub fn restore_focus(hwnd: isize) -> bool {
    unsafe {
        if hwnd == 0 {
            return false;
        }
        let target = hwnd as _;
        if GetForegroundWindow() == target {
            return true;
        }
        SetForegroundWindow(target);
        std::thread::sleep(Duration::from_millis(40));
        if GetForegroundWindow() == target {
            return true;
        }
        let fg = GetForegroundWindow();
        let fg_tid = GetWindowThreadProcessId(fg, std::ptr::null_mut());
        let cur_tid = GetCurrentThreadId();
        let tgt_tid = GetWindowThreadProcessId(target, std::ptr::null_mut());
        AttachThreadInput(cur_tid, fg_tid, 1);
        AttachThreadInput(cur_tid, tgt_tid, 1);
        BringWindowToTop(target);
        SetForegroundWindow(target);
        AttachThreadInput(cur_tid, tgt_tid, 0);
        AttachThreadInput(cur_tid, fg_tid, 0);
        std::thread::sleep(Duration::from_millis(40));
        GetForegroundWindow() == target
    }
}
