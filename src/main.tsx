import { startInbox } from "./inboxStore";
import React from "react";
import ReactDOM from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import OrbitWindow from "./OrbitWindow";
import Panel from "./Panel";
import Manager from "./Manager";
import NoteWindow from "./NoteWindow";
import PeekWindow from "./PeekWindow";
import "./theme.css";
import "./App.css";

window.addEventListener("error", (ev) => {
  invoke("js_log", { msg: `JSERR ${ev.message} @${ev.filename}:${ev.lineno}` });
});
window.addEventListener("unhandledrejection", (ev) => {
  invoke("js_log", { msg: "REJ " + String(ev.reason) });
});

const label = getCurrentWindow().label;
// 方便调试与冒烟脚本通过标签区分窗口（CDP 的 target 标题）
document.title = `PromptDeck · ${label}`;

// 采集监听只在主进程对应的 main 窗口启动；其他窗口直接读同一份本地数据
if (label === "main") {
  startInbox().catch(() => localStorage.setItem("inbox-error", "记录服务启动失败"));
}

function Root() {
  if (label === "orbit") return <OrbitWindow />;
  if (label === "manager") return <Manager />;
  if (label === "note") return <NoteWindow />;
  if (label === "peek") return <PeekWindow />;
  return <Panel />;
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>,
);
