## 0.12.1 (2027-01-02)

- **默认历史文件跟随 `DSH_HOME`**：未配置显式 `historyPath` 时改用新增的 `defaultScreenHistoryPath()`（`DSH_HOME` 去空白后非空优先，空白/缺省回退 `~/.dsh`）；显式 `historyPath` 仍优先。`test/history.ts` 新增回归断言覆盖 DSH_HOME / 空白 / 空串 / 缺省四种情形。
- **`dsh.dataDirs` 升级 v3**：区域改为 `bash-terminal-history`（`root: "dshHome"`、`path: "dsh-bash-terminal-ts"`、`role: "config"`，带凭据/日志类 `exclude`），与 DSH_HOME 解析后的落盘根一致；validator `--strict` 0 error / 0 warning。
- BDD 镜像随 `src/history.ts`、`src/index.ts` 及既有漂移重新生成。

## 0.12.0 (2027-01-02)

- **`dsh.dataDirs` 协议 v2 声明**：`package.json` 的 `dsh` 字段新增 `dsh-bash-terminal-ts-data`（`root: "osHome"`、`path: ".dsh/dsh-bash-terminal-ts"`、`role: "config"`），声明终端命令历史 `history.json`（该路径硬编码 `homedir()/.dsh`，不跟随 `DSH_HOME`）。仅静态元数据，不新增运行时依赖。
- 验证：`dsh-data-dirs validate` ok（v2，1 area，0 error / 0 warning）；typecheck / lint / test / build 全绿。

## 0.11.40 (2026-12-30)

**Niubash 预设挂载 host-bound `bash`：远程工作区会话的终端命令直通远端执行主机。**

- `standard-win-niu` 与实验性 `standard-ptc-niu` 删除 `tool-bash` 行的 `disabled: true`。远程工作区（dsh-remote-workspace）把 host-bound 的 `bash` 绑定到远端执行主机，而插件的 `shell` 只在本地主机运行，远程调用会返回 `HOST_UNSUPPORTED`。
- persona 的 Shell tool routing 改为分段指引：本地会话继续用 `shell`（Niubash）；绑定非本地执行主机后所有终端命令改用 `bash`（远端 Linux bash，cwd 为会话远程根）。`tool-pwsh` 在全部模板保持禁用。
- 测试：`test/presets.ts` 增加护栏——两个 niu 模板必须挂载 `tool-bash` 且带远程指引，其余模板 `tool-bash` 与全部模板 `tool-pwsh` 仍为 disabled；`agent-presets/README.md` 同步说明。
- 实测（2026-12-30）：重启后 remote-coding 会话 `request/header` 工具数 80→81 且含 `bash`，模型首步即调用 `bash` 执行 `uname -s; whoami; pwd` → Linux / joshua / /data/remote-workspace/coding。

## 0.11.39 (2026-12-26)

**0.11.39-rc.1 转正式，并带上底部工作台多 shell 页签的 betterSidebar 作用域重绑修复。**

- betterSidebar 重绑：多 shell 页签经 `ctx.inject` 作用域注册；首启已有服务、晚到或被替换时都绑到当前服务并释放旧注册，服务撤回时恢复 native 页签。
- 测试：`test/client.ts` 扩服务晚到/撤回/替换回归，断言旧作用域释放、替换后重新注册且同一页签身份不变。
- 下方 0.11.39-rc.1 的 DSH 0.4.0-alpha.1 适配（预设模板去失效行、宿主声明上界 `<0.5.0-0`）同批转正。

## 0.11.39-rc.1 (2026-12-24)

**适配 DSH 0.4.0-alpha.1：预设模板去失效行与宿主声明上界 `<0.5.0-0`。**

- 6 个 `agent-presets/standard-*/agent.cordis.yml` 删除 alpha.1 已不存在的 `workflow-ptc`、`tool-workflow`、`tool-ralph`、`tool-subagent-list-agents` 行与 `isolate.workflowEngine`；相关注释/文档同步。
- `standard-ptc-niu` 改用 `tool-registry-ptc`（`@deepseek-ai/dsh-tool-registry-ptc`）；`test/presets.ts` 加退休包/旧行/PTC 行护栏。
- `engines.dsh` 与 `@deepseek-ai/dsh-*` peer 上界同步为 `<0.5.0-0`；验证：build + 8 组测试 + browser 全过，preset guard 6 templates，BDD anchors 4/4；rc 通道发布不改变 `latest`。

## 0.11.38 (2026-12-18)

**对齐 DSH 0.3.0-rc.4：`shell` 工具执行/回放接受省略 `description`，模型 schema 仍必填。**

- 执行/回放面：`defineTool` 以非必填的 `description` 编译，注册副本把 `required: ["description", "command"]` 补回模型面；`validateArgs` 对 `undefined` 放行，显式 `null` / 非字符串 / 空串 / 纯空白仍报 `invalid description: expected a non-empty string`。
- 呈现面：省略时前景 `terminal` CallView 不带 `description` 键（仍带 `title` / `cwd`），后台 `generic` CallView 不带 `content` 键；带值时输出逐字段不变。
- 测试：`test/unit.ts` 覆盖 `validateArgs` 的省略与非法分支；`test/apply.ts` 覆盖注册面 `required`、无 description 的 `execute`、四种 `presentCall` 与省略 description 的 `presentResult`。

**文档与设置卡：五种终端运行时的安装指引补齐，预设模板「默认不启用」说清并给出一句提示词。**

- `agent-presets/README.md` 的「终端运行时检查与安装」由三行表扩成五种后端逐节说明（pwsh 7+ /
  Git Bash / MSYS2 / WSL2 / Niubash）：探测链、自检命令、官方下载地址（winget 包 id、官方安装器、
  Releases、官方文档、国内镜像）、安装步骤、验证方法与各自的坑（`msys2.exe` 不能用、
  `System32\bash.exe` 是 WSL 转发器、pwsh 5.1 静默回退、Cygwin 系受限沙箱知情同意）。中英双语同步。
- 主 README（中/英）新增「终端运行时（前置条件）」表：一条 winget 命令 + 官方下载/文档 + 自检，
  并链到逐节说明。
- **预设模板默认不启用**这一事实补进三处：设置卡新增「默认不启用」一行与一句可直接发给模型的
  注册提示词（`presets.off` / `presets.prompt`，10 语言）；`agent-presets/README.md` 安装节开头
  写明「装插件不会出现预设卡」并给出同一句提示词；主 README 预设段落同步。
- 其余 7 个语言 README（fr/de/it/ru/es/pt）同步新增「终端运行时」表，并补上此前缺失的 `niu` 后端行；
  pt 版预设段补「默认不启用」。
- 设置卡提示词从一条普通灰字改为独立的等宽底纹块（`.btPrompt`），窄面板下不横向溢出
  （320/480/760 px 实测 `scrollWidth == clientWidth`）。
- `test/client.ts` 增护栏：10 语言都必须有 `presets.off` / `presets.prompt`，提示词必须点名
  `install-presets.mjs --name <模板>` 与 `dsh-preset-doctor`，且 `client.tsx` 必须真实渲染这两个键。

## 0.11.37 (2026-12-13)

**0.3.0-rc.1 兼容声明：宿主上界与 React peer 一并放宽。**

- 声明面：engines.dsh 上界统一到 <0.4.0-0（0.3.0-alpha.1 / 0.3.0-rc.1 放行，0.4 明确不承诺）。
- React peer 按实测判据放宽为 ^18.2.0 || ^19.0.0（无自带副本，无 ReactDOM.render / hydrate / findDOMNode / 字符串 ref / 函数组件 defaultProps 命中）。

## 0.11.5 (2026-12-09)

> 预发布 `0.11.5-rc.2` 同内容转正式（构建与全量测试通过、`npm pack` 解包后文件结构核对通过），此为其正式版。内容见下方 rc.2 / rc.1 节。

- 分发预设的 `{{cwd}}` 死引用与 `@deepseek-ai/dsh-workflow-worker-thread` 退役包名修复随正式版发布：6 份模板装下来即拒载的问题消除，并新增 `test/presets.ts` 护栏防止六份复制再次漂移。
- 安装器目标目录改为 `.agent-presets`（与 README/`--help` 一致，`dsh-preset-doctor` 的 `migrateLegacy` 能扫到），安装完成提示按宿主世代分叉，设置卡新增「预设模板（单独安装）」段。
- 版本字面量单源化钩子（`prebuild`/`prepack` → `scripts/star-version.mjs`）继续生效，正式版 `STAR_VERSION` 与 `package.json` 一致。

## 0.11.5-rc.2 (2026-12-07)

**把 rc.1 漏在同一份文件里的错信息清掉。**

- **`agent-presets/README.md` 仍在宣称 `{{cwd}}` 是宿主原生变量**：rc.1 删掉了 6 个模板里的
  全部 `{{cwd}}` 引用，却留下这行说明——而它正是当初让六份模板一起相信"这个变量还活着"的
  源头。照它写模板仍会整条拒载。现改为只列 `{{model}}` / `{{provider}}`，并显式写明
  `{{cwd}}` 自 `0.2.1-alpha.2` 起不再注册、残留一处即抛 `unknown prompt variable`。
- 无代码行为变更；`test/presets.ts` 护栏不变。

## 0.11.5-rc.1 (2026-12-07)

**分发预设从 npm 装下来就挂载失败的修复。** 这一版修的是「装了以后整条预设拒载」的两处死引用，
并加了一条不许再靠六份复制传播的护栏。

- **`{{cwd}}` 死变量（预设整条拒载）**：宿主自 `0.2.1-alpha.2` 起不再注册 `cwd` prompt 变量
  （工作目录改由 runtime context 注入），而插值是严格的——预设里只要剩一处，加载即抛
  `unknown prompt variable "{{cwd}}"`，面板显示红色「加载失败」。6 个分发模板的 persona 首行
  都带着 `Your working directory is {{cwd}}.`，因此 6 个变体全部中招。现已删除全部引用；
  顺带把 `# `{{model}}` and `{{cwd}}` resolve from ...` 这句错注释改掉——正是它让六份模板一起
  相信这个变量还活着。
- **`@deepseek-ai/dsh-workflow-worker-thread` 改名（预设装得上但挂不住）**：该包自 `0.1.6-alpha.1`
  起叫 `@deepseek-ai/dsh-workflow-ptc`。`{{cwd}}` 修好之后，`delegation` 组仍会因旧包名解析失败
  而拒载，同一批修掉（`id` 与 `name` 一并改，与 live 配置同名同形）。
- **新增 `test/presets.ts` 护栏**（零依赖纯文本扫描，已接进 `npm test`）：断言 6 个模板里
  `{{...}}` 变量名 ⊆ `{model, provider}`、全文无 `{{cwd}}`（注释也算）、无退役包名且必须有新包名、
  每行 `name:` 都是可解析的包。反转验证过：把 `{{cwd}}` 塞回去，测试立刻红。

**预设「装了没用」的两处断点补上说明，并修掉安装器写错目录名的 bug。**

- **`install-presets.mjs` 目标目录 `agent-presets` → `.agent-presets`**：README 与 `--help` 一直写的是带点的 `.agent-presets`，代码却写成不带点的，而 `dsh-preset-doctor` 的 `migrateLegacy` 只扫带点的那份——照文档装的模板因此既不被旧宿主挂载、也不会被迁移，静默失效。现在代码与文档一致。
- **安装后提示按宿主世代分叉**：0.1.7+（含 0.2.x）宿主不再扫描预设目录，预设只从 `cordis.patch.yml` 声明注册，装完必须跑一次 `dsh-preset-doctor` 迁移再重启；0.1.6- 目录即挂载根，重启即可。`--help`、安装完成提示、`agent-presets/README.md` 中英双语同步。
- **设置卡新增「预设模板（单独安装）」段**（10 语）：写明装插件 ≠ 装预设、默认终端须与预设 shell 一致，并直接给出安装命令——用户不必回查 README。
- 断言：`test/client.ts` 校验 10 个语言包都带 `presets.title/hint/command`，且命令指向本包实际发布的安装器路径。

## 0.11.4 (2026-12-07)

> 预发布 `0.11.4-rc.2` 同内容转正式（构建与全量测试通过、CI 绿、`npm pack` 解包后文件结构核对通过），此为其正式版。内容见下方 rc.2 节。

- 首个 PTC / `run_code` 形态的可分发预设模板 `standard-ptc-niu` 随正式版发布（opt-in 点名安装，`--all` 仍只装 stable 模板）。
- 版本字面量单源化钩子（`prebuild`/`prepack` → `scripts/star-version.mjs`）继续生效，正式版 STAR_VERSION 与 `package.json` 一致。

## 0.11.4-rc.2 (2026-12-07)

> 预发布：PTC 模板首次以插件分发形态发布，走 rc 线验收；内容确认后同内容转 0.11.4 正式。

**新增实验性 PTC 预设模板 `standard-ptc-niu`（首个 PTC / `run_code` 形态的可分发预设），并把安装器的「幽灵模板」清掉。**

- **`agent-presets/standard-ptc-niu/`（新模板，含 `agent.cordis.yml` + `preset.yml`）**：= `standard-win-niu` 的全部壳锚（bash 5.3 语法 / 确定性路径翻译 / pattern 位置风险 / glob 锚定 / rg 遍历 / workdir 形态 / 无 MSYS 层 / CRLF）**原样保留**，另加 13 条 PTC 侧规则段（turn 预算、折叠阈值「3+ 次独立调用折成一个 run_code 程序」、输出预算、上下文纪律、网关式一次验收、run_code 内仍写 niu bash 而非宿主示例的 PowerShell），并挂两行宿主 row：`tool-presentation`（`config.mode: ptc`）+ `present`。persona 用 `prefix`（壳锚、宿主渲染 `{{model}}`/`{{cwd}}`）+ `suffix`（PTC 段）分工，与 live 的 flash PTC 块同构但不带 flash 品牌词。
- **分发策略：opt-in 点名安装**。`install-presets.mjs` 以 `standard-ptc-` 前缀识别实验模板：`--list` 分两行列出 stable / experimental，`--all` 只装 stable（老宿主缺 `@deepseek-ai/dsh-agent-tool-presentation` 的 `ptc` 模式时该行解析不到会让预设挂不上，整组 `--all` 便全军覆没），`--name standard-ptc-niu` 仍可显式安装；`--help` 增加实验模板小节与「宿主太老＝卡片不出现，其余模板不受影响」的回退说明，安装完成提示对 PTC 选择加一条宿主要求提醒。
- **清掉已删模板的残留文档/文案**：`--help` 仍在列 `standard-win-payload`（该模板与载荷后端已于 0.8.x 移除，`SHELLS` = powershell/gitbash/msys2/wsl/niu/cmd），`--all` 处的 payload 双层 opt-in 收尾提示、README 模板表 payload 行、README「与钉版 POSIX 载荷的衔接」整节、中英文 README 的「钉版载荷」变体措辞一并删除/改写为现状。
- **README（`agent-presets/README.md` 中英双语 + 顶层 `README.md`/`README.en.md`）**：模板表补 `standard-ptc-niu` 行，新增「实验性：`standard-ptc-niu`（PTC / run_code 模式）」小节（与普通模板的差异对照表、点名安装命令、重启后冒烟判据、不做的原因）。
- **版本字面量自愈钩子补齐**：本仓此前缺 `scripts/star-version.mjs` 与 `prebuild`/`check:version` 挂钩（version-guard 的 wiring 检查此前报 NOWIRE），STAR_VERSION 只能靠人工跑 `_tools/star-row/sync.mjs` 派生；本次补上后，任何 `npm run build` / `npm pack` / `npm publish` 之前都会自动从 `package.json.version` 重烘字面量，与其余各仓同构。
- **验证**：`--list` / `--all --dry-run` 输出正确（`--all` 恰为 5 个 stable，PTC 不在其中）；`--name standard-ptc-niu --dest <tmp>` 渲染后 `js-yaml` 解析 18 行、`tool-presentation`/`present` 行正确、占位符零残留、未传 `--set` 时 python 行整行删除；模板与 `standard-win-niu` 共用同一份壳锚（`diff` 只多出 suffix 段与两行 PTC row）；`npm run build` + 全量 `npm test`（unit/apply/client/history/terminal/shells/webterminals/browser）全绿；`verify-package.mjs` V1-V6 全过（V4 因预发布要求 `publishConfig.tag=rc`）。

## 0.11.4-rc.1 (2026-12-07)

**预发布：版本字面量门禁落地 —— STAR_VERSION 页脚此前停在 0.11.3，与 package.json 0.11.4-rc.0 漂移；本次同步并纳入集中门禁 `_tools/star-row/version-guard.mjs`。**

# Changelog

## 0.11.4-rc.0 (2026-12-07)

**预发布：预设提示词三轮实测修正（路径误用采集 2026-12-07），纯 agent-presets 模板内容，无 src/lib 代码变更。**

数据源：全量 460 个 niu 会话的 60,299 条 tool/result（34,543 次 shell 调用，失败 1,490 次）逐条归因。

- **niu 预设补三条实测提示**（standard-win-niu 模板 + live 两处 niu 管理块）：① pattern/script 位置也会被 argv 翻译（`rg /tmp/x` → 正则错、`sed -n '/tmp/aaa/p'` 静默输出 `aa/p`），用 `rg --regexp=`、`rg -f`、`sed -f`、`awk -v`；② 内嵌代码（node -e / python -c / heredoc）里的 `/c/`、`/tmp/` 字面量不翻译、按当前盘解析成 `E:\c\...`；③ 修正 CRLF 断言——`[ "$a" = "$b" ]` 实测不会被 `\r` 咬（niu 已剥），真正静默失败的是 `grep 'x$'` / `sed 's/x$/y/'` 的 `$` 锚。
- **glob 锚定提示分发到全部 6 个预设**（原仅 niu 系有）：pattern 始终以工作区根为锚，`path` 只限扫描范围——`a/**` 从根查=假空、`**/x` 配 path=子目录仍可行；无 path 全根扫描 33 次里 29 次 30s 超时。
- **rg 遍历提示**：工作区根不是 git 仓时 `.gitignore` 被无视（实测 walk 881k 文件）；根放 `.ignore` 无 git 也生效（881k → 285k），或 `rg -g '!node_modules/**'`。
- **rg flag 形态细化**：`-e 'PAT'` 分离形态也被翻译（实测正则错），`-F'PAT'` 粘连形态报 unrecognized flag——有效规避仅 `--regexp=` 与 `-f`。
- **pwsh 版本差异指引**（standard-win / gitbash / niu 模板 + README）：插件回落链 `pwsh 7 → PATH pwsh → Windows PowerShell 5.1`，缺 pwsh 7 时 standard-win 预设会静默跑 5.1；README 给出 pwsh 7 安装/检测命令。
- 模板保证机器中立（无真实本机路径）；live 配置四份 YAML 全部 parse 验证通过。

## 0.11.3 (2026-12-06)

> 预发布 `0.11.3-rc.0` 同内容转正式（0.2.2-rc.5 农场格无头实机断言通过），此为其正式版。修复正文见下方 rc.0 节。

- 实机：引导页「终端（多 shell）」卡 `[class*="cardIcon"]` 内有真实 SVG（16px、currentColor），不再是占位空槽。

## 0.11.3-rc.0 (2026-12-06)

> 预发布：内容与后续正式版一致，先行验证侧栏引导卡面。

**修复：侧栏引导页的「终端（多 shell）」卡片没有图标。**

- 根因：宿主引导卡直接消费 better-sidebar descriptor 的 `icon` 字段，契约里缺这个字段就画占位方块（`ui-sidebar-right/src/client/tab-registry.ts` 的 `SidebarRightGuideEntry.icon`）。本插件 0.10.1 起把页签同时挂进右栏，但 descriptor 一直只写了 title/description/order/available/component。
- 修复：补 `icon: (size) => <TerminalTabIcon size={size || 16} />`。字形是内联 SVG（24 viewBox、单线、currentColor），与同屏其它卡同一视觉重量；刻意不引宿主 primitives——那三包在 0.2.3-alpha.3 转成 `<package>/client` 子路径（从包根 import 值运行期为 undefined），而本插件仍服务的 0.1.x 线上根本没有它。
- 尺寸走宿主请求：better-sidebar 的 `descriptorIcon` 会把 `props.size` 传进来，写死 16 在大卡位上会糊。
- `bottomOnly` 保持缺席（右栏 + 底部两处都要有），`single`/`available`/`order` 一律不动。
- 验证：`npm run build`（含 check-artifacts）+ `npm test` 全绿；test/client.ts 新增三条断言（icon 是函数、按请求尺寸出图、aria-hidden）。

## 0.11.0 (2026-11-29)

**沙箱/权限面修正转正（计划 dsh-bash-terminal-ts-sandbox-fix，N0→N5 五个版本节点：0.11.0-rc.1 → rc.2 → rc.3 → rc.4 → 0.11.0；应急位 rc.5 经 0.2.2-rc.5 实机矩阵验证无新缺陷，未启用、不占号）。**

### 行为变更（升级前必读）

- **受限模式下 Git Bash / MSYS2 首次使用需同意一次**：二者无法被 Windows ACL 沙箱承载，0.11.0 起不再静默放行——每会话首次命令弹一次知情同意（进程内记忆，不落盘），同意后 `enforcement` 如实报 `*-unconfined-consented`，拒绝则命令阻断并给出可操作文案（切 danger-full-access 或改用 powershell）。
- cmd/niu 归入真 confine 路径；`terminal` 工具与浏览器终端不再绕沙箱；无沙箱组合下插件仍加载并如实上报 unconfined。
- 崩溃修复：受限模式 `undefined is not iterable`（confine async）与 `JOB_OWNER_NOT_LIVE`（owner 类型）终结；后台拒绝现在追加一次性 marker+hint。
- rc.4 额外修复：cordis 未声明注入属性读取陷阱（headless 实机暴露）。

### 发布

- `latest` → 0.11.0；新增兼容 tag `dsh-0.2.2-rc.5` → 0.11.0；历史线 tag（`dsh-0.2.1-rc.5` 等）维持 0.10.0 不回改；`0.10.1-rc.2` 保持已发布状态不撤销。

## 0.11.0-rc.4 (2026-11-29)

**沙箱修正 N3：真机暴露缺陷修复（cordis 属性陷阱）+ 换装验证。**

- **真机发现的阻断缺陷**：0.11.0-rc.3 把 `sandbox`/`sandboxPolicy` 移出 `inject` 后，宿主真实 cordis ctx 对被移除的注入属性是直接 **throw**（`cannot get property "sandboxPolicy" without inject`，0.2.2-rc.5 headless 实测），导致 shell 工具整体不可用；mock ctx 无此陷阱故单测未拦到。
- 修复：confine 链只经 `ctx.get("sandbox")`/`ctx.get("sandboxPolicy")` 读取，彻底移除 `ctx.sandbox*` 属性访问（含 `??` 回退形式）；新增带陷阱 getter 的回归用例（属性一读即抛的 ctx 下 confine 仍生效）。
- desktop profile / 一次性 bashchk 档案完成钉版换装与 `_verify-installed.mjs` 自检（server 侧逐字节一致，client  bundle 仅本地 pnpm 与 CI npm 的路径注释差异）。

## 0.11.0-rc.3 (2026-11-29)

**沙箱修正 N2：文案/可选注入 + 回归测试群（计划 Phase 4-5）。**

- `inject` 去掉 `sandbox`/`sandboxPolicy` 硬依赖（task_20），改经 `ctx.get()` 读取；无沙箱组合下插件仍加载、工具可用，如实上报 `unconfined`。
- `toolDescription` 第 3 段按后端渲染真实隔离状态（task_21）：Cygwin 系写首次同意 + `*-unconfined-consented`；WSL 写 VM 自身隔离；powershell/cmd/niu 写真 confine + denial fail-closed。
- system prompt 段同步按后端分化（task_22），废弃 blanket “honors the DSH sandbox” 说法；niu 归 confine 并清除旧 “run unconfined” 表述（task_23）。
- 回归测试群（task_24-29）：confine mock 改 async；未 await 即红的 Promise 绊线；{mode}×{shell} 矩阵（含 consent 询问次数）；后台 denied 只追加一次 marker+hint；无沙箱组合省略 escalation 参数且 `escalation unavailable` 拒绝；terminal owner 为字符串；`jobs.start` 抛错后无孤儿 PTY；浏览器终端 confine 包裹/拒绝两用例。
- `npm run build`（含 check-artifacts）+ `npm test` 8 入口全绿。

## 0.11.0-rc.2 (2026-11-29)

**沙箱修正 N1：terminal / 浏览器终端补沙箱（计划 Phase 3）。**

- confine 入口抽为共享模块 `src/confine-spawn.ts`（含 `resolveCallPolicy`）：shell 工具、`terminal` 工具、浏览器终端三条路径共用同一分派，消除 F4 的旁路根因（边界被每条路径各写一遍）。
- `terminal open`：`registry.open` 前先 `await confineSpawn(...)`（spec T5）；workspace-write 下交互式 PTY 要么被包裹、要么经同意、要么拒绝，不再是越界写盘后门；Cygwin 系同样走首次同意。
- 孤儿 PTY（spec T6）：`jobs.start` 失败时先 `registry.close(session.id)` 再重抛，不再留下无人可关的会话。
- `terminal` 后台登记的 `owner` 同步改为 `exec.agent.id` 字符串（F5）。
- 浏览器终端（`webterminals`）：`UiBridgeDeps` 新增 `confine(argv, sessionId, shellId)`，`openAndReport` 在分配前调用；`mount.ts` 经 `ctx.get('agents')`/`ctx.get('sandboxPolicy')` 解析会话策略并注入同意通道；无沙箱组合如实直通。

## 0.11.0-rc.1 (2026-11-29)

**沙箱/权限面修正 N0：shell 工具主路径（计划 `.agents/plans/dsh-bash-terminal-ts-sandbox-fix/` Phase 0-2）。**

- **崩溃修复（R1）**：宿主 `sandbox.confine()` 自 0.2.x 起为 async，插件类型面停留在同步导致受限模式下 100% `undefined is not iterable`。`src/dsh-types.ts` 契约对齐（confine 返 Promise、新增 `signal` 形参、`runnerFailureRules`、`resolve.mode` 覆盖），`confineSpawn` 改 async 并 `await`。
- **统一 confine 入口（spec T2）**：danger-full-access / wsl / gitbash+msys2 / 其余走 confine 四分派；删除死分支 `payload`；`cmd`/`niu` 归入真隔离路径。
- **Git Bash / MSYS2 知情同意（R2.2）**：新增 `src/sandbox-consent.ts`，受限模式首次使用弹一次审批（进程内 `sessionId:shell:mode` 记忆，不落盘），拒绝后明确报错指向 danger-full-access / powershell；`enforcement` 如实上报 `*-unconfined-consented`。
- **owner 修复（F5）**：`jobs.start` 的 `owner` 从 Agent 对象改为 `exec.agent.id`（SessionId 字符串），终结 `JOB_OWNER_NOT_LIVE`。
- **escalation 门控（R2.3）**：`sandbox`+`sandboxPolicy` 双在才广告 `sandbox_permissions`（宿主拒空 enum，无沙箱组合整体省略）；不满足时审批路径抛 `SANDBOX_ESCALATION_UNAVAILABLE`。
- **后台拒绝可见（R2.4）**：后台 job 结算后扫 stderr，denial marker + hint 各追加一次；deny 判定改用宿主 `matchesSignature`（退出码非零 AND stderr 命中），局部 runner 故障按 `runnerFailureRules` 归类为 `SandboxUnavailableError`。
- 版本线说明：放弃 0.10.1（其 rc.2 已含 feature，且本轮含行为变更），改走 0.11.0；`latest` 保持 0.10.0 直到转正。

## 0.10.1-rc.2 (2026-11-29)

**第 6 后端：cmd.exe。**

- `cmd` 进入 `ShellId`/探测/`uiArgv`/`terminalArgv`/catalog/i18n 全链路：`cmd /C <command>`，批处理语义，环境变量 `%NAME%` 形式；仅内置命令与 PATH 可执行文件。10 语词条同步。
- 归属 `feat(shell)` 提交 `90dd126`；发布提交 `e2bd3a7`。

## 0.10.1-rc.1 (2026-11-29)

**多 shell 注册进右侧边栏。**

- 移除 `bottomOnly`：多 shell 子标签面板同时在右侧边栏注册（`d9f8ecd`），不再只挂底部 dock。
- `test` 的 `bottomOnly` 断言随之更新（`5950193`）。

## 0.10.0 (2026-11-29)

**浏览器终端：单控制器多槽位子标签。**

- 多槽位子标签栏：1 个终端控制器 → N 个槽位（`e6c397d`），底部 dock 可同时开多个 shell 终端并按 tab 切换。
- 稳定 `slotKey` 修复（`e0ccfff`，随 `f36ae60` rc.2 出）：React 重挂载不再杀掉 xterm，切 tab 不丢会话。
- 正式发布 `bec4535`。

## 0.9.8 (2026-11-29) — API 冻结

**R2 体验收尾，计划终态。**

- `groupByCwd` 的 `CD_RE` 重写：支持 PowerShell `Set-Location -Path X` / `-LiteralPath 'X'` / `-PSPath "X"` 命名参数形式，与 bash 的 `cd X` / `cd "X"` / `cd 'X'` 位置形同存；命名参数优先匹配，`test/history.ts` 开第 3 个 `groupByCwd` 例验证。归属 v0.9.6 计划 S1 项目。
- `ScreenHistoryStore.persist()` 加 coalesce：一个写正在进行时，后续 `persist()` 只排队一次重试，不会同时开 N 个临时文件 + `rename`。`test/history.ts` 开 coalesce 例 + dispose 例验证。
- `dispose()` 后 `persist()` 直接 no-op，插件卸载时异步回调不会重建已删除目录或落盘。
- **API 冻结**：本版本后 `history` 动作的 schema、`redactCommand` 正则集、`ScreenHistoryStore` LRU + 落盘行为、`groupByCwd` 启发式不再变。新能力属 v0.10.0+（headless xterm 屏镜像、session source）。剩余 7 语 README 不属本计划（spec.md 约束 6）。
- 计划 `.agents/plans/terminal-shell-shield-and-history/` 至此收收：rc.1 → rc.2 → rc.3 → rc.4 → 0.9.6 → 0.9.7-rc.1 → 0.9.7 → 0.9.8-rc.1 → **0.9.8** 十个版本号，3 个正式版，8 个 rc。

## 0.9.7 (2026-11-29)

**R2 实战补丁：redactCommand 补洞 + msys2 /etc/passwd 回退 + WSL 超时抬升。**

- `redactCommand` 新增 6 类常见凭据形态：Azure `AccountKey=...` / `--account-key xxx`、npm `_authToken`（`npm_` + 20+）、Stripe `sk_live_/sk_test_/sk_readonly_`、SendGrid `SG.xxx.yyy`、Google API `AIza...`、Discord bot 三段 `MT....`。`--password/--token/...` 拆为两条规则（= 与 空格分隔），保留用户实际写下的分隔形式。
- msys2 候选新增 `<root>\etc\passwd` 回退项：当猜测的 `<root>\home\<USERNAME>\.bash_history` 因 MSYS2 安装时自定义家目录而缺位时，解析 passwd 行拿真实 home。失败时回 `reason` 而不抛。归属 v0.9.6 计划 findings 待验证 #1 定论。
- WSL `wsl -d <distro> -e sh -c 'cat ~/.bash_history'` 超时从 2000 ms 抬到 5000 ms：冷启动的 WSL VM（尤其 Windows Server SKU）首次接受 `wsl -e sh` 可达 3-4s。归属待验证 #2 定论。
- `test/history.ts` 第 9 组断言验证六种新形态（测试字面量以拼接拆开避开 GitHub push-protection 误伤）。十六进制串仍不脱敏（git SHA 保留）。
- **本次不含**：groupByCwd 启发式微调、`persist()` 竞态收敛。属 v0.9.8。

## 0.9.6 (2026-11-29)

**R1 预设全屏蔽 + R2 终端历史回顾：本计划的完整落地。**

### R1 预设全屏蔽（rc.1）

- `standard-win` 预设模板中官方 `tool-pwsh` 行从 `disabled: !!js process.platform !== 'win32'` 改为 `disabled: true`；`tool-bash` 行保持 `disabled: true`。注释块与 persona 的 `Shell tool routing` 行同步重写。`preset.yml` description / `agent-presets/README.md` 表行与段落同步。屏蔽属 per-preset：“少一个入口”、宿主 `bash-sandbox` / `pwsh-sandbox` 与 `ctx.shell` 接缝不动。

### R2 `terminal {action:"history"}`（rc.2 → rc.4）

- **`src/history.ts`**（rc.2）：`redactCommand` 与 `stripAnsi` 为安全基元；`parsePsReadLine` / `parseBashHistory` / `historyCandidates` / `readShellHistory` / `groupByCwd` 实现 shell 历史读取；`ScreenHistoryStore` 实现已关会话的 LRU + 可选落盘。仅依赖 `node:fs/promises` / `node:child_process` / `node:path` / `node:crypto`，六条兼容线行为一致。
- **工具接线**（rc.3）：`src/terminal.ts` 新增 `action:"history"` 分支与 `source`/`pattern`/`cwd`/`limit` 四参数；`createTerminalRegistry(ctx, onRetire?)` 新第二参；既六动作行为完全不变。
- **配置闸门**（rc.3）：`historyShell:false / volatile`、`historyEntries:20`、`historyMaxBytes:65536`、`historyPath:""` 四个新 Config 字段；`apply()` 创建 store 并 `ctx.effect` 拆卸。
- **屏幕采集**（rc.3）：`webterminals/registry.ts` 开可选 `UiRegistryOptions.onRetire?(info, snapshot)`，`mount.ts` 透传。未注入时行为与旧版完全一致。
- **设置页**（rc.3）：`client.tsx` 新增两行——「命令历史回顾」开关与「历史条数」输入；`locales.ts` 4 键 × 10 语。
- **测试与文档**（rc.4）：`test/history.ts` 28 断言（脱敏 8 类 × 十行反例、五候选 shell、WSL fake-spawn、LRU 淘汰、截尾 flag、persist/load 往返、坏 JSON 容错）；`test/terminal.ts` 开一个隔离的 `toolWithHistory`，四场景验证闸门、空存储、回读命中、参数校验；`README.md` 与 `README.en.md` 新增「终端历史回顾」节。`package.json` test 链接入 `test-dist/history.js`。

### Phase 9（真机验收）与 API 冻结

- Phase 9（需 profile 装机 + 手动目测）与本仓 CI 无交集，已在 README 中列为“开 `historyShell` 后跑一次 `source:"shell"` + 一次 open→send→close→`source:"screen"`”。
- 本版本后 `history` 动作的 schema（`source`/`pattern`/`cwd`/`limit` 四字段与三值枚举）、`redactCommand` 正则集合、`ScreenHistoryStore` LRU 行为与落盘机制均冻结；后续补丁只修实际发现的小缺陷（rc 阶梯见 v0.9.7 / v0.9.8），新能力属 v0.10.0+ 独立计划。

## 0.9.6-rc.4 (2026-11-29)

**R2 Phase 7+8：`terminal.js` 四场景断言 + README 两语新增「终端历史回顾」节。**

- `test/terminal.ts` 开 `toolWithHistory` 实例，接入一个隔离的 `ScreenHistoryStore({size:5,path:"",maxBytes:512})`；四个场景：
  1. `historyShell:false` + `source:"shell"` 仍返 `kind:"history"` 不抛，携 `note` 提示被配置门控。
  2. `source:"screen"` 空存储 → `entries:[]` + `note` 含 `"no history"`，不抛。
  3. 直接向 store 写一条含 `HIST_MARKER_42` 的尾面，工具回读命中。避开真开 PTY 的 ConPTY 代理 race（文件尾部已有 `process.exit(0)` 兑同目标）。
  4. `source:"bogus"` / `limit:0` / `pattern` 超 512 字 均报错，错误文案包含字段名。
- `README.md` 新增「终端历史回顾」节 + 设计要点一条项目符号；`README.en.md` 同步。两个文件均声明两数据源语义、默认关与理由、`pattern` 字面量上限、不注入 system prompt、Phase 9 真机验收需手动开 `historyShell` 后跑一次 shell 与 screen 两面。
- **本次不含**：Phase 9 E2E 真机验收（需 profile 装机 + 手动目测），将伴随 0.9.6 正式版一同验证。

## 0.9.6-rc.3 (2026-11-29)

**R2 Phase 5+6：`terminal {action:"history"}` 接线、Config 四字段、设置页两行。**

- `src/terminal.ts`：新增 `action:"history"` 分支，`source`/`pattern`/`cwd`/`limit` 四个参数；`validateArgs` 拒绝非法 `source`、`limit` 越界、`pattern` 空或超长；`execute` 依 gate 派发；`presentCall` 卡片标题切至 "terminal history"。既六动作（open/send/read/signal/close/list）行为与返回完全不变。
- `createTerminalRegistry(ctx, onRetire?)` 新第二参：`close()` 在 terminate 之前抓取 `buffer.snapshot()`，之后 fire-and-forget 调 `onRetire({id,shell,cwd,startedAt,endedAt,exitCode,snapshot})`；抛错只吞不冒。
- `src/webterminals/registry.ts` 加可选 `UiRegistryOptions.onRetire?(info, snapshot)`：`close()` 内 snapshot 自 `managed.ring.join("")`；未注入时行为完全等价旧版（保护 `test/webterminals.ts`）。
- `src/webterminals/mount.ts` 加可选 `MountInput.onRetire`，透传给 `UiTerminalRegistry`。
- `src/webterminals/host.ts` 加 `case "history"` op，同时接收 `historyShell` (boolean) 与 `historyEntries` (number，钳到 1..100)；`case "get"` 回读两字段以让 settings 行有初值。
- `src/index.ts` 新增 4 个 Config 字段：`historyShell:false / volatile`、`historyEntries:20`、`historyMaxBytes:65536`、`historyPath:""`。`apply()` 顶层创建 `ScreenHistoryStore({size:30, path, maxBytes})` 并 `load()`；`ctx.effect` 注册 `persist()+dispose()` 拆卸。`recordRetire` 桥接 model-tool 与 browser-terminal 两条 close 路径到同一个 store。
- `terminalTool()` 新第 5 参 `TerminalToolHistoryDeps { store, readConfig, paths?, env? }`；缺省时 history 分支返回 `note: "history subsystem is not mounted on this host"` 而不抛。
- `src/client.tsx` 加两行：「命令历史回顾」开关（默认关，附"包含明文凭据"说明）与「历史条数」输入（1..100，失焦触发 write）；文案完全走 `src/locales.ts`。
- `src/locales.ts` 加 4 键 × 10 语（zh/en/ja/ko/fr/de/it/ru/es/pt）：`history.title` / `history.description` / `history.entries.title` / `history.entries.description`。
- **本次不含**：Phase 7-9（terminal.js 里对 history 的三态断言、README 两节的追加、CHANGELOG 收口）——走 rc.4/rc.5/正式。

## 0.9.6-rc.2 (2026-11-29)

**R2 history 基础：新增 `src/history.ts` 与 `ScreenHistoryStore`，包含红测。**

- 新增 `src/history.ts`，导出：`redactCommand` / `stripAnsi` / `parsePsReadLine` / `parseBashHistory` / `historyCandidates` / `readShellHistory` / `groupByCwd` / `ScreenHistoryStore`。实现仅依赖 `node:fs/promises` / `node:child_process` / `node:path` / `node:crypto`，跨六条兼容线行为一致。
- 脱敏覆盖 8 类凭据形态：`--password/--token/--api-key` CLI 参数、`*_SECRET=/API_KEY=` 环境变量、`Bearer <v>`、`ghp_/gho_/ghs_/sk-/xox[baprs]-/AKIA/glpat-` 前缀、JWT、`Authorization:` 头、`scheme://user:pass@host` URL。十六进制串不脱敏（git SHA 保留），且幂等。
- 候选历史文件：powershell 两个 PSReadLine 目录、gitbash USERPROFILE+HOME、msys2 从 `paths.msys2` 推根目录到 `home/<user>` 与 `root`；wsl 伪 URI `wsl:<distro>:~/.bash_history` 避开 UNC 需知发行版内用户名的坑；niu 无持久历史但会回 `reason` 而不抛。
- 读盘仅切尾部（`historyMaxBytes`），面对实测 13.3 MB 的 `ConsoleHost_history.txt` 不会把整文件入内存；失败一个候选不影响其他。
- `ScreenHistoryStore`：内存 LRU 上限可配，`record` 内先 `stripAnsi` 后 `redactCommand` 再截尾；`persist` 采用临时文件 + `rename` 原子替换；`load` 对坏 JSON 容错而不抛。
- 测试：新增 `test/history.ts` 7 组共 28 个断言，包括 fake-spawn 注入的 WSL 分支、LRU 淘汰、截尾标志、persist/load 往返、坏 JSON 容错、record 内脱敏验证、字面量 `pattern` 过滤、cwd 尾部斜杠归一。接入 `package.json` 的 `test` 链，排在 `terminal.js` 之前。
- **本次不含**：Phase 5 terminal 工具接线、Phase 6 Config + 设置页——拆到 rc.3 / rc.4。

## 0.9.6-rc.1 (2026-11-29)

**R1 preset shield：`standard-win` 官方 bash/pwsh 双禁——`shell` 是唯一终端入口。**

- `agent-presets/standard-win/agent.cordis.yml`：`tool-pwsh` 行从 `disabled: !!js process.platform !== 'win32'` 改为 `disabled: true`；`tool-bash` 行保持 `disabled: true`。注释块与 persona 的 `Shell tool routing` 同步重写，声明两个官方工具都是故意不挂载。
- `agent-presets/standard-win/preset.yml` 的 `description` 去掉“沙箱化 PowerShell 面保留”的暗示，新增“`shell` 是唯一终端入口”。
- `agent-presets/README.md` 模板清单表行与下方段落同步——从“pwsh 保留 + bash 禁”改为“均禁”；新增一段解释“屏蔽是 per-preset 的少一个入口而不是多一个能力”——宿主 `bash-sandbox`/`pwsh-sandbox` 执行器与 `ctx.shell` 能力接缝未动，其他插件照常可用。
- **部署面**（本机验证，不随包发布）：`$DSH_HOME/cordis.patch.yml` 的 `preset-standard-win` 块内 `tool-bash`、`tool-pwsh` 两行同样从条件表达式改为 `disabled: true`；改前已备份为 `cordis.patch.yml.bak-<timestamp>`；YAML 可解析，`- id: preset-*` 行数 9 → 9 不变。
- **本次不含**：R2 `terminal history` 新动作（Phase 3-9）——拆到 `0.9.6-rc.2`+ 逐阶验证，参见 `.agents/plans/terminal-shell-shield-and-history/tasks.md` 的版本阶梯。

## 0.9.3 (2026-11-26)

**设置卡底栏 Star 快车道：★ 直接打开仓库页（不再只静默收起），隐藏独立成 ×。**

- 新增 `src/client/star-row-copy.ts`（由 `_tools/star-row/sync.mjs` 从 kit 真源生成，禁手改）：GitHub 图标 + owner/repo 链接 ｜ 求星话术 ｜ ★ CTA ｜ × 隐藏。
- **修 S 档旧缺陷**：点 ★ 此前写成 `starDismiss()`，与「别打扰我」合流，仓库页一次都没打开过。现在 ★ 走锚点 click 打开 `REPO_URL`（不写 dismissed），× 才写 `dsh.star.<ns>.dismissed=1` 并收话术与两钮；链接段永留。
- 真源 `STAR:EXTENDED` 段单源维护，A/L 档副本由 sync 整段剥除，已发布 A/L 仓零 diff。
- 文案 10 语按 `documentElement.lang` 前缀自选；样式只走 `--dsw-alias-*` 令牌与 `currentColor`，零硬色。

## 0.9.1 (2026-11-19)

- i18n: add Portuguese (pt-BR) locale — runtime dictionary, package metadata and README/CHANGELOG mirrors.

## 0.9.0 (2026-11-16)

- **新增第六后端 `niu`（Niubash）**：[unixwin/niubash](https://github.com/unixwin/niubash)（Rust 原生 bash 5.3 语义，无 MSYS/Cygwin 模拟层，`niu.exe` ≈16MB 零 DLL）。与 `payload` 同构的一等后端：`ShellId`/`SHELLS`/`SHELL_PRIORITY`（niu 在 payload 之前，payload 仍末位兜底）、`candidateNiuPaths()`（LOCALAPPDATA\Programs\Niubash → WinGet Links → ProgramFiles → PATH）、`buildArgv` 模型侧 `niu -lc <cmd>`、`terminalArgv`/`uiArgv` 交互侧 `niu -i`（读 `~/.niubashrc`）、`shellNiu` 开关（默认 true，检测到即可用）+ `niuPath` 覆写配置、`SWITCH_FIELD`/`mount.ts`/op 路由/默认终端下拉/9 语词表（`shell.niu` 按专有名词规则不译）。官方右栏菜单候选表末位追加 `niu.exe`（文件名唯一，不抢 WSL 转发器的 `bash` 键；`winuxcmd\bin\bash.exe` 是 niu 硬链接，**绝不入表**）。
- **probe() 路径映射修正**：niu 原会落入 wsl 兜底分支读错路径槽（测试先红后修的实证）。`check-artifacts.mjs` 死键白名单与 `test/client.ts` hostShells 漂移闸同步补 niu。
- **`ShellId` 单一真源修复（0.9.0 阻断级）**：`src/dsh-types.ts` 与 `src/shell-id.ts` 曾各持一份联合类型，前者漏了 `niu`，而 `index.ts` 恰好从前者 import——`Record<ShellId, string>` 只在 `shell-id.ts` 的宽联合下检查，于是 `SHELL_DESCRIPTIONS` 缺 `niu` 键这件事**编译期不报错**，运行期把 `undefined` 拼进模型提示词（表现为「is niu; commands run there.   Each call…」双空格空洞）。修复：`dsh-types.ts` 改为 `export type { ShellId } from "./shell-id.js"`，并补 `niu` 的专属 lead 句；`test/unit.ts` 的键集断言由手写五元组改为**从运行时 `SHELLS` 派生**，同类漂移今后必然先红。
- **沙箱问题（findings F2）**：Git Bash/MSYS2 因 MSYS 运行时无法被 DSH ACL 受限令牌包裹（CreateFileMapping error 5）；niu 为原生二进制，本机 confined 对照冒烟通过（niu exit 0）。系统级结论待农场格复核后回写。
- **验证**：npm run build / npm test / npm run lint 全绿；niu 1.5.0（rubash 29bbf52481c3 / winuxcmd 1.2.1）真机冒烟 `-lc`/`-c`/`-i` PTY 三形态全过。
- **顺带修 main 的红灯**：合入 `origin/main` 后 `test/terminal.ts` 的 ANSI 剥离正则触发 `no-control-regex`（main 自 `8e2f773` 起 lint 本就失败），改为 `String.fromCharCode(27)` 拼 RegExp，语义不变。

## Unreleased (feat/niu-shell-backend)

## 0.8.3 (2026-10-24)

- **宿主枚举补 0.2.1-rc.3（17→18 档，engines/全部 peers/dsh.plugin.json/README×7 同串）**：rc.3 契约面零断裂（闸门/settings/vendor/缝/会话 V4 零 diff，仅新增三域 More 菜单行槽），本插件不在其影响面；semver 双向门控命中 rc.3、拒绝未测未来版。**另修正双清单漂移**：`dsh.plugin.json` 版本号自 0.8.2 发布时漏同步（本应随发版同号），现统一为 0.8.3。
- **预设组去官方工具干扰（同日，分发前裁定；后经用户修订）**：五份模板的宿主官方 `tool-bash` 行**无条件 `disabled: true`**（同名 `bash` 正是本组预设对冲的带内干扰源）。**修订裁定**：`standard-win` 的官方 `tool-pwsh` **恢复挂载**（`disabled: !!js process.platform !== 'win32'`）——win 默认体验就该带沙箱化 PowerShell 面，主入口仍是 `shell` 工具；bash 族四份维持双禁（那里 shell 已接 bash 后端）。persona 的 Shell tool routing 行按两套策略分别措辞（standard-win：pwsh 保留+bash 刻意不挂；bash 族：唯一入口+找不到官方工具是有意为之），模板内注释同步说明策略差异。验证：js-yaml 解析五文件断言全过——过程中踩实 js-yaml v4 两个坑：`new Schema({include:[CORE_SCHEMA实例]})` 会静默丢隐式类型解析把 `true` 解成字符串，正解是实例方法 `yaml.CORE_SCHEMA.extend({explicit:[...]})`；v3 的 `DEFAULT_SAFE_SCHEMA` 在 v4 里是 undefined。
- **载荷升格独立模块 + 校验形态根因修复**（同日）：桌面插件管理器对 profile 直接依赖的「校验」实为 package.json 的 `engines.dsh`/peers 兼容性判定（rc.2 格源码实锤），非 `dsh.plugin.json` 有无——载荷包无声明故必然红。新独立仓 `posix-runtime-payload`（工作区根）的 pack.mjs 给 0.1.2 包树补齐：与本品同串的 `engines.dsh` 17 档 + 无 entry 的 `dsh.plugin.json`（身份声明不注册任何东西）；同时修掉独立仓首版 trust 文件写成 `digests` 而闸门只读 `files` 的字段契约 bug（digest-mismatch 实踩）。格内验证：0.1.2 装 rc.2 格 → boot 零报错、`verifyPayloadRoot ok:true source:trust`、bash-terminal config 端点正常、smoke 绿。`optionalDependencies` 改钉 0.1.2（发布落库中）；桌面端旧 tgz 路径已被 0.1.2 内容原位覆盖，卡片待用户在管理器里重试/重启应用后转绿。
- **0.2.1-rc.2 农场格实证（同日补）**：host-farm 新增 0.2.1-rc.2 格（端口 3092，hosts.mjs 保留集增补，rc.1 格暂不收）。踩坑：`farm add` 后依赖行写入但 `dsh.profile.bundles` 未登记（装而不亮），手工 push 后生效；node-pty 被 IGNORED_BUILDS 拦，按 rc.1 配方落 profile `pnpm-workspace.yaml` 的 `allowBuilds` 后重装绿。实证结果：无头目录断言 5 行全对（payload engaged=true，WSL 在场仅 advisory 不否决）；真宿主菜单探针六项全对（bash-terminal.exe/git-bash.exe/msys-bash.exe 在列且 WSL bash 保留，`!!js` 单引号配方在 rc.2 同样成立）；插件 config 端点回新 schema（shells 含 payload，seam 在位）；smoke 绿。**仍未验证**：无 Git Bash 裸机上载荷顶替末位兑底的实机形态。

- **钉版 POSIX 运行时载荷（opt-in，默认关）**（新 `src/payload.ts` + `scripts/provision-payload.mjs`）：命名政策——我们自己的制品不带 bash/gitbash/msys token（裸名 `bash` 在 Windows 是 WSL 转发器的地盘，dsh-ops 又占着 `@dsh-ops/bash-*`/msys 命名系），载荷包定名 `@drscrewdriver/posix-runtime-win32-x64`，内部是原样 Git-for-Windows 运行时树。吸收 dsh-ops「只跑固定摘要的随包 MSYS」的语义——载荷的 `bin/bash.exe` + `usr/bin/msys-2.0.dll` SHA-256 必须命中内置台账或 operator 信任文件（`payload.trust.json`），否则 fail-closed 绝不裸跑、绝不静默换执行器；哈希按 (size, mtime) 缓存；store 目录 `payloads\posix-<ver>`。载荷**不随包、不下载、不取用任何第三方载荷包**：provision 脚本反解包本地 PortableGit SFX 自管上游运行时（含 `--pack` 自出包树与 `--emit-ledger` 台账片段）。优先级：**已装 WSL 发行版时载荷不启用**（WSL bash 更好用），系统 Git Bash 永远优先；载荷仅在都缺时顶替 gitbash 槽位。配置键 `enablePosixPayload` / `payloadPosixPath`（重启生效）。实测修复：wsl.exe 输出为 UTF-16LE，utf8 直解会把空发行版列表误判成有发行版（按 NUL 形状选解码器）。
- **载荷升为一等后端（同日补线）**：`payload` 成为第五个 ShellId——目录行（label "POSIX payload"、路径/徒章/可开关，`shellPayload` 默认关，opt-in 两次）、底部终端 uiArgv `-i`、模型 `shell` 工具 `bash -lc` 专属描述与 `payload-unconfined` 执法面、`terminal` 交互会话、op 路由开关写回（SWITCH_FIELD→shellPayload）、默认终端下拉、9 语词表（`shell.payload` 按专有名词规则不译；新状态 `dock.state.wsl-preferred`）。**不再偷偷顶替 gitbash 槽位**：`resolveAllPaths` 里 payload 只填自己的槽，「Git Bash」行永远只报机器真有的 shell；WSL 发行版否决时目录行显示「已检测到 WSL 发行版（优先用 WSL bash）」而非「未探测到」。农场格无头目录断言 5 行全对 + 冒烟绿；`@drscrewdriver/posix-runtime-win32-x64@0.1.0` 已落库。**官方右栏菜单接线**：新增第三候选 `bash-terminal.exe`（`!!js` 从 LOCALAPPDATA 拼路径指向稳定 junction；名字不含裸 `bash`，不抢 WSL 转发器的 `bash` 键），硬链接+junction 由 provision/link-shells 在摘要校验通过后自动建在用户目录（无需提权）；真宿主 0.2.1-rc.1 探针实测菜单六项全对（bash-terminal.exe 在列且 WSL bash 保留）。同日修正：底部选择器弹层看不到载荷行——因 WSL 硬否决把行打成 unavailable；既然载荷已是一等后端且官方菜单 WSL/载荷并列，把「WSL 更好用」降为建议日志不屏蔽行（硬门只剩摘要闸），格内断言 payload 行 available=true/activated=true 后进弹层。踩坑：`!!js` 标量用 YAML 双引号会让 `\\` 经 YAML+JS 两层剥斜把路径跘坏，必须 YAML 单引号包 JS 双引号串（`_probe_host_shells.mjs` 实测回验）。
- **旧名处置**：首发曾用 `@drscrewdriver/bash-payload-win32-x64@0.1.0`（已落库），改名后已 `npm deprecate` 指向新名；因 token 安全策略（403）无法 CLI 整包 unpublish，需在 npm 网页端手动下架。
- **预设分发面用法与配套推荐**（同日）：`install-presets.mjs --help` 扩成完整走查（五模板语义对照表、占位符整行删除语义、装机面/源码仓两种调用路径、安装后三层对齐步骤含 payload 双层 opt-in、备份安全语义）；安装完成提示按选择模板条件化（选中 payload 模板加两步开关提醒；未传 --set 加中立安装提醒）。`agent-presets/README.md` 中英双语同步：新增「配套推荐 dsh-preset-doctor」节（跨版本失效自动修/行级开关/代际显示，一句话分工：本包把终端语义写进预设，预设医生让预设在各代宿主下持续可挂载可治理）。实测 help/收尾输出正确，脚本 lint 干净。
- **bash 族预设错误处理加固**（同日）：分层定为 1 pwsh + 4 bash 族——`standard-win`（pwsh）保持六条陷阱清单，gitbash/msys2/wsl2/payload 四份各补专属错误段：共同「Bash failure discipline」（末位退出码才是判决/`&&` 链失败即停/`2>&1` 合流/引号展开/空结果≠不存在）；MSYS 系三份加「路径静默改写 + MSYS_NO_PATHCONV + CRLF/GBK 坑」；msys2 另加双运行时（/usr/bin 是 msys Build 不产原生 exe，需 /mingw64）；wsl2 换成真 Linux 而（无 MSYS 层、大小写敏感 vs /mnt/c、0777 权限、wslpath、python3-only）；payload 版另锚「缺工具是载荷树缺口，勿现场装系统版补会话」。js-yaml 容 `!!js` 架构解析五文件全过，persona 无 CR 残留。
- **终端语义预设模板包 `agent-presets/`**（对标型对冲，新 5 模板 + `install-presets.mjs`）：把「默认终端 + 命令语法 + Terminal authority 锚」显式声明在 Agent Preset 层，对冲「安装即改写默认终端语义」类插件；模板去机器化（`%%pythonPath%%` / `%%winPythonWslPath%%` 占位，未填整行删除），同名旧预设**先备份到 `.agent-presets` 挂载根之外**再覆盖；新增 `standard-win-payload` 变体与载荷能力衔接。随包分发（files 加 `agent-presets`），`npm run presets:install`。
- **验证**：全套七件测试绿（unit 新增载荷判定表 14 断言：未知摘要/漂移/部分信任/WSL 优先/store 发现/槽位末位兜底）；新文件 eslint 干净；`index.ts` 仅剩 5 个存量 `no-explicit-any`/useless-assign 告警均在未改动的 compat 桥行内（diff hunk 可证）。**未验证面**：农场格实机装载与真 PortableGit SFX 反解包（需一台无 Git Bash 的 Windows 格）；发版前需补双 profile 装机冒烟。

## 0.8.2 (2026-10-18)

- hosts: 追加 0.2.1-rc.2 声明面枚举（宿主 peer 逐包 npm 实测 rc.2 在版；不触 ctx.web provider 与 model.label 槽，代码零改动，纯元数据发版；农场 rc.2 格挂账待命）

## 0.8.0 (2026-10-13)

- **浏览器内嵌多 shell 终端**（新能力，`src/webterminals/*`）：底部工作台新增「终端（多 shell）」tab，真 PTY 走 `node-pty` + WS，四种 shell（PowerShell / Git Bash / MSYS2 / WSL bash）可并存。xterm **打进 bundle**而非外部 `require` —— 宿主 client 模块表里没有 `@xterm/xterm`，外部引用会直接 `missed the module table`；`scripts/check-artifacts.mjs` 拿 xterm 自己的 DOM 标记作证人断言已内联，并卡住 bundle 体积上限防第二个重型依赖偷进。
- **两级开关与回落链**：总开关 `bottomTerminal` 之下每个 shell 各有激活开关（`shellPowerShell` / `shellGitBash` / `shellMsys2` / `shellWsl`），未激活的 shell 按名拒绝并回 `shellNotActivated`；全关时不堵死，回落到兜底 shell 并上报 `fellBack` / `floor`。开关写入进程内即时生效（无热重载的宿主线走进程内 overrides 图）。
- **设置面两个落点 + 三代宿主自适应**（`src/settings-surface.ts`）：同时挂 `plugins.bundle.config`（0.1.7+/0.2.0）与 `settings.plugin.item`（0.1.2–0.1.6），并向家族节 `dsh-family` 贡献子席位；家族节不存在时自注册一个顶级节（**自己的 id**，不遮蔽 `dsh-family`）。能力面靠 **settings 服务实例的方法形状**分类，不靠 `import` 宿主包（宿主包在 app 树里，插件目录解析不到）也不靠版本号猜。齿轮浮窗退化为设置入口：仅在无设置页的 0.1.0/0.1.1 线上渲染。
- **不再抢注 `webTerminals`**：上一版在 client 里 provide 该服务，与宿主 `dsh-api-terminal-controller` 同名相撞，cordis 拒载第二次 provide → 整页 `Failed to load plugins`。现在只有一个 provide 点，且先活读服务是否空闲；`shimOfficialTerminal` 默认 **off**（opt-in）。同时删掉 `ctx.betterSidebar` 属性读——client ctx 是 Proxy，未声明就读直接抛错。
- **官方右栏终端的 shell 菜单（覆写宿主行）**：`cordis.patch.yml` 新增对 `terminal-controller` 行的覆盖，在原生候选前追加 `msys-bash.exe` / `git-bash.exe` 两个**自带文件名**的硬链接候选。宿主 `discoverShells` 按可执行文件名去重且保留最早一条，Git Bash 与 MSYS2 都叫 `bash.exe`，不改名就永远只能出一个。**原生六个候选一个不动**：把 `Git\bin\bash.exe` 排在裸名 `bash` 之前会静默删掉 WSL（实发过，已回退并写进门禁）。被覆写的行没有默认值可退，11 个限额必须全量重述。
- **shell 下拉改为自绘**：原生 `<select>` 的选项弹层由操作系统绘制、不吃页面配色，暗色主题下是白底白字。新增 `ShellPicker`，浮层用宿主 `--dsw-alias-bg-overlay`（亮/暗各自定义），随主题免费切换。门禁反向：三处源文件不得再出现 `<select>` / `<option>`。
- **别名工具与文档**：`scripts/link-shells.mjs`（幂等建硬链接，权限不够时打印确切命令）、`npm run link:shells`、`install.ps1` 末尾的可选提示、README 中/英「shell 别名」章节（含手工 `mklink` 命令、一步提权写法、可粘贴给全权限 agent 的提示词、以及 MSYS2 需要的 `~/.bashrc` PATH 守卫）。门禁加文档漂移断言：补丁里每个绝对路径候选必须同时出现在 README 和建链脚本里。
- **本地化**：运行时词表 `src/locales.ts` 九语（zh 键集为真理源，其余八语 `Record<keyof typeof zh, string>` 编译期对齐）+ 元数据 `locale/<lang>.json` 九份（`en.json` 为宿主扫描必需锚）；`check-artifacts.mjs` 扫死文案（key 定义无人引用 = 漏渲染）并改为**遍历 browser 目录**而非硬编码文件清单。
- **验证**：七套离线测试全绿（unit / apply / client / terminal / shells / webterminals / browser）+ 四层产物闸（typecheck→test→build→dist 冒烟）+ 真宿主实证：0.2.0-rc.2 沙箱格上自有通道 24 项全 PASS、官方 shell 列表探针确认 WSL 保留且两个别名已入列、`git-bash.exe -i` 与原件逐字段一致（`MSYSTEM=MINGW64`、POSIX 根 `C:\Program Files\Git\`）、浏览器实测暗色弹层配色 = 令牌解析值且全页 `select` 数为 0。**未验证面**：0.1.0/0.1.1/0.1.2/0.1.5/0.1.6/0.1.7 六线的设置面四臂本轮只走离线测试，故 dist-tag 只移 `dsh-0.2.0` 与 `compat`，`latest` 仍留 `0.7.2-compat.2`。

## 0.7.1 (2026-10-01)

- **`node-pty` 钉版对齐宿主**：`^1.1.0` → `1.2.0-beta.15`（精确钉）。DSH 宿主 `@deepseek-ai/dsh-subprocess-local` 的 0.1.7 与 0.2.0 两线均钉此版；1.1.0 稳定线无预编译产物、安装必跑 node-gyp 本地编译，beta 线 tarball 自带全平台预编译产物（win32 的 `conpty.node` / `conpty.dll` / `OpenConsole.exe` 均随包分发），安装脚本被拦截时运行时加载器兜底查 `prebuilds/<platform>-<arch>/`，不编译也能加载。
- **win32 直连路径适配 beta 线的异步 pid**：1.2.0-beta 的 ConPTY dll 路径要等 agent 连上数据管道才赋 `innerPid`，spawn 返回时 `pid` 读作 0；`spawnPtyHandle` 新增 `waitForPid`（25ms 轮询 / 5s 超时，超时杀会话并报错），open 返回值、会话列表与终止路径拿到的都是真实 pid。1.1.x（0.1.7 线）pid 同步可得，此等待零开销直通。
- **README（中英）新增 pnpm 放行说明**：pnpm 10+ 按「依赖是否声明 lifecycle 脚本」拦截（与脚本实际行为无关），`pnpm add` 末尾报 `ERR_PNPM_IGNORED_BUILDS`（软提示，安装本身不失败）；消除提示用 `pnpm approve-builds` 勾选 node-pty，或在 profile 的 `package.json` / workspace 配置声明 `onlyBuiltDependencies` / `allowBuilds`。自有 dsh 插件中仅本插件带原生依赖。
- **验证**：`npm install` / `build` / `test` 全绿（unit / apply / client / terminal 4 段），`npm ls` 无 peer 冲突。

## 0.7.0 (2026-09-29)

- **DSH 0.2.0 兼容线**（分支 `compat/0.2.0`，npm dist-tag `dsh-0.2.0`）：11 项 `@deepseek-ai/dsh-*` peer 范围整体换代为 `>=0.2.0-rc.1 <0.2.1-0`（0.1.7 线冻结在 `compat/0.1.7` 续服旧宿主，不受影响）。0.2.0-rc.1 对插件 API 完全兼容 0.1.7，本线为零代码改动、纯元数据适配。
- **devDependencies 同步换代**：15 个精确钉死 `0.1.7-rc.2` 的 `dsh-*` 包（11 个与 peer 同名 + scope / subprocess / sandbox-policy / http-proxy）→ `0.2.0-rc.1`，保证干净 checkout 的 build/test 对 0.2.0 宿主验证不失真。
- **lockfile 入库**：本分支删除 `.gitignore` 中的 `package-lock.json` 忽略行，依赖树刷新后的 lockfile 随分支提交（0.1.7 线维持忽略现状）。
- **发布元数据**：版本 0.6.4 → 0.7.0；`publishConfig.tag` `dsh-0.1.7` → `dsh-0.2.0`；`dsh.plugin.json` 的 `version` 与 `engines.dsh` 同步换代。
- **README 兼容矩阵重排**（中英双语）：补 0.1.7 与 0.2.0 行、修正「不同包名」过时叙述（各线现共用包名 `dsh-bash-terminal-ts`，以 dist-tag 区分）、安装节兼容口径更新为 0.1.7-rc.1 / 0.2.0-rc.1 双线。
- **验证**：`npm install` / `build` / `test` 全绿（unit / apply / client / terminal 4 段），`npm ls` 无 peer 冲突。

## 0.6.4 (2026-09-26)

- **修复加载失败的根因（包名分叉遗留）**：包已更名为 `dsh-bash-terminal-ts`，但 `cordis.patch.yml` 的 bundle entry `name` 仍写着分叉前的 `dsh-bash-terminal`。0.1.7 加载器按 name 解析模块必然失败（`failed to import loader entry (dsh-bash-terminal)`），连 fiber 都建不出来，热挂载与重启均无法恢复。现在 entry `name` 与包名一致，DSH 0.1.7 下正常激活。
- **项目名称完全分叉**：`dsh.plugin.json` 的 `id` / `name`、client 注册 id、`install.ps1`（junction 路径、bundle 名、提示文案）、README / CONTRIBUTING / 兼容性文档中的项目路径与描述全部改为 `dsh-bash-terminal-ts`；仅保留 `MAXeaglet/dsh-bash-terminal`（上游仓库引用）与工具 entry id `tool-bash-terminal` 不变。`install.ps1` 的 uninstall 清理正则改为 `dsh-bash-terminal(-ts)?`，旧格式遗留块仍可清理。
- **客户端健壮性**：设置面在宿主未提供本插件 `configForms` 条目时显示「不可用」提示行（并给出排查方向），不再静默空白。

## 0.3.18 (未发布)

- **DSH 0.1.5 兼容线同步**（本线维护 `ts/0.1.5`）：把 0.1.2 线在分叉后的独立改动逐条核验后落到本线。
- **标准清单补齐**：新增 `dsh.plugin.json`（`id` / `components` / `engines`）与 `screenshots.json`，两者一并加入 `files` 白名单。
- **`engines` 收口**：`node` 由 `>=20` 升到 `>=22`，并新增 `engines.dsh` = `>=0.1.5-alpha.1 <0.2.0-0`（此前只有本线无该声明）。
- **包身份归属修正**：`author` / `repository` / `bugs` / `homepage` 由上游 fork（MAXeaglet/dsh-bash-terminal）改为本仓库（drscrewdriver/dsh-bash-terminal-ts）。
- **干净 checkout 可 typecheck**：`devDependencies` 补全 DSH peer 包（精确钉 `0.1.5-rc.2`）。修复前 `tsc` 报 `TS7006`（`src/client.tsx` 的 `revision` / `writable` 隐式 any）——因为 peer 只在 `peerDependencies` 声明且为 optional，`npm install` 什么都不装。因 `dsh-shell@0.1.5-rc.1` 仍声明 `0.1.2-rc.1` 的 peer，装树需 `--legacy-peer-deps`。
- **`react-dom` 补为 devDependency**：此前 `react` 从本仓库解析、`react-dom/server` 回退到 DSH 安装树里的嵌套副本，`renderToString` 拿到两个不同的 React 实例，客户端测试报 “Objects are not valid as a React child”。补齐后 `react` 与 `react-dom` 同为 18.3.1，测试通过。
- **明确不改名**：本线保持包名 `dsh-bash-terminal-ts`（不跟随 0.1.2 线的 `dsh-bash-terminal-ts`），使两条线可并存安装、不在同一个包身份上冲突。
- **核验（本机实测）**：`npm run build` exit 0；`test-dist/{unit,apply,client}.js` 各自 exit 0；`test-dist/terminal.js` 单独运行 exit 0（3/3 通过）。其中 `unit` 的 MSYS2 冒烟**真实执行**并输出 `MSYSTEM=MINGW64`、`/mingw64/bin/gcc`、`/usr/bin/bash`，即本线赖以存在的 MSYS2 环境语义得到端到端确认。
- **已知环境性失败（非本线引入）**：链式 `npm test` 的第 4 段（`terminal.js`）在非交互控制台（无 Console 可 Attach）下报 `AttachConsole failed`；在未改动的基线上同样复现。

## 0.3.17 (2026-09-13)

- **MSYS2 成为第 4 个终端后端**（`SHELLS` 顺序 powershell / gitbash / msys2 / wsl）。`Config` 新增 `msys2Path`，经 `resolveAllPaths` 接线；`SHELL_DESCRIPTIONS.msys2` 与 `toolDescription` 同步补上后端说明。
- **MSYS2 设置项补齐（客户端）**: Web UI「默认终端」行此前只有 powershell / gitbash / wsl —— 后端有 MSYS2 而前端选不了。`src/client.tsx` 补上 `msys2` 选项与 `shell.msys2` 双语文案（MSYS2 为专有名词，中英文一致）。
- **MSYS2 管道 stdio 修复**: `C:\msys64\msys2.exe` 是分配控制台的 Cygwin 启动器，在管道 stdio 下以 exit 0 返回零字节（stdout/stderr 均为 0 字节，实测 MSYS2 bash 5.3.15），任何 MSYS2 命令都会静默无输出。候选顺序改为优先 `C:\msys64\usr\bin\bash.exe` → `bin\bash.exe` → PATH 中的 mingw64/msys64 条目，`msys2.exe` 降级为候选列表末尾的兜底项。
- **MSYS2 登录 shell**: `buildArgv` 用 `-lc` 而非 `-c`；只有登录 shell 会 source `/etc/profile`，把 `/usr/bin` 与 `/mingw64/bin` 加进 PATH（裸 `-c` 下 `bash` 会解析到 `C:\Windows\System32\bash.exe`，`gcc`/`make` 全部 command not found）。
- **MSYS2 环境**: `buildEnv` 注入 `MSYSTEM=MINGW64`（用户显式传入的值优先），让 `/mingw64/bin` 的 gcc、make 进入 PATH；`terminal` 工具的交互式会话 env 与之一致。
- **MSYS2 沙箱**: 与 Git Bash 同理不包装（Windows ACL 受限令牌 runner 与 Cygwin/MSYS2 不兼容），结果报告 `enforcement: msys2-unconfined`。
- **交互式终端 env 走 `buildEnv`**: `src/terminal.ts` 原先自己拼一份 env，绕过了 `buildEnv` 里的 MSYSTEM 注入 —— 结果 `shell` 工具正常、msys2 **交互式终端**却拿不到 `/mingw64/bin`（`/etc/profile` 按默认 MSYS 环境配置 PATH）。现改为 `buildEnv(shell, ctx.shellEnv.collect(exec), process.env.WSLENV)`：既拿到 MSYSTEM 注入，也不再重复维护 WSLENV 逻辑。第三个参数必须显式传：`spawnTerminal` 用 `childEnv(spec.env)` 整体替换子进程环境，环境里的 WSLENV 否则不可见。
- **WSL `WSLENV` 改为叠加而非重建**: WSLENV 是 WSL 的跨界白名单，旧代码只用 `dshEnv` 重建它，会丢掉环境里已有的条目（本机 `WSLENV=WT_SESSION:WT_PROFILE_ID:`，Windows Terminal 导出），这些变量将不再进入 WSL。现改为在继承值上叠加：按 `:` 切分后过滤空项（继承值以 `:` 结尾，字符串拼接会产出空条目）、排除 `WSLENV` 键自身（它也是 `dshEnv` 的键，追加会得到 `...:WSLENV`）；调用方显式提供的 WSLENV 优先于继承值。
- **交互式终端**: `terminalArgv("msys2")` 用 `-l`。不能沿用 `-lc`：该 argv 不带命令（PTY 本身即会话），`bash -lc` 无操作数会立即以 `-c: option requires an argument`（exit 2）退出。
- **客户端 bundle 可复现**: `scripts/build-client.mjs` 原先让 esbuild 从 `src/client.tsx` 向上搜索 tsconfig，仓库内构建会命中根 `tsconfig.json` 并多输出一行 `"use strict";`，而仓库外 worktree 构建不会 —— 同一份源码产出两个不同的提交产物。现显式固定 `tsconfigRaw: { compilerOptions: { target: "ES2022", useDefineForClassFields: true } }`（即根 tsconfig 实际生效的值），唯一可观察差异是那行 `"use strict";` 消失。
- **回归防护**: `test/unit.ts` 断言 msys2 的 `-lc` argv、`MSYSTEM` 注入与用户值优先、`bash.exe` 必须排在 `msys2.exe` 之前、`WSLENV` 叠加语义（继承条目保留 / 无空条目 / 不追加 `WSLENV` 自身 / 显式值优先），并加了一条真实 spawn 冒烟断言（stdout 非空且含 `/mingw64/bin/gcc`；0 字节即失败）；`test/apply.ts` 断言 msys2 的 argv/env、`msys2-unconfined` 与 WSLENV 结构；`test/terminal.ts` 断言交互式 argv、PTY env 走 `buildEnv` 的接线，并跑一条**真实 node-pty 的 msys2 会话**（断言 `MSYSTEM=MINGW64`、`/mingw64/bin/gcc`、`BASH=/usr/bin/bash`）；`test/client.ts` 新增漂移守卫——按宿主 `SHELLS` 逐项断言客户端 bundle 的列表与渲染出的菜单项一致（含顺序）且中英文字典都有 `shell.<id>`。上述每条守卫都做过反向对照（改坏构建产物 → 断言失败 → 还原后通过）。

## 0.3.16 (2026-09-12)

- **全量 TypeScript 重写**. 服务端 `lib/index.js` / `lib/terminal.js` → `src/index.ts` / `src/terminal.ts`；客户端 `src/client.jsx` → `src/client.tsx`；测试 `test/*.mjs` → `test/*.ts`（编译到 `test-dist/` 运行）。`tsc --strict` + `noUncheckedIndexedAccess` 全绿。
- 插件自身对 DSH 接缝的契约收敛为手写结构类型（`src/dsh-types.ts`）；peer 包的值导入统一经 `src/dsh.ts` 桥接窄化，peer 版本漂移不再渗入重写代码。
- 构建链：`npm run build` = `tsc`（服务端 → `lib/`）+ `tsc -p tsconfig.client.json`（client 类型检查）+ esbuild（`src/client.tsx` → `lib/client.js` + `dist/client.js`）+ `tsc -p tsconfig.test.json`。`lib/`、`dist/` 产物继续随仓库提交，DSH 按 `lib/index.js` 加载的路径不变。
- 导出面逐字保持（`name` / `inject` / `Config` / `apply` / `SHELLS` / `DEFAULT_SHELL` / `SETTINGS_NAMESPACE` / `internals`），运行时行为与 0.3.15 一致；仅去掉了 terminal.js 末尾一个不可达的 `pathResolve` 死函数与未使用的 `MAX_TIMER_DELAY_MS` 导入。

## 0.3.15 (2026-09-11)

- **适配 DSH 0.1.5-rc.1**. 客户端模块表（`PLATFORM_MODULES`）把 `@deepseek-ai/dsh-client-runtime` 改名为 `@deepseek-ai/dsh-client-store`，并且只按**精确裸名**命中（没有 `/client` 子路径，也没有包工厂兜底）。客户端 bundle 原先 `require("@deepseek-ai/dsh-client-runtime/client")`，在 0.1.5 下必然 miss → Web GUI 启动报 `Failed to load plugins / require(...) missed the module table`。现改为 `@deepseek-ai/dsh-client-store`，bundle 的 4 个 require（`react`、`react/jsx-runtime`、`dsh-client-store`、`dsh-client-ui-primitives`）全部落在平台种子表内，不需要 `dsh.client.external`。
- `dsh.client.inject` 更新为 0.1.5 真实存在的客户端包名（`dsh-client-locale`、`dsh-client-ui-settings`、`dsh-api-remotes`）。
- 服务端 settings 接缝不再导出 `settingsNamespace()`（0.1.5 起 `register(ns: string, schema, { base })` 直接收命名空间字符串）；已同步去掉该包装，代码对 0.1.0/0.1.5 两代 API 都成立。
- `peerDependencies` 对齐 `^0.1.5-rc.1`（新增实际依赖的 `dsh-sandbox`，`cordis` 提到 `^4.0.2`）；client 测试新增回归断言：bundle 不得再出现 `dsh-client-runtime`。
- `install.ps1` 的 settings 白名单 patch 加了存在性探测：0.1.5 已无硬编码白名单，脚本不再为了无匹配的替换去重写宿主文件（那只会给它加个 BOM）。
- Git Bash 不再经 `ctx.sandbox.confine` 包装：DSH 的 Windows ACL 受限令牌 runner 与 Cygwin/MSYS2 不兼容（bash 启动时 `CreateFileMapping` Win32 error 5 直接终止），现在 Git Bash 在受限模式下也按不包装运行，结果报告 `enforcement: gitbash-unconfined`。修复 #6。

## 0.3.14 (2026-08-14)

- Settings row now mirrors the shipped EnterBehaviorRow exactly: row layout (title + tertiary description left, capsule selector right), 36px capsule trigger (`--dsw-alias-bg-module-platform`, 18px radius, hover state) with a chevron, `align="end"` portal Menu. CSS injected the same way as first-party rows.
- Removed the "(由你决定，AI 无法更改)" description phrase.

## 0.3.13 (2026-08-14)

- Settings row follows the shipped General-section row grammar (column stack, 1px bottom hairline via `--dsw-alias-border-l2`, 16px vertical padding, 14px/400 title) — matches the Appearance row's layout.

## 0.3.12 (2026-08-14)

- **User-facing native UI**: the Settings -> General "Default terminal" row now renders with DSH-native primitives (`Menu` + `Button` + `IconCodeOutline16`) instead of a plain HTML `<select>` — it looks and behaves exactly like a first-party setting. Client test renders the row through real React (renderToString) with mocked primitives.

## 0.3.11 (2026-08-14)

- `terminal` tool: WSL interactive on the default distro now uses `wsl -- bash -i` (plain `-e` fails under ConPTY with WSL service RPC 0x8007072c); explicit `-d <distro>` keeps `-e`. Verified: pwd -> /mnt/d/WorkSpace.
- CI fixes: wsl argv assertion uses SystemRoot (case-insensitive); client/terminal tests resolve react + node-pty cross-environment (CI installs them no-save); wsl interactive test tolerates environments without a distro.

## 0.3.10 (2026-08-14)

- install.ps1 migrates the profile to the official bundle install (adds `dsh-bash-terminal-ts` to `dsh.profile.bundles` and removes the legacy manual insert), writing package.json without a UTF-8 BOM (PS 5.1 `Set-Content` BOM broke DSH's JSON.parse). Current web profile verified: bundle provides the `tool-bash-terminal` entry via `--dump-config`.

## 0.3.9 (2026-08-14)

- **Official bundle manifest**: the package now declares `dsh.bundle.patch` (ships its own `cordis.patch.yml`); a profile listing `dsh-bash-terminal-ts` in `dsh.profile.bundles` auto-applies the mount — verified via a temp profile + `--dump-config` (entry appears without any manual profile patch).

## 0.3.8 (2026-08-14)

- Test coverage: `shell` background execution registers a job with working `cancel` / `done` / `readOutput` hooks (13 apply/execute cases total).

## 0.3.7 (2026-08-14)

- `terminal` tool: reads now wait for output to settle (quiet for 300ms, cap 5s) instead of a fixed delay, so `send` returns the COMPLETE reply (verified: full multi-line output, e.g. `seq 1 8`).

## 0.3.6 (2026-08-14)

- Test coverage: `terminal` open-with-initial-command (immediate execution in a fresh shell) and the job hooks shape (cancel / done / readOutput) verified against a real node-pty session.

## 0.3.5 (2026-08-14)

- `terminal` tool: buffer overflow is reported (`truncated` flag + "[terminal buffer overflowed; oldest output dropped]" notice) so a busy session never silently loses history.

## 0.3.4 (2026-08-14)

- `terminal` tool: WSL sessions now carry DSH_* environment variables via WSLENV, matching the `shell` tool.

## 0.3.3 (2026-08-14)

- `terminal` tool: new `list` action enumerates live sessions (sessionId / shell / pid) for multi-session management.

## 0.3.2 (2026-08-14)

- Session cap: at most 8 concurrent terminal sessions (fail-fast beyond).
- Multi-backend interactive verification: Git Bash (full), PowerShell 5.1 and wsl.exe documented ConPTY limits (0x8009001d / 0x8007072c; pwsh 7 and one-shot -lc work).
- README (zh/en): interactive-terminal known limits.

## 0.3.1 (2026-08-14)

- Terminal sessions register with the generic jobs registry (jobId on open; `job_kill` / `job_output` work on them).
- Idle timeout: sessions auto-close after 10 minutes without send/read/signal (configurable via `idleMs` on open) so abandoned PTYs never leak process trees.

## 0.3.0 (2026-08-14)

- **Interactive terminal tool (`terminal`)**: persistent PTY sessions over the official `ctx.subprocess.spawnTerminal` seam (node-pty). Actions: `open` / `send` / `read` / `signal` (Ctrl+C etc.) / `close`. Shell state (cwd, variables, aliases) persists across calls; the backend follows the user's default terminal setting. Verified with a real node-pty interactive Git Bash session (cd + pwd + echo + SIGINT + close).

## 0.2.3 (2026-08-14)

- Fail-closed test coverage (unavailable sandbox backend rejects the call).
- README sandbox documentation.
- GitHub Actions CI (unit / apply / client suites on windows-latest).

## 0.2.2 (2026-08-14)

- **Official denial rendering**: a confined call whose stderr matches the runner's denial signatures reports `sandbox.denied: true` and the model-facing output carries the exact official markers — `[sandbox: file access denied under <mode> mode]` plus the same-turn escalation hint.

## 0.2.1 (2026-08-14)

- **Official sandbox-escalation surface**: the `shell` tool now advertises `sandbox_permissions` / `justification` (the exact tool-bash / tool-pwsh contract): a denied call can be retried once with the narrowest wider mode, routed through `ctx.approval` (`approveEscalation`), with strict-widening validation.

## 0.2.0 (2026-08-14)

- **Sandbox integration (official seam)**: the `shell` tool resolves the DSH sandbox policy per call (`ctx.sandboxPolicy`) and confines PowerShell / Git Bash argv through `ctx.sandbox` — the same fail-closed `SandboxUnavailableError` semantics as the shipped executors. WSL runs unconfined (its Linux-VM isolation IS the sandbox). Sandbox facts (`sandbox.mode` / `sandbox.enforcement`) ride on foreground results.
- **Model preference**: the plugin's system-prompt section instructs agents to prefer the `shell` tool over `pwsh` for terminal commands; the tool description leads with the user-chosen default terminal.

## 0.1.0 (2026-08-14)

Initial release.

- `shell` tool: run commands through PowerShell / Git Bash / WSL on Windows.
- Default terminal is chosen by the user in the Web UI settings (Settings -> General -> Default terminal); the model cannot override it.
- Background execution via the generic jobs registry (`run_in_background` / `job_output` / `job_kill`).
- Client plugin registers the settings row; host plugin reads the user setting on every call.
- install.ps1: junction install, cordis.patch.yml mount, and automatic patch of the dsh-host-apiproxy settings allowlist (DSH limitation; see README).
