// 极简 CDP 客户端：用 Node 内置 WebSocket 连接 WebView2 调试端口，驱动原生窗口做冒烟验证
// 仅开发/验证使用，不参与打包
import { writeFile } from "node:fs/promises";

export async function listTargets(port = 9333) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`);
  const all = await res.json();
  return all.filter((t) => t.type === "page" || t.type === "webview");
}

export class Cdp {
  constructor(ws, target) {
    this.ws = ws;
    this.target = target;
    this.id = 0;
    this.pending = new Map();
    ws.addEventListener("message", (ev) => {
      let msg;
      try {
        msg = JSON.parse(typeof ev.data === "string" ? ev.data : String(ev.data));
      } catch {
        return;
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { ok, bad } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) bad(new Error(msg.error.message || JSON.stringify(msg.error)));
        else ok(msg.result);
      }
    });
  }

  static async connect(target, port = 9333) {
    let url = target.webSocketDebuggerUrl;
    if (!url) {
      // 某些 WebView2 版本不在 /json/list 给出 ws 地址，自己拼
      url = `ws://127.0.0.1:${port}/devtools/page/${target.id}`;
    }
    const ws = new WebSocket(url);
    await new Promise((ok, bad) => {
      ws.addEventListener("open", ok, { once: true });
      ws.addEventListener("error", () => bad(new Error("ws connect failed " + url)), { once: true });
    });
    return new Cdp(ws, target);
  }

  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((ok, bad) => {
      this.pending.set(id, { ok, bad });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          bad(new Error(`CDP timeout: ${method}`));
        }
      }, 15000);
    });
  }

  async eval(expression) {
    const r = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error("eval failed: " + (d.exception?.description || d.text || JSON.stringify(d)));
    }
    return r.result?.value;
  }

  async screenshot(file) {
    const r = await this.send("Page.captureScreenshot", { format: "png" });
    await writeFile(file, Buffer.from(r.data, "base64"));
    return file;
  }

  async mouseMove(x, y, steps = 1) {
    for (let i = 1; i <= steps; i++) {
      const px = x * (i / steps);
      const py = y * (i / steps);
      await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: px, y: py, button: "none" });
    }
  }

  async click(x, y) {
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none" });
    await this.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x,
      y,
      button: "left",
      clickCount: 1,
    });
    await this.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x,
      y,
      button: "left",
      clickCount: 1,
    });
  }

  async clickSelector(selector) {
    const pt = await this.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({block:"center"});
      const r = el.getBoundingClientRect();
      return {x: r.left + r.width/2, y: r.top + r.height/2};
    })()`);
    if (!pt) throw new Error("selector not found: " + selector);
    await this.click(pt.x, pt.y);
    return pt;
  }

  async typeText(text) {
    await this.send("Input.insertText", { text });
  }

  async pressKey(key, code, keyCode, modifiers = 0) {
    await this.send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key,
      code,
      windowsVirtualKeyCode: keyCode,
      nativeVirtualKeyCode: keyCode,
      modifiers,
    });
    await this.send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key,
      code,
      windowsVirtualKeyCode: keyCode,
      nativeVirtualKeyCode: keyCode,
      modifiers,
    });
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

export async function waitFor(fn, { timeout = 8000, interval = 120, label = "condition" } = {}) {
  const start = Date.now();
  let lastErr;
  while (Date.now() - start < timeout) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      lastErr = e;
    }
    await new Promise((r) => setTimeout(r, interval));
  }
  throw new Error(`waitFor timeout: ${label}${lastErr ? " :: " + lastErr.message : ""}`);
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
