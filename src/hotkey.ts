// 全局热键在界面上的写法：macOS 上 Alt 键叫 Option，Windows 上叫 Alt。
// 后端注册用的加速键串两边一样（tauri 里 "Alt" 在 macOS 就是 Option），只有显示文案不同。
export const IS_MAC = /Mac/i.test(
  (typeof navigator !== "undefined" && (navigator.platform || navigator.userAgent)) || "",
);

export const WHEEL_HOTKEY_LABEL = IS_MAC ? "Option+Q" : "Alt+Q";
export const PANEL_HOTKEY_LABEL = IS_MAC ? "Ctrl+Option+Space" : "Ctrl+Alt+Space";
