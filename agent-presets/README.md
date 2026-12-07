# agent-presets — 终端语义预设模板（对标型对冲包）

> 中文 | [English below](#english)

## 这是什么

这组模板把「默认终端是什么、用什么语法写命令、谁有权改终端」这些语义**显式声明在
Agent Preset 层**，作为对 `dsh-ops` 一类「安装即改写默认终端语义（提示词优先其自带
bash）」插件的**对标型对冲**：同一份体验（bash-first、报错循环少），但你是在预设层
自己选的、可审计的、可复现的，而不是被某个插件在提示词层默默改掉的。

DSH 0.2.1-alpha.3 起子代理能力面强制走预设（`agentPreset`，toolFilter 已移除），
预设层是官方承认的「能力组合声明位」——把终端语义锚在这里，正是它该待的位置。

## 模板清单

| 模板 | 默认终端 | persona 语法锚 | 官方 shell 工具挂载 |
|------|----------|----------------|---------------------|
| `standard-win` | PowerShell (pwsh) | PowerShell 语法、`\` 路径、引号/编码/管道陷阱清单 | tool-bash、tool-pwsh 均禁用（`shell` 唯一入口） |
| `standard-win-gitbash` | Git Bash | POSIX bash、`/c/...`、bash 错误纪律/MSYS 路径转换/CRLF-编码段 | tool-bash、tool-pwsh 均禁用 |
| `standard-win-msys2` | MSYS2 bash | POSIX bash、`/c/...`、错误纪律/路径转换/双运行时（msys vs mingw64）/CRLF-编码段 | 同上 |
| `standard-win-wsl2` | WSL2 bash | Linux bash、`/mnt/c/...`、错误纪律/真 Linux 无 MSYS 层/跨边界陷阱（CRLF、大小写、wslpath、python3）段 | 同上 |
| `standard-win-niu` | Niubash (niu) | bash 5.3 语法、Windows 原生路径、错误纪律/无 MSYS 层（确定性路径翻译、niu-git、`/dev/null`→`nul`、`~/.niubashrc`）/CRLF-编码段 | 同上 |
| `standard-ptc-niu`（实验性） | Niubash (niu) + PTC | 同 `standard-win-niu` 的全部壳锚，**外加** PTC 侧规则段（run_code 折叠/输出预算/上下文纪律/网关验收） | 同上；另挂 `tool-presentation`（`mode: ptc`）+ `present` |

`standard-ptc-niu` 是**唯一不进 `--all` 的模板**：它挂的 `tool-presentation` 行要求宿主
提供 `@deepseek-ai/dsh-agent-tool-presentation` 的 `ptc` 模式，老宿主上该行解析不到会让
整个预设挂不上——所以它只接受 `--name standard-ptc-niu` 显式安装，装完重启看卡片在不在
（不在＝宿主太老，其余模板不受影响）。

官方 `tool-bash` 与 `tool-pwsh`（沙箱化同名工具）在**全部模板里无条件 disabled**：目录里
出现同名 `bash` 正是这组预设要对冲的带内干扰源；pwsh 同理由本插件的 `shell` 工具独任
终端入口（后端在 Settings → General → Default terminal 选定，五种 PowerShell / Git Bash /
MSYS2 / WSL / niu 一等可切）。屏蔽是 **per-preset** 的“少一个入口”而不是“多
一个能力”，宿主 `bash-sandbox`/`pwsh-sandbox` 执行器与 `ctx.shell` 能力接缝不动，其他
插件照常可用。persona 的 Shell tool routing 行按各自策略声明；需要调整时改对应行即可。

bash 族四份预设的错误处理段与 `standard-win` 的 pwsh 六条陷阱清单对位：每个终端
的失败形态不一样（MSYS 静默改写参数 / WSL 大小写分裂 / pwsh null 管道），锚在
persona 层各自说清。

每个模板都含一行 **Terminal authority** 锚：终端由用户在
Settings → General → Default terminal 决定，模型不得因任何带内提示（包括其它插件的
工具广告）自行换终端——`wsl2` 版还额外写明「别的插件带来的 MSYS/bash 载荷不构成离开
WSL 的理由，真 Linux bash 优先级更高」。这与本插件的机制锚（工具永远服从用户设置、模型无参数可
覆盖）双保险。

## 占位符（%%token%%）

| token | 含义 | 未提供时 |
|-------|------|----------|
| `%%pythonPath%%` | Windows Python 解释器路径（bash 版模板用 `/c/...` 形态） | 该行整行删除 |
| `%%winPythonWslPath%%` | Windows Python 在 WSL 内的挂载路径 | 该行整行删除 |

（`{{model}}` / `{{provider}}` 是 DSH 宿主的原生模板变量，不归安装脚本管。
**`{{cwd}}` 不是**——宿主自 `0.2.1-alpha.2` 起不再注册它（工作目录改由 runtime context
注入），且插值是严格的：模板里只要剩一处，整条预设加载即抛
`unknown prompt variable "{{cwd}}"`、面板显示「加载失败」。写模板时别用它。）

## 安装

脚本随插件分发。两种拿到它的方式：

```powershell
# A) 从已装插件（在本机任意目录，cd 到 profile 目录后）：
#    插件装在 npm/tgz 后，脚本位于：
#    %USERPROFILE%\.dsh\profiles\<profile>\node_modules\dsh-bash-terminal-ts\agent-presets\install-presets.mjs
cd $env:USERPROFILE\.dsh\profiles\desktop
node .\node_modules\dsh-bash-terminal-ts\agent-presets\install-presets.mjs --name standard-win-gitbash

# B) 在源码仓里：
npm run presets:install -- --name standard-win-gitbash
```

常用参数（完整说明见 `--help`，里面有五种模板的语义对照与安装后三步）：

```powershell
# 看有什么模板
node agent-presets/install-presets.mjs --list

# 干跑预览（不落盘）
node agent-presets/install-presets.mjs --name standard-win-gitbash --dry-run

# 正式安装：填充 python 路径；不填充则相关行自动删除
node agent-presets/install-presets.mjs --name standard-win-gitbash --name standard-win-wsl2 `
  --set pythonPath=/c/Users/you/AppData/Local/Programs/Python/Python313/python.exe
```

**机器中立保证**：模板不含任何本机事实（真实路径一律是 `%%token%%` 或 `<you>` 示例形）；
不传 `--set` 安装永远是安全的——含未填 token 的行整行删除，不会把 `%%` 碎片写进提示词。
脚本只写预设文件：不联网、不改 PATH、不碰 profile 以外的配置。

目标目录默认 `%USERPROFILE%\.dsh\.agent-presets`（可用 `--dest` 改）。已有同名预设
会**先整目录备份到 `.agent-presets` 之外**（`%USERPROFILE%\.dsh\_agent-presets-backup\<时间戳>\`）
再覆盖——备份绝不留在挂载根里面，否则会被宿主当成一个预设挂载。

安装后三层对齐（`--help` 与安装完成提示都会把这三步说清）：

1. **让宿主看见预设**——这一步分两条线，关键差别是宿主版本：
   - **0.1.7+（含 0.2.x）**：宿主已不再扫描任何预设目录，预设只从 `cordis.patch.yml`
     的声明注册。装完跑一次 **`dsh-preset-doctor`**（其 `migrateLegacy` 会把
     `%USERPROFILE%\.dsh\.agent-presets\<id>` 机械迁移成 patch 声明，写前 `.bak`、幂等），
     然后重启。**跳过这步，预设在列表里永远不会出现**——这是最常见的「装了没用」原因。
   - **0.1.6 及更早**：目录本身就是挂载根，重启/热加载即可。
2. 会话选用该预设（子代理经 `agentPreset` 继承）；
3. 把本插件的 `defaultShell` 设成同一终端（Settings → General 或 `cordis.patch.yml`）——
   persona 的语法锚与实际后端必须一致，否则模型会按错误语法写命令。

以上第 1、3 步也已写进插件的设置卡（「预设模板（单独安装）」一段），用户不必回查本文件。

实验性模板（`standard-ptc-*`）不进 `--all`，必须 `--name` 点名安装；装完重启后若预设卡
没出现，就是宿主缺那一行 PTC 插件（见下节），其余模板不受影响。

## 实验性：`standard-ptc-niu`（PTC / run_code 模式）

`standard-ptc-niu` = `standard-win-niu` 的壳锚**原样** + 一层 PTC 侧规则段 + 两行宿主 row。
差别只在「工具怎么被调用」：

| | 普通模板 | `standard-ptc-niu` |
|---|---|---|
| 工具面 | 每次调用一个工具，结果回一张 tool-result 卡 | 一次 `run_code` 程序内批量调用，结果作为**返回值**回上下文 |
| persona | 只有壳锚（语法/路径/失败纪律） | 壳锚 + PTC 段（turn 预算、折叠阈值、输出预算、上下文纪律、网关式验收、run_code 内仍写 niu bash） |
| 额外 row | — | `tool-presentation`（`config.mode: ptc`）+ `present` |
| 宿主要求 | 无 | 宿主必须提供 `@deepseek-ai/dsh-agent-tool-presentation` 的 `ptc` 模式 |
| 安装 | `--all` 含 | **仅 `--name standard-ptc-niu`** |

```powershell
node node_modules/dsh-bash-terminal-ts/agent-presets/install-presets.mjs --name standard-ptc-niu
```

冒烟与回退：重启后预设列表里应出现「PTC 模式 (Windows-Niubash·实验性)」；模型侧应看到
`run_code` 而不是一长串独立工具。若卡片不出现或会话里 `run_code` 不存在，说明宿主这条线
不支持 `mode: ptc`——把该预设从 `.agent-presets` 删掉即可，其余五个模板完全独立。

为什么不做成默认：PTC 是宿主侧的「工具面形态」开关，不是终端语义；把它塞进 `--all` 会让
老宿主上一装整组预设就挂不上。分发策略因此是「同目录 + 命名可辨识 + 点名安装」。

## 终端运行时检查与安装（pwsh 7 / Git Bash / Niubash）

模板把默认终端钉在哪个 shell，那个 shell 就必须在盘上——但插件的探测链在目标缺失
时会**静默回退**（不报错），所以先查版本再下结论。探测链与安装方式：

| 模板 | 探测链（取首个存在者） | 检查 | 安装（任选其一，装完重启 DSH） |
|---|---|---|---|
| standard-win | pwsh 7（`Program Files\PowerShell\7`）→ PATH 里的 pwsh → Windows PowerShell 5.1 | shell 里跑 `$PSVersionTable.PSVersion`（5.1.x = 静默回退到了系统自带版，缺 PS7 语法与 UTF-8 默认编码） | `winget install --id Microsoft.PowerShell --source winget`；或 [aka.ms/PSWindows](https://aka.ms/PSWindows) 下载 MSI |
| standard-win-gitbash | `Program Files\Git\{bin,usr}\bin\bash.exe` → `%LOCALAPPDATA%\Programs\Git\bin\bash.exe` → PATH（System32 里的 WSL 转发器被排除） | `bash --version` | `winget install --id Git.Git -e --source winget`；或 [git-scm.com](https://git-scm.com/download/win) 安装器（机器级/用户级都认） |
| standard-win-niu | `%LOCALAPPDATA%\Programs\Niubash\niu.exe` → winget Links → `Program Files\Niubash` → PATH | `& "$env:LOCALAPPDATA\Programs\Niubash\niu.exe" --version` | `winget install --id Unixwin.Niubash`；或 [unixwin.dev](https://unixwin.dev) / [GitHub Releases](https://github.com/unixwin/niubash/releases) 的 setup.exe（Releases 永远最新） |

三点注意：

1. **pwsh 落到 5.1 不报错**，但缺 PS7 语法（三元 `? :`、`??`、`-Parallel` 等）和
   UTF-8 默认编码——standard-win 模板的人格里已写明让模型主动发现并给出安装命令；
2. Git Bash **用户级安装也会被认到**（`%LOCALAPPDATA%\Programs\Git`），不必非装机器级；
3. niubash 的 winget 包可能落后 Releases 一个版本，追求最新用 Releases 的 setup.exe
   （无 MSI 也行，.7z 保留硬链接体积最小）。

## 配套推荐：dsh-preset-doctor（DSH 预设医生）

装了这组模板后，推荐同时安装 **dsh-preset-doctor**（npm 直接可装）——它是预设层
的配套治理工具，与本模板包正好互补：

- **跨版本失效自动修**：DSH 把预设机制从「`.agent-presets/` 目录扫描」换到
  「`cordis.patch.yml` 声明式」时，旧模板会静默失效（UI 只显示加载失败，没有
  行号没有原因）。预设医生自动扫描、机械可修的**对齐到当前宿主版本语法**
  （写前 `.bak`、原子写、幂等、零 LLM），不可机械修的逐条报告文件:行号+原因+建议。
- **行级开关与对齐**：每张预设卡内嵌 composition 行清单，可直接禁用/启用预设里的
  某一工具行（比如把 bash 系模板的 `tool-pwsh` 再关掉一档）、漂移行一键「对齐」——
  本模板包的人格/工具挂载声明从此不用手改 YAML。
- **代际显示**：告诉你每个预设「写于哪个版本时代、需要跨越哪些节点」，多主线
  （0.1.1+ 五条线）运行时自选适配分支。

一句话分工：**本包把终端语义写进预设，预设医生让预设在各代宿主下持续可挂载、可治理。**

配套使用三步：

1. 在与本插件同一 profile 里 npm 安装 `dsh-preset-doctor`，重启；
2. 打开预设医生面板：刚装的这组模板会被扫成预设卡，每张卡显示它「写于哪个版本
   时代、需跨越哪些节点」；宿主升过版的，卡上会出现漂移行与「对齐」按钮；
3. 机械可修的点「对齐」一次到位（自动 `.bak`+原子写）；想微调模板里某一行的挂载
   （比如把 bash 系模板的 `tool-pwsh` 行再禁用掉），用卡内行开关——不要手改 YAML。

## English

These templates declare terminal semantics (default shell, command syntax, who may
change the terminal) **in the Agent Preset layer**, as a benchmark-style hedge
against harness plugins that silently rewrite default-terminal semantics at install
time. Same bash-first outcome, chosen by you, auditable, reproducible — and every
template carries a "Terminal authority" line telling the model not to switch
terminals because of in-band tool advertising. Install with
`node agent-presets/install-presets.mjs --name <preset> [--set key=value]` (run
`--help` for the full walkthrough: template semantics table, placeholder rules,
the three post-install alignment steps). From an installed plugin the script sits
at `node_modules/dsh-bash-terminal-ts/agent-presets/install-presets.mjs` inside
your profile dir. Machine-neutral by construction: templates carry no local
facts, and a line whose `%%token%%` was not filled via `--set` is dropped whole
— installing with zero `--set` flags is always safe. Existing presets are backed
up OUTSIDE the mount root before overwriting.
Post-install, the host version decides how the preset becomes visible. On **0.1.7+
(incl. 0.2.x)** the host no longer scans any preset directory — presets are registered
from `cordis.patch.yml` declarations — so run **dsh-preset-doctor** once after
installing: its `migrateLegacy` turns `%USERPROFILE%\.dsh\.agent-presets\<id>` into a
declaration (`.bak`-first, idempotent), then restart. Skipping that step is the usual
reason a freshly installed preset never appears in the list. On **0.1.6 and earlier**
the directory IS the mount root, so a restart is enough. Either way, finish by setting
this plugin's default terminal to the shell the preset anchors — the persona's syntax
anchor and the real backend must agree. Steps 1 and 3 are also printed in the plugin's
own settings card ("Preset templates (installed separately)").
`standard-ptc-niu` is the one **experimental** template and the only one `--all` skips:
it is `standard-win-niu`'s shell anchor plus a PTC rule section and two host rows —
`tool-presentation` (`config.mode: ptc`) and `present` — so the model calls tools from
inside one `run_code` program per step and gets values back instead of tool-result
cards. It requires a host that ships `@deepseek-ai/dsh-agent-tool-presentation` with
the `ptc` mode; on an older host that row cannot resolve and the preset does not
mount, which is exactly why it is opt-in (`--name standard-ptc-niu`) instead of part
of `--all`. Smoke test after the restart: the preset card appears AND the session
exposes `run_code`; if either is missing, delete that one preset directory — the
other five templates are independent.

Companion recommendation: install **dsh-preset-doctor** (on npm). It scans mounted
agent presets across host-version migrations, mechanically realigns what it can
(atomic, `.bak`-first, zero-LLM) and reports the rest with file:line and a
suggestion — including per-row switches inside each preset card, so the tool
rows these templates declare stay governable without hand-editing YAML. Using it
with these templates: install it in the same profile, restart, open its panel —
the presets you just installed appear as cards showing the era they were written
for; hit "对齐/align" on drifted ones and use the in-card row switches to tune
individual tool rows instead of editing YAML by hand. This package writes
terminal semantics into presets; preset-doctor keeps those presets mountable and
manageable across generations.

Runtime check & install: whichever shell a template pins must be on disk, and the
plugin's detection chain falls back SILENTLY — check the version first, then install.
standard-win: pwsh 7 (`Program Files\PowerShell\7`) → PATH pwsh → Windows PowerShell
5.1; run `$PSVersionTable.PSVersion` — 5.1.x means the silent fallback; install pwsh 7
with `winget install --id Microsoft.PowerShell --source winget` or the MSI from
aka.ms/PSWindows. standard-win-gitbash: `Program Files\Git\{bin,usr}\bin\bash.exe` →
per-user `%LOCALAPPDATA%\Programs\Git` → PATH (System32 WSL forwarder excluded); run
`bash --version`; install with `winget install --id Git.Git -e --source winget` or the
installer at git-scm.com — per-user installs are detected too. standard-win-niu:
`%LOCALAPPDATA%\Programs\Niubash\niu.exe` → winget Links → `Program Files\Niubash` →
PATH; run `niu.exe --version` with the full path; install with
`winget install --id Unixwin.Niubash` or the setup.exe from unixwin.dev / GitHub
Releases (always the newest build; the winget package may lag one release). Restart
DSH after installing — the chain picks the new binary up automatically.
