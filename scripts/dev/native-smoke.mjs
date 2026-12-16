// 原生冒烟测试（Windows）：用隔离数据目录启动 PromptDeck，通过 WebView2 调试端口驱动真实窗口
// 用法：
//   1) 开发版：先启动前端 dev server（pnpm dev），再执行
//      PD_EXE=src-tauri/target/debug/promptdeck.exe node scripts/dev/native-smoke.mjs
//   2) 打包版：PD_EXE=PromptDeck-Ridge-Flow.exe node scripts/dev/native-smoke.mjs
// 只会读写临时目录，不碰用户真实数据；不会修改剪贴板以外的系统状态（Alt+Q 会真实按一次）
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { listTargets, Cdp, waitFor, sleep } from "./cdp-lib.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");
const EXE = path.resolve(repo, process.env.PD_EXE || "src-tauri/target/debug/promptdeck.exe");
const PORT = Number(process.env.PD_CDP_PORT || 9333);
const railOnly = process.argv.includes("--rail");
const ROOT = railOnly ? fs.mkdtempSync(path.join(os.tmpdir(),"pd-rail-")) : path.resolve(process.env.PD_TEST_ROOT || path.join(os.tmpdir(), "pd-native-smoke"));
const HOTKEY = path.join(here, "pd-hotkey.ps1");

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`);
  if (!ok) throw new Error(`断言失败：${name} ${detail}`);
}

function seed(projectCount) {
  if (!railOnly) fs.rmSync(ROOT, { recursive: true, force: true });
  for (const d of ["appdata/PromptDeck", "data/prompts", "webview"]) {
    fs.mkdirSync(path.join(ROOT, d), { recursive: true });
  }
  const data = path.join(ROOT, "data");
  const base = Array.from({ length: 18 }, (_, i) => "测试项目 " + (i + 1));
  const projects = [];
  for (let i = 0; i < projectCount; i++) {
    const name = base[i] || `测试项目 ${i + 1}`;
    let parentId = "";
    if (i === 1 || i === 2) parentId = "p1";
    if (i === 4 || i === 5) parentId = "p4";
    if (i === 8) parentId = "p7";
    if (i === 12) parentId = "p11";
    if (i >= base.length) parentId = i % 3 === 0 ? "p1" : "";
    projects.push({
      id: "p" + (i + 1),
      name,
      parentId,
      paths: { windows: { workspace: "", contextPaths: [] }, macos: { workspace: "", contextPaths: [] } },
      notes: [],
    });
  }
  fs.writeFileSync(path.join(data, "projects.json"), JSON.stringify({ projects }, null, 2));
  fs.writeFileSync(
    path.join(ROOT, "appdata/PromptDeck/settings.json"),
    JSON.stringify({ sharedDir: data, activeProjectId: projects[0]?.id || "" }),
  );
  return { data, projects };
}

function hotkey(action, extra = []) {
  execFileSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", HOTKEY, "-Action", action, ...extra], {
    stdio: "ignore",
  });
}

let app;
async function launch() {
  const env = {
    ...process.env,
    APPDATA: path.join(ROOT, "appdata"),
    PROMPTDECK_DATA: path.join(ROOT, "data"),
    WEBVIEW2_USER_DATA_FOLDER: path.join(ROOT, "webview"),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}`,
  };
  app = spawn(EXE, [], { env, detached: true, stdio: "ignore" });
  app.unref();
  await waitFor(
    async () => {
      try {
        const t = await listTargets(PORT);
        return t.length >= 5;
      } catch {
        return false;
      }
    },
    { timeout: 20000, label: "app windows / cdp" },
  );
  await sleep(600);
}

function killApp() {
  if (!app?.pid) return;
  try {
    execFileSync("taskkill", ["/F", "/PID", String(app.pid)], { stdio: "ignore" });
  } catch {
    /* ignore */
  }
  app = undefined;
}

async function connectAll() {
  return waitFor(
    async () => {
      const targets = await listTargets(PORT);
      const byLabel = {};
      for (const label of ["orbit", "main", "manager", "note", "peek"]) {
        const t = targets.find((x) => x.title.includes("· " + label));
        if (t && !byLabel[label]) byLabel[label] = await Cdp.connect(t);
      }
      if (Object.keys(byLabel).length < 5) {
        for (const c of Object.values(byLabel)) c.close();
        return null;
      }
      return byLabel;
    },
    { timeout: 15000, label: "five windows ready" },
  );
}

function logTail(n = 30) {
  try {
    const txt = fs.readFileSync(path.join(ROOT, "appdata/PromptDeck/app.log"), "utf8");
    return txt.trim().split("\n").slice(-n).join("\n");
  } catch {
    return "";
  }
}

function logSize() {
  try {
    return fs.statSync(path.join(ROOT, "appdata/PromptDeck/app.log")).size;
  } catch {
    return 0;
  }
}

function logSince(size) {
  try {
    const buf = fs.readFileSync(path.join(ROOT, "appdata/PromptDeck/app.log"));
    return buf.subarray(Math.min(size, buf.length)).toString("utf8");
  } catch {
    return "";
  }
}

/** 测试期间若检测到外部鼠标/键盘在轮盘窗口里的操作（不是脚本发的），返回描述 */
function externalInput(logChunk) {
  const presses = (logChunk.match(/orbit hotkey down/g) || []).length;
  if (presses > 1) return "外部 Alt+Q 按键";
  for (const line of logChunk.split("\n")) {
    const m = /wheel pointerdown .* x=(-?\d+) y=(-?\d+)/.exec(line);
    if (m && !(m[1] === "6" && m[2] === "6")) return "外部鼠标点击 (" + m[1] + "," + m[2] + ")";
  }
  return "";
}

function assertNoJsErrors() {
  const log = logTail(400);
  const bad = log.split("\n").filter((l) => /JSERR|REJ /.test(l));
  check("原生过程无 JS 报错", bad.length === 0, bad.slice(0, 3).join(" | "));
}

const orbitState = (o) => o.eval(`(() => {
  const orbit = document.querySelector(".orbit");
  const hint = document.querySelector(".wheel-hint .hint-line")?.textContent ?? "";
  const hub = document.querySelector(".hub strong")?.textContent ?? "";
  const dial = document.querySelector(".dial")?.getBoundingClientRect();
  return {
    visible: !!orbit,
    docked: !!orbit?.classList.contains("is-docked"),
    hint, hub,
    lit: [...document.querySelectorAll(".dial button.lit span")].map(x => x.textContent),
    outer: [...document.querySelectorAll(".dial .outer span")].map(x => x.textContent),
    fns: [...document.querySelectorAll(".dial .fn span")].map(x => x.textContent),
    dial: dial ? { x: dial.left + dial.width / 2, y: dial.top + dial.height / 2, w: dial.width, h: dial.height } : null,
  };
})()`);

const toScreen = (st, dx, dy) => {
  const k = st.dial.w / 440;
  return { x: st.dial.x + dx * k, y: st.dial.y + dy * k };
};

async function main() {
  if (!fs.existsSync(EXE)) throw new Error("找不到可执行文件：" + EXE);
  // 清理上一次调试运行残留的进程（同名可执行文件才会被清），否则它们会占住全局热键
  for (const name of new Set([path.basename(EXE), "promptdeck.exe"])) {
    try {
      execFileSync("taskkill", ["/F", "/IM", name], { stdio: "ignore" });
    } catch {
      /* 没有残留进程 */
    }
  }
  await sleep(900);
  const { data } = seed(18);
  await launch();
  const w = await connectAll();
  check("五个窗口均已创建（main/manager/orbit/note/peek）", !!(w.orbit && w.main && w.manager && w.note && w.peek));

  // ============ 轮盘：短按停留 ============
  // 从中心、扇区、边缘、盘外四种起点各重复，含轻微抖动：零误切、零关闭、零报错
  const positions = [
    { name: "中心", pt: (st) => toScreen(st, 0, 0) },
    { name: "扇区", pt: (st) => toScreen(st, 155, 0) },
    { name: "边缘", pt: (st) => toScreen(st, 0, 216) },
    { name: "盘外", pt: () => ({ x: 8, y: 8 }) },
  ];
  for (const pos of positions) {
    let okAll = true;
    let detail = "";
    let done = 0;
    let attempts = 0;
    while (done < 10 && attempts < 40) {
      attempts++;
      const mark = logSize();
      let st = await orbitState(w.orbit);
      if (st.visible) {
        // 上一轮用点空白收起
        await w.orbit.click(6, 6);
        await sleep(160);
        st = await orbitState(w.orbit);
      }
      if (st.visible) {
        okAll = false;
        detail = "收起失败";
        break;
      }
      hotkey("altq", ["-HoldMs", "55"]);
      await sleep(220);
      st = await orbitState(w.orbit);
      if (!st.visible) {
        const external = externalInput(logSince(mark));
        if (external) {
          console.log(`  (第 ${pos.name} 组：检测到${external}，重测本轮)`);
          continue;
        }
        okAll = false;
        detail = `第 ${done + 1} 次短按后轮盘没出现`;
        break;
      }
      // 轻微抖动（指针在按下/松开附近抖动不能触发任何选择）
      const p = pos.pt(st);
      await w.orbit.mouseMove(p.x + 1, p.y + 1);
      await w.orbit.mouseMove(p.x - 1, p.y + 2);
      await w.orbit.mouseMove(p.x, p.y);
      await sleep(420); // 超过长按阈值，确认短按松键后仍停留、没有误执行
      st = await orbitState(w.orbit);
      const external = externalInput(logSince(mark));
      if (external) {
        // 有人正在用这台电脑点轮盘：这一轮不算数，收起后重测
        console.log(`  (第 ${pos.name} 组：检测到${external}，重测本轮)`);
        if ((await orbitState(w.orbit)).visible) {
          await w.orbit.click(6, 6);
          await sleep(220);
        }
        continue;
      }
      if (!st.visible) {
        okAll = false;
        detail = `第 ${done + 1} 次短按后被关闭`;
        break;
      }
      if (st.docked || st.hub !== "测试项目 1") {
        okAll = false;
        detail = `第 ${done + 1} 次短按误触发：docked=${st.docked} hub=${st.hub}`;
        break;
      }
      done++;
    }
    if (done < 10 && okAll) {
      okAll = false;
      detail = detail || "重测次数过多";
    }
    check(`短按停留 ×10（起点：${pos.name}）`, okAll, detail);
    // 收起（点空白）
    await w.orbit.click(6, 6);
    await sleep(250);
    const after = await orbitState(w.orbit);
    check(`点空白收起（${pos.name} 之后）`, !after.visible);
  }

  // ============ 轮盘：长按划选 ============
  // 先收起，然后测试「隐藏状态下按住 Alt+Q 展开并直接拖选」的真实用法
  const collapse = async () => {
    if ((await orbitState(w.orbit)).visible) {
      hotkey("altq", ["-HoldMs", "50"]);
      await sleep(280);
    }
    await w.orbit.click(6, 6).catch(() => {});
    await sleep(220);
  };
  const holdOpen = async () => {
    hotkey("altq-down");
    await sleep(440); // 超过 300ms 长按阈值，划选就绪
    return orbitState(w.orbit);
  };

  hotkey("altq", ["-HoldMs", "50"]);
  await sleep(260);
  let st = await orbitState(w.orbit);
  check("再次展开轮盘", st.visible && !st.docked);
  check("默认八向功能", st.fns.join(",") === "切换项目,项目资料,随手记,待办,工作台,中转站,快捷指令,交接", st.fns.join(","));
  await collapse();

  // 长按：轻抖不足 24px → 不执行不关闭
  let mark = logSize();
  st = await holdOpen();
  check("按住 Alt+Q 展开", st.visible && !st.docked);
  await w.orbit.mouseMove(st.dial.x, st.dial.y - 100);
  await w.orbit.mouseMove(st.dial.x, st.dial.y - 108);
  await sleep(60);
  hotkey("altq-up");
  await sleep(260);
  let s2 = await orbitState(w.orbit);
  check(
    "长按未达位移阈值：不执行、不关闭",
    s2.visible && !s2.docked && s2.hub === st.hub && !/orbit action|orbit_dock/.test(logSince(mark)),
    logSince(mark).split("\n").filter((l) => /orbit action/.test(l)).join(" | "),
  );
  await collapse();

  // 长按：划到目标高亮，移回中心 → 不执行不关闭
  mark = logSize();
  st = await holdOpen();
  await w.orbit.mouseMove(st.dial.x, st.dial.y - 60);
  await w.orbit.mouseMove(st.dial.x, st.dial.y - 150);
  await sleep(80);
  const litMid = (await orbitState(w.orbit)).lit.join(",");
  await w.orbit.mouseMove(st.dial.x, st.dial.y);
  await sleep(80);
  hotkey("altq-up");
  await sleep(260);
  s2 = await orbitState(w.orbit);
  check("长按划到目标会高亮", litMid.length > 0, litMid);
  check(
    "长按移回中心松开：不执行、不关闭",
    s2.visible && !s2.docked && !/orbit action/.test(logSince(mark)),
    logSince(mark).split("\n").filter((l) => /orbit action/.test(l)).join(" | "),
  );
  await collapse();

  // 长按：移出盘外 → 不执行不关闭
  mark = logSize();
  st = await holdOpen();
  await w.orbit.mouseMove(st.dial.x, st.dial.y - 60);
  await w.orbit.mouseMove(10, 10);
  await sleep(80);
  hotkey("altq-up");
  await sleep(260);
  s2 = await orbitState(w.orbit);
  check(
    "长按移出盘外松开：不执行、不关闭",
    s2.visible && !s2.docked && !/orbit action/.test(logSince(mark)),
    logSince(mark).split("\n").filter((l) => /orbit action/.test(l)).join(" | "),
  );
  await collapse();

  // 长按划到正上方「切换项目」→ 展开外圈，且不关闭不切换
  st = await holdOpen();
  await w.orbit.mouseMove(st.dial.x, st.dial.y - 60);
  const top = toScreen(st, 0, -155);
  await w.orbit.mouseMove(top.x, top.y);
  await sleep(90);
  const armedLit = (await orbitState(w.orbit)).lit.join(",");
  hotkey("altq-up");
  await sleep(300);
  s2 = await orbitState(w.orbit);
  check("长按划选命中并高亮「切换项目」", armedLit.includes("切换项目"), armedLit);
  check("划选后保持展开且展开外圈", s2.visible && s2.outer.length >= 2, s2.outer.join("|"));
  check("外圈含全部项目入口与最多 6 个项目", s2.outer[0] === "全部项目18 个" || s2.outer.some((t) => t.startsWith("全部项目")), s2.outer.join("|"));
  check("18 个项目时外圈只展示 6 个固定/最近/其余项目", s2.outer.length === 7, s2.outer.join("|"));

  // 点击外圈项目（鼠标点击）→ 切换当前项目、停靠靠左，轮盘保持可用
  const projBtnPt = await w.orbit.eval(`(() => { const b=[...document.querySelectorAll(".dial .outer.proj")][2]; const r=b.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2,label:b.textContent}; })()`);
  await w.orbit.click(projBtnPt.x, projBtnPt.y);
  await sleep(700);
  s2 = await orbitState(w.orbit);
  check("点击外圈项目：切换当前项目并停靠，轮盘仍可用", s2.visible && s2.docked && s2.hub !== "测试项目 1", `hub=${s2.hub} docked=${s2.docked}`);
  const settings = JSON.parse(fs.readFileSync(path.join(ROOT, "appdata/PromptDeck/settings.json"), "utf8"));
  check("当前项目已持久化写入", settings.activeProjectId !== "p1", settings.activeProjectId);

  // 停靠后再次 Alt+Q → 收起；后续松键不得重新打开
  hotkey("altq", ["-HoldMs", "60", "-ReleaseOrder", "alt-first"]);
  await sleep(400);
  s2 = await orbitState(w.orbit);
  check("展开时再次独立按下 Alt+Q：收起", !s2.visible);
  await sleep(300);
  s2 = await orbitState(w.orbit);
  check("收起的松键不会重新打开", !s2.visible);

  // 快速连按（Q 先松开 / Alt 先松开交替）不闪退、状态一致
  for (let i = 0; i < 4; i++) {
    hotkey("altq", ["-HoldMs", "45", "-ReleaseOrder", i % 2 ? "alt-first" : "q-first"]);
    await sleep(320);
    const s = await orbitState(w.orbit);
    check(`快速连按第 ${i + 1} 次：${i % 2 === 0 ? "展开" : "收起"}`, i % 2 === 0 ? s.visible : !s.visible);
  }
  // 最后收起（如果可见）
  if ((await orbitState(w.orbit)).visible) {
    await w.orbit.click(6, 6);
    await sleep(260);
  }
  check("最终轮盘已收起", !(await orbitState(w.orbit)).visible);

  assertNoJsErrors();

  for (const c of Object.values(w)) c.close();
  killApp();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n原生冒烟：${results.length - failed.length} / ${results.length} 通过`);
  if (failed.length) process.exitCode = 1;
}

// PD_EXE=... node scripts/dev/native-smoke.mjs --rail (exit other instances first)
async function railSmoke() {
  seed(18);
  await launch();
  const w = await connectAll();
  const click = async (win,selector,index=0) => {
    await win.eval(`document.querySelectorAll(${JSON.stringify(selector)})[${index}].click()`);
    await sleep(480);
  };
  const has = selector => w.orbit.eval(`!!document.querySelector(${JSON.stringify(selector)})`);
  const visible = win => win.eval("window.__TAURI_INTERNALS__.invoke('plugin:window|is_visible')");
  try {
    if(process.env.PD_RAIL_TEST) await sleep(3500);
    else hotkey("altq",["-HoldMs","60"]);
    await sleep(680);
    check("full wheel",await has(".dial"));
    await click(w.orbit,".dial .fn",7);
    check("handoff with rail",await has(".orbit-tools nav") && await visible(w.peek));
    await click(w.peek,".peek-close");
    check("close restores full wheel",await has(".dial") && !await visible(w.peek));
    await click(w.orbit,".dial .fn",1);
    await click(w.orbit,"nav button",3);
    check("note replaces peek",await visible(w.note) && !await visible(w.peek));
    await click(w.orbit,"nav button",1);
    check("project list",await has(".orbit-tools input") && !await visible(w.note));
    await click(w.orbit,".orbit-tools section div button",1);
    check("project restores wheel",await has(".dial"));
    await click(w.orbit,".dial .fn",7);
    await click(w.orbit,"nav button",5);
    check("independent workbench",await visible(w.manager) && !await visible(w.orbit) && !await visible(w.peek));
  } finally {
    for(const c of Object.values(w))c.close();
    killApp();
  }
}

(railOnly ? railSmoke() : main()).catch((e) => {
  console.error("SMOKE FAILED:", e.message);
  console.error("--- app.log tail ---\n" + logTail(40));
  killApp();
  process.exitCode = 1;
});
