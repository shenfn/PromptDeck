// 随手记编辑器（CodeMirror 6）冒烟：用隔离数据目录启动 PromptDeck 调试版，通过 CDP 驱动 note 窗口
// 用法：
//   1) 先启动前端 dev server：pnpm dev
//   2) PD_EXE=src-tauri/target/debug/promptdeck.exe node scripts/dev/note-editor-smoke.mjs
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
const ROOT = path.resolve(path.join(os.tmpdir(), "pd-note-smoke"));

const NOTE_ID = "11111111-1111-4111-8111-111111111111";
const SEED_BODY = "- [ ] 买牛奶 <!--td:aaaabbbb-->\n## 标题\n正文一行";

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`);
  if (!ok) throw new Error(`断言失败：${name} ${detail}`);
}

function seed() {
  fs.rmSync(ROOT, { recursive: true, force: true });
  for (const d of ["appdata/PromptDeck", "data/notes", "webview"]) fs.mkdirSync(path.join(ROOT, d), { recursive: true });
  fs.writeFileSync(
    path.join(ROOT, "appdata/PromptDeck/settings.json"),
    JSON.stringify({ sharedDir: path.join(ROOT, "data"), activeProjectId: "" }),
  );
  const note = {
    id: NOTE_ID,
    revision: 1,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    project: "",
    originProject: "",
    source: "",
    body: SEED_BODY,
    assets: [],
  };
  fs.writeFileSync(path.join(ROOT, "data/notes", NOTE_ID + ".json"), JSON.stringify(note, null, 2));
}

function readNote() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, "data/notes", NOTE_ID + ".json"), "utf8"));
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
        return (await listTargets(PORT)).length >= 5;
      } catch {
        return false;
      }
    },
    { timeout: 20000, label: "app windows / cdp" },
  );
  await sleep(800);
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

async function main() {
  seed();
  await launch();
  const targets = await listTargets(PORT);
  const target = targets.find((t) => t.title.includes("· note"));
  if (!target) throw new Error("找不到 note 窗口");
  const w = await Cdp.connect(target);

  await waitFor(async () => w.eval(`!!document.querySelector(".cm-editor")`), { label: "cm editor mounted" });
  await sleep(500);

  // 从 CodeMirror 的 state 读正文（Live Preview 会隐藏语法符号，DOM 文本已经不是原文了）
  const docText = () =>
    w.eval(
      `document.querySelector(".cm-content").cmTile?.root?.view?.state.doc.toString() ?? null`,
    );
  /** 屏幕上真实看到的文本（已隐藏语法符号 / 注释） */
  const shownText = () =>
    w.eval(`document.querySelector(".cm-content").textContent`);

  const savedBody = () => readNote().body;
  const waitSaved = (expect) =>
    waitFor(() => (savedBody() === expect ? true : false), { timeout: 8000, interval: 150, label: "保存落盘" });

  // 0. 初始装载
  check("编辑器挂载且正文与磁盘一致", (await docText()) === SEED_BODY, await docText());

  // 0.5 Live Preview：语法符号隐藏、标题上样式、任务注释隐形、复选框可点
  const shown0 = await shownText();
  check("隐藏了 # 标题符号", !shown0.includes("## ") && shown0.includes("标题"), JSON.stringify(shown0));
  check("隐藏了 <!--td:--> 任务注释", !shown0.includes("td:"), JSON.stringify(shown0));
  check("标题上了样式类", await w.eval(`!!document.querySelector(".cm-md-h2")`));
  check("复选框渲染成方框", (await w.eval(`document.querySelectorAll(".cm-task-box").length`)) === 1);
  check("复选框未勾选", (await w.eval(`document.querySelector(".cm-task-box").getAttribute("aria-checked")`)) === "false");

  // 1. 用户输入 → 反向同步给 React → 落盘（字节级）。装载后光标默认在文末
  await w.eval(`document.querySelector(".cm-content").focus()`);
  await sleep(150);
  await w.typeText("X");
  await sleep(150);
  check("输入 X 后编辑器正文变化", (await docText()) === SEED_BODY + "X", await docText());
  await waitSaved(SEED_BODY + "X");
  check("输入 X 后落盘且任务标记保留", savedBody().includes("<!--td:aaaabbbb-->"));

  // 2. 退格删掉 → 回到原样（字节级不变）
  await w.pressKey("Backspace", "Backspace", 8);
  await sleep(150);
  check("退格后正文回到原样", (await docText()) === SEED_BODY, await docText());
  await waitSaved(SEED_BODY);
  check("退格后落盘与初始 body 字节级一致", savedBody() === SEED_BODY);

  // 3. Tab 缩进 / Shift+Tab 反缩进（光标在最后一行 "正文一行" 上）
  const indented = "- [ ] 买牛奶 <!--td:aaaabbbb-->\n## 标题\n  正文一行";
  await w.pressKey("Tab", "Tab", 9);
  await sleep(150);
  check("Tab 行首插入两个空格", (await docText()) === indented, await docText());
  await w.pressKey("Tab", "Tab", 9, 8);
  await sleep(150);
  check("Shift+Tab 撤销缩进", (await docText()) === SEED_BODY, await docText());

  // 4. 列表回车续写：先把光标挪到第一行（Ctrl+Home 然后 End）
  await w.eval(`document.querySelector(".cm-content").focus()`);
  await w.pressKey("Home", "Home", 36, 2);
  await sleep(100);
  await w.pressKey("End", "End", 35);
  await sleep(100);
  await w.pressKey("Enter", "Enter", 13);
  await sleep(200);
  const afterEnter = await docText();
  check("回车续写列表标记", afterEnter.split("\n")[1] === "- [ ] ", JSON.stringify(afterEnter));

  // 5. Ctrl+Z 撤销（外部快照栈）→ 回到回车前
  await w.pressKey("z", "KeyZ", 90, 2);
  await sleep(200);
  check("Ctrl+Z 撤销回退回车", (await docText()) === SEED_BODY, await docText());

  // 6. 工具栏（程序改正文 → setDoc 路径）：加标题前缀
  await w.eval(`document.querySelector('[title="标题"]').click()`);
  await sleep(200);
  check("工具栏标题加前缀", (await docText()).startsWith("## "), await docText());

  // 7. 再撤销回原样
  await w.eval(`document.querySelector(".cm-content").focus()`);
  await w.pressKey("z", "KeyZ", 90, 2);
  await sleep(200);
  check("Ctrl+Z 撤销工具栏改动", (await docText()) === SEED_BODY, await docText());

  // 8. 落盘校验
  await waitSaved(SEED_BODY);

  // 8.5 Ctrl+B 包住选中文本（测试原生选区同步 + 快捷键）
  await w.eval(`document.querySelector(".cm-content").focus()`);
  await w.pressKey("Home", "Home", 36, 2);
  await sleep(100);
  await w.pressKey("End", "End", 35, 8);
  await sleep(150);
  await w.pressKey("b", "KeyB", 66, 2);
  await sleep(200);
  check(
    "Ctrl+B 包住选中文本",
    (await docText()) === "**- [ ] 买牛奶 <!--td:aaaabbbb-->**\n## 标题\n正文一行",
    await docText(),
  );
  await w.pressKey("z", "KeyZ", 90, 2);
  await sleep(200);
  check("Ctrl+Z 撤销加粗", (await docText()) === SEED_BODY, await docText());
  await waitSaved(SEED_BODY);

  // 9. 预览切换：切到预览（编辑器销毁）→ 切回编辑（重建）正文不丢
  await w.eval(`document.querySelector('[title="预览效果"]').click()`);
  await sleep(300);
  const previewText = await w.eval(`document.querySelector(".note-preview")?.textContent ?? ""`);
  check("预览渲染正文且不显示任务标记", previewText.includes("买牛奶") && !previewText.includes("td:"), previewText);
  await w.eval(`document.querySelector('[title="切回编辑"]').click()`);
  await sleep(400);
  check("切回编辑后 CodeMirror 重建且正文一致", (await docText()) === SEED_BODY, await docText());

  // 10. 点复选框直接切换： [ ] → [x] → 落盘 → 再点回 [ ]
  await w.eval(`document.querySelector(".cm-task-box").click()`);
  await sleep(250);
  check("点复选框切换为 [x]", (await docText()) === "- [x] 买牛奶 <!--td:aaaabbbb-->\n## 标题\n正文一行", await docText());
  await waitSaved("- [x] 买牛奶 <!--td:aaaabbbb-->\n## 标题\n正文一行");
  check("勾选后任务标记仍在", savedBody().includes("<!--td:aaaabbbb-->"));
  await w.eval(`document.querySelector(".cm-task-box").click()`);
  await sleep(250);
  check("再点一下切回 [ ]", (await docText()) === SEED_BODY, await docText());
  await waitSaved(SEED_BODY);
  check("切回后复选框回到未勾选", (await w.eval(`document.querySelector(".cm-task-box").getAttribute("aria-checked")`)) === "false");

  // 11. 光标所在行显示源码（Obsidian 行为）：把光标移到标题行，## 应重新出现
  await w.eval(`document.querySelector(".cm-content").focus()`);
  await w.pressKey("Home", "Home", 36, 2);
  await sleep(150);
  await w.pressKey("ArrowDown", "ArrowDown", 40);
  await sleep(250);
  const shownHeadingLine = await shownText();
  check("光标移到标题行后显示 ## 源码", shownHeadingLine.includes("##"), JSON.stringify(shownHeadingLine));
  // 其余行（待办行）仍然隐藏
  check("其他行依然隐藏语法", !shownHeadingLine.includes("- [ ]") && !shownHeadingLine.includes("td:"), JSON.stringify(shownHeadingLine));

  // 12. 空待办条目回车退出列表：不得留下孤立的 <!--td:--> 标记
  //     先造一个待办条目并让它拿到标记，再在它上面按回车
  await w.eval(`document.querySelector(".cm-content").focus()`);
  await w.pressKey("Home", "Home", 36, 2);
  await sleep(120);
  await w.pressKey("End", "End", 35);
  await sleep(120);
  await w.pressKey("Enter", "Enter", 13); // 续写出一个空的 "- [ ] " 行
  await sleep(250);
  await waitFor(() => savedBody().includes("<!") === false || true, { timeout: 1000 });
  await sleep(800); // 等自动保存把任务标记补到新行上
  const beforeExit = await docText();
  const newLine = beforeExit.split("\n")[1] ?? "";
  check("续写出新的待办行", newLine.startsWith("- [ ]"), JSON.stringify(beforeExit));
  check("新行已被补上任务标记", /<!--td:[A-Za-z0-9]+-->/.test(newLine), JSON.stringify(newLine));
  await w.pressKey("Enter", "Enter", 13); // 空条目回车 → 退出列表
  await sleep(250);
  const afterExit = await docText();
  check("空条目回车后不残留孤儿标记", !/^\s*<!--td:[A-Za-z0-9]+-->\s*$/m.test(afterExit), JSON.stringify(afterExit));
  check("空条目回车后该行被清空", afterExit.split("\n")[1] === "", JSON.stringify(afterExit));

  w.close();
  killApp();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n随手记编辑器冒烟：${results.length - failed.length} / ${results.length} 通过`);
  if (failed.length) process.exitCode = 1;
}

main().catch((e) => {
  console.error("SMOKE FAILED:", e.message);
  killApp();
  process.exitCode = 1;
});
