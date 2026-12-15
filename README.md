<div align="center">

<!-- Animated Title Banner -->
<img width="100%" src="https://capsule-render.vercel.app/api?type=waving&color=0:0f2027,50:203a43,100:2c5364&height=200&section=header&text=PromptDeck&fontSize=72&fontColor=ffffff&fontAlignY=38&desc=Write%20once%20%C2%B7%20Launch%20anywhere&descSize=18&descAlignY=62&descColor=7ecef4&animation=fadeIn" />

<br/>

<!-- Tech Stack Badges -->
<p align="center">
  <img src="https://img.shields.io/badge/Tauri-2-24C8DB?style=for-the-badge&logo=tauri&logoColor=white"/>
  <img src="https://img.shields.io/badge/Rust-Stable-000000?style=for-the-badge&logo=rust&logoColor=white"/>
  <img src="https://img.shields.io/badge/enigo-0.6-6E4AFF?style=for-the-badge&logo=rust&logoColor=white"/>
  <img src="https://img.shields.io/badge/Markdown-Local--First-000000?style=for-the-badge&logo=markdown&logoColor=white"/>
</p>
<p align="center">
  <img src="https://img.shields.io/badge/React-19-61DAFB?style=for-the-badge&logo=react&logoColor=black"/>
  <img src="https://img.shields.io/badge/TypeScript-6-3178C6?style=for-the-badge&logo=typescript&logoColor=white"/>
  <img src="https://img.shields.io/badge/Vite-8-646CFF?style=for-the-badge&logo=vite&logoColor=white"/>
</p>
<p align="center">
  <img src="https://img.shields.io/badge/Platform-Windows-0078D6?style=for-the-badge&logo=windows&logoColor=white"/>
  <img src="https://img.shields.io/badge/Platform-macOS(planned)-999999?style=for-the-badge&logo=apple&logoColor=white"/>
  <img src="https://img.shields.io/badge/License-MIT-F7DF1E?style=for-the-badge&logo=opensourceinitiative&logoColor=black"/>
</p>

<br/>

> **「把反复跟 AI 交代的话，沉淀成随时可用的指令」**
> 按一下热键，搜索、选择、填充项目上下文，一键粘贴到任何 AI 对话框

<br/>

</div>

---

## 🌐 项目介绍

**PromptDeck** 是一个本地常驻的 AI 指令面板（AI Prompt Launcher）。

在使用 Codex、Claude Code、Cursor 等 AI 工具开发时，那些需要反复向 AI 交代的事情——生成交接文档、先分析再改代码、完成后先跑测试、不要臆测——不应该每次都重新组织语言。

PromptDeck 把它们变成可以随时唤起、搜索、填充上下文并一键执行的快捷指令：

1. 在任意软件中按下全局热键 `Ctrl+Alt+Space`
2. 弹出类似 Windows+V 的悬浮面板
3. 搜索并选择一条指令
4. 自动替换 `{{workspace}}` `{{project}}` `{{context}}` 等项目变量
5. 一键复制，或直接粘贴到当前 AI 对话框

不接大模型 API，不绑定 AI 平台，不上传任何数据。**指令就是你磁盘上的 Markdown 文件。**

---

## 🎬 界面预览

### ⌨️ 快捷面板

![快捷面板](docs/images/panel.png)

### ⚙️ 管理中心

![管理中心](docs/images/manager.png)

---

## ✨ 主要功能

| 功能模块 | 说明 |
|:---|:---|
| ⌨️ **全局热键面板** | `Ctrl+Alt+Space` 随时唤起，无边框悬浮窗居中偏上，失焦 / `Esc` / `✕` 自动收起 |
| 🔍 **模糊搜索** | 标题 / 标签 / 分类 / 正文多词匹配，标题权重优先，数字键 `1~9` 直选 |
| 📌 **分类 · 置顶 · 最近使用** | 分类标签筛选；置顶优先；按使用次数与最近使用时间排序 |
| 🧩 **模板变量** | `{{workspace}}` `{{project}}` `{{context}}` `{{clipboard}}` `{{date}}` `{{input:标签}}`，缺失变量会提示并进入填充预览 |
| 📁 **项目上下文档案** | 每个项目分别维护 Windows / macOS 的路径映射，按当前系统自动取值，`Tab` 一键切换 |
| 📋 **一键复制 · 自动粘贴** | 默认复制并粘贴到唤起前的窗口；目标为管理员窗口或焦点还原失败时自动降级为只复制 |
| 🔥 **Markdown 热更新** | 直接编辑 `prompts/*.md`，保存后 1 秒内面板自动刷新，无需重启 |
| 🛠️ **管理中心** | 指令增删改查、实时预览、项目档案编辑、JSON / Markdown 目录导入导出 |
| 🌙 **后台常驻** | 托盘常驻、关闭窗口仅隐藏、开机自启（规划中）、单实例（规划中） |

### ⌨️ 面板快捷键

| 按键 | 行为 |
|:---|:---|
| `Ctrl+Alt+Space` | 唤起 / 收起面板（全局） |
| `↑` `↓` | 移动选择 |
| `Enter` | 复制并粘贴到原窗口 |
| `Ctrl+Enter` | 只复制不粘贴 |
| `1~9` | 搜索框为空时直接选中第 N 条执行 |
| `F1~F12` | 触发指令 frontmatter 中配置的面板快捷键 |
| `Tab` | 切换当前项目档案 |
| `Ctrl+M` | 打开管理中心 |
| `Esc` | 关闭面板并还原焦点 |

---

## 🏗️ 技术架构

```
Frontend (React 19 · TypeScript · Vite 8)
    ↕  Tauri IPC（invoke / event）
Desktop Core (Tauri 2 · Rust)
    ├─ global-shortcut   全局热键注册
    ├─ tray-icon         托盘常驻
    ├─ clipboard-manager 剪贴板读写
    ├─ dialog            导入导出文件对话框
    ├─ enigo             模拟 Ctrl+V
    └─ windows-sys       Win32: 前台窗口 / 焦点还原 / UIPI 检测
    ↕  只读写自己的目录（不安装 fs 插件）
Data Layer
    ├─ 共享资产   prompts/*.md · projects.json（Markdown + Frontmatter，可同步/备份）
    └─ 设备本地   settings.json · stats.json · app.log（%APPDATA%\PromptDeck）
```

**设计要点**

- **Local-first**：数据全部是本机文件，没有数据库、没有账号、没有云服务
- **Markdown 即数据**：指令是带 YAML Frontmatter 的 `.md`，可用 VS Code / Obsidian / AI 工具直接批量编辑
- **共享资产与设备配置分离**：`prompts/`、`projects.json` 可放同步盘或 git；热键/当前项目/统计留在本机
- **最小权限**：所有文件读写集中在 Rust `store.rs`，只碰共享目录和用户通过对话框显式选择的路径

---

## 🚀 本地运行

### 环境要求

- Rust（stable）+ MSVC Build Tools（Windows）
- Node.js 20.19+ / 22+，pnpm 9+
- WebView2 Runtime（Windows 11 自带）

> Tauri 2 环境安装参考：[Prerequisites](https://v2.tauri.app/start/prerequisites/)

### 1. 安装依赖

```bash
pnpm install
```

### 2. 开发模式

```bash
pnpm tauri dev
```

### 3. 构建可执行文件

```bash
pnpm tauri build --debug --no-bundle   # 快速出 exe（debug）
pnpm tauri build                       # release 构建 + 安装包
```

### 4. 首次启动

- 程序启动后**自动隐藏到托盘**，按 `Ctrl+Alt+Space` 唤起面板
- 首次运行会自动创建共享资产目录 `%USERPROFILE%\Documents\PromptDeck-Data\`（`prompts/*.md` + `projects.json`）并种入 6 条示例指令
- 面板底栏点「管理 ⚙」或按 `Ctrl+M` 打开管理中心
- 退出方式：托盘图标右键 →「退出 PromptDeck」

### 数据目录

| 类型 | 路径 | 内容 |
|:---|:---|:---|
| 共享资产 | `文档\PromptDeck-Data\` | `prompts\*.md`、`projects.json` |
| 设备配置 | `%APPDATA%\PromptDeck\` | `settings.json`、`stats.json`、`app.log` |

共享资产目录可用环境变量 `PROMPTDECK_DATA` 或 `settings.json` 的 `sharedDir` 指定。

---

## 📁 项目结构

```
PromptDeck/
├── src/                         # 前端（React + TypeScript）
│   ├── main.tsx                 # 入口：按窗口 label 路由面板 / 管理中心
│   ├── Panel.tsx                # 快捷面板：搜索 / 分类 / 列表 / 变量填充层
│   ├── Manager.tsx              # 管理中心：指令 / 项目档案 / 导入导出
│   ├── render.ts                # 模板变量解析与渲染
│   ├── types.ts                 # 类型定义
│   └── App.css                  # 面板与管理中心样式
├── src-tauri/                   # 桌面核心（Rust）
│   ├── src/
│   │   ├── lib.rs               # 热键 / 托盘 / 窗口事件 / 粘贴管线 / commands
│   │   ├── store.rs             # 数据层：Markdown 解析、原子写、导入导出 + 单测
│   │   └── win.rs               # Win32：前台窗口 / 焦点还原 / UIPI / 定位
│   ├── tauri.conf.json          # 窗口（main 面板 + manager 管理中心）与打包配置
│   └── capabilities/default.json
├── docs/
│   ├── V1-产品规格.md            # 产品规格与里程碑
│   └── images/                  # README 截图
├── scripts/dev/                 # 自动化验证脚本（PowerShell）
└── README.md
```

---

## 🔒 隐私与安全

- **不监听、不记录剪贴板历史**，只在你确认执行指令时写入剪贴板
- **不接任何 AI API、无遥测、无账号系统**，所有数据留在本机
- 指令、项目档案、统计全部是本地文件，可随时用编辑器查看与迁移
- 不安装 `tauri-plugin-fs`：文件读写只通过 Rust 命令，范围限定在共享资产目录与用户显式选择的导入导出路径
- Windows 管理员窗口受 UIPI 限制无法自动粘贴，此时自动降级为只复制

---

## 🗺️ 路线图

- [x] V1 · M0 风险探针（热键 / 焦点 / 粘贴管线）
- [x] V1 · M1 快捷面板 + Markdown 数据层 + 热更新
- [x] V1 · M2 管理中心 + 模板变量 + 项目档案 + 导入导出
- [ ] V1 · M3 打包（release 安装包 / 开机自启 / 单实例 / 降级提示）
- [ ] V1.1 Git 只读状态（分支 / 最近提交 / 变更）、设置界面（自定义热键 / 共享目录）
- [ ] V2 项目上下文自动组合、CLI / Agent 集成、多步骤指令工作流
- [ ] macOS 适配验证

---

## 🤝 贡献

欢迎提交 [Issue](https://github.com/shenfn/PromptDeck/issues) 或 [Pull Request](https://github.com/shenfn/PromptDeck/pulls) 参与共建！

---

## 📄 许可证

本项目基于 [MIT License](LICENSE) 开源。

---

<div align="center">

<img width="100%" src="https://capsule-render.vercel.app/api?type=waving&color=0:2c5364,50:203a43,100:0f2027&height=100&section=footer"/>

</div>
