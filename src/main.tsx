import React from "react";
import ReactDOM from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import Panel from "./Panel";
import Manager from "./Manager";
import "./App.css";

window.addEventListener("error", (ev) => {
  invoke("js_log", { msg: `JSERR ${ev.message} @${ev.filename}:${ev.lineno}` });
});
window.addEventListener("unhandledrejection", (ev) => {
  invoke("js_log", { msg: "REJ " + String(ev.reason) });
});

const label = getCurrentWindow().label;

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>{label === "manager" ? <Manager /> : <Panel />}</React.StrictMode>,
);
