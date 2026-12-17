# baas-tauri Agent 开发约定

## 默认在用户自己的 fork 开发

- 日常开发与推送均在用户自己的 fork 中进行。当前工作区的 `origin` 为 `pur1fying/baas-tauri`，`upstream` 为 `Kiramei/baas-tauri`；在其他工作区执行任务时，须通过 `git remote -v` 核实实际归属，不可仅凭远端名称推断。
- 开始任务前检查 `git status`、`git branch -vv` 和相关分支配置，保留已有提交与未提交修改。默认延续任务在 fork 中的开发分支；新任务从 fork 已确认的开发基线创建功能分支，**不得默认从 `upstream/dev` 起步，也不得把 fork 的开发历史重置到上游 `dev`**。
- 开发起点、跟踪分支、推送目标和 PR base 是四个独立选择。上游 `dev` 可作为按需同步来源及向上游贡献时的 PR base，但不因此成为日常开发基线或功能分支的跟踪目标。

## 项目统一口径与后端服务规范

- **统一称呼口径**（沟通改动前先明确目标归属）：
  - **BAAS Python 后端**：`../blue_archive_auto_script`（Python 自动化核心 + 无头 `service/` 四通道服务 + 本地轴库管理）。
  - **cpp自动战斗**：`../BAAS_Cpp`（自动战斗 C++ 后端：轴解析/校验、WASM/`--mcp` 与单一 `BAAS_APP` 执行器，不再构建 `BAAS_ocr_server`）。
  - **BAAS Raid**：本仓 `pur1fy_dev` 开发线的自动战斗前端工作区（`WorkspaceSwitcher` + `src/features/auto-fight/`，涵盖轴浏览、运行、修改与未来轴分发仓库界面）。
  - **GO BAAS**：`../GO_BAAS`（轴分发服务端，负责账号、发布/版本、轴市场 API，后续通过 CGO 静态链接 C++ 校验核心实现零 IPC 单二进制）。
  - **tauri 更新器（BAAS 安装器）**：本仓 `crates/baas-updater/`、`baasx/` 及安装更新流程，负责 Python 后端与 `cpp自动战斗`（独立装入 `environment/baas_cpp`）的安装与更新；历史 `BAAS_ocr_server` 保留在 `core/ocr/baas_ocr_client/bin` 不动，两者彻底解耦。
- **后端服务与权威参考文档（必读）**：新增或修改前后端通信、认证、传输适配、原生命令或自动战斗接口前，**必须先阅读本仓 `docs/content/docs/zh/reference/`**（英文镜像在 `en/reference/`，在线 `https://baas.wiki/docs/zh/reference/`）：
  - `backend-service.mdx`（**必读**：控制认证、业务通道恢复、`Provider`/`Sync`/`Trigger`/`Remote` 四通道、本机 Pipe/SHM 与 HTTP 边界）
  - `backend-development.mdx` / `cli-service.mdx`（Python 后端结构与服务启动）
  - `client-architecture.mdx` / `client-api.mdx`（客户端传输选择、恢复机制与原生宿主 API）
  - `auto-fight-dev.mdx` / `cpp-architecture.mdx` / `updater-internals.mdx`
- **四通道通信硬红线**：除 `backend-service.mdx` 规定的辅助接口（`/health`、`/auth/*`、本机诊断）外，前端业务调用（包括 `BAAS Raid` 本地轴库增删改查、任务触发与事件订阅）必须走统一业务通道（经 `WebsocketStore.trigger` / `provider` / `sync` / `remote` 复用 WS 加密流、本机 Pipe 与共享内存），**不得另行耦合旁路 REST 业务接口**；修改任一端协议时须同步核对另一端与 Android `bootstrap.py` overlay。

## 自动战斗前端开发归属

- `baas-auto-fight-webui` 的后续功能统一在本仓 `pur1fy_dev` 开发线推进，工作台代码位于 `src/features/auto-fight/`（**BAAS Raid**）。独立 WebUI 仓保留已有实现供迁移参考，不再作为后续功能的默认开发目标；迁移范围以实际代码为准，不把开发归属调整写成全部功能已迁移。
- `BAAS_Cpp`（**cpp自动战斗**）仍是轴解析、校验、WASM/`--mcp` 与运行时语义的唯一权威；`GO_BAAS` 仍负责产品 API、账号、持久化、工作流生命周期与分发。前端消费版本化 API 和精确锁定的 C++ 契约，不另建语义校验器。
- 新开发遵循本仓技术栈、组件与主题约定，不直接套用旧 WebUI 的 Next.js / Primer 专属规则。相关文档在 `docs/content/docs/{zh,en}/reference/auto-fight-dev.mdx` 同步维护。

## 跨仓路线图（`roadmap/`）强制同步

- BAAS 全生态研发进度统一维护在 `../blue_archive_auto_script/roadmap/`（`blue_archive_auto_script` 的 `master` 分支，基准 `5158a79ad`；**严禁在本仓复制 `roadmap/` 副本**）。
- **每次在本仓（含 `BAAS Raid`、`crates/baas-updater`、客户端核心、Android Overlay 或文档站）处理问题、修复 Bug、推进里程碑或新增功能后**，任务收尾前必须定位 `blue_archive_auto_script` 挂载 `master` 的 worktree（`git -C ../blue_archive_auto_script worktree list`），按 `roadmap/README.md` §4–§5 原子完成 5 步同步：更新/新增 `tasks/<id>.md`（真实 commit/PR/验证记录）→ 重算 `ready` 与 DAG 校验 → `02-开发看板.md` → `01-节点推进图.canvas` → `00-总览看板.md` 与 `03-进度总表.md`（UTF-8 + LF）。
- 仅纯只读问答不触碰 `roadmap/`；跨仓同步文档时同步保持本仓 `docs/content/docs/{zh,en}/reference/` 中英文 1:1 一致；未获明确指令不擅自 `git push`。

## 创建分支与 worktree

- 创建分支或 worktree 时显式使用 `--no-track`，防止 Git 自动跟踪作为起点的远端分支。分支名默认使用 `codex/<task>`，用户指定名称时遵循用户要求。
- 示例：`git switch --no-track -c codex/<task> <fork-base>`；创建 worktree 时使用 `git worktree add --no-track -b codex/<task> <path> <fork-base>`。占位符必须替换为已核实的实际值，`<fork-base>` 应为当前任务的 fork 开发线或用户指定的基线。
- 功能分支仅跟踪 fork 的同名分支（通常为 `origin/<branch>`）；fork 尚无同名分支时保持未跟踪，**不得临时绑定 `upstream/dev`**。
- worktree 共享仓库的远端与分支配置。修改配置前检查对其他 worktree 的影响；worktree 的代码起点不应决定其推送目标。

## 推送与上游同步

- 未经用户明确要求，不执行 `git push` 或创建远程 PR。获准发布分支时，核实 fork 的推送 URL 后显式使用 `git push -u origin <branch>`，发布并跟踪 fork 同名分支。禁止把功能分支推到上游 `dev`，例如 `git push upstream <branch>:dev`。
- 若既有功能分支错误跟踪 `upstream/dev`，将其改为已存在的 fork 同名分支；fork 尚无该分支时先解除错误跟踪，待获准发布后再建立关联。不得为了修复跟踪配置擅自推送。
- 配置默认推送行为时仅使用仓库本地配置：确认 `origin` 为用户 fork 后，可设置 `remote.pushDefault=origin`、`branch.autoSetupMerge=false`、`push.default=current` 和 `push.autoSetupRemote=true`。这些默认值不能替代对已有 `branch.<name>.remote`、`merge`、`pushRemote` 及 remote push refspec 的检查，也不会自动修正所有既有分支。
- 需要同步上游时，在对应功能分支的 worktree 中执行 `git fetch upstream`，再按任务需要合并 `upstream/dev`；保留 fork 的开发提交和同名分支跟踪关系。不要自动 rebase、reset 或强制推送来对齐上游。
- 向上游贡献时，PR head 为用户 fork 的功能分支，PR base 单独按上游当前贡献规则或用户指定目标确认；PR base 不改变日常开发与推送目标。

## 已合并分支的核查与清理

- 在 PR 合并后、分支盘点及任务收尾时及时检查合并状态。确认功能分支已完整合入且无剩余工作后，直接删除本地分支及用户 fork 上的同名远端分支，无需重复询问；本条明确授权该范围内的远端分支删除，是上述禁止擅自 push 的例外，不授权发布提交或删除上游分支。
- 删除前更新相关远端引用，核实 PR 的合并记录及目标分支。普通合并可检查提交祖先关系；squash / rebase 合并还须比对合并提交、补丁或实际文件内容，不能仅因 `git branch --merged` 未列出、`git cherry` 显示独有提交或提交 SHA 不同就认定未合并。
- 核查分支合并后是否追加了新提交，以及关联 worktree 是否存在未提交改动或仍在进行的任务；有未合入内容、证据不充分或仍被其他任务使用时保留分支并说明原因。`main`、`master`、`dev` 及用户长期维护的开发基线不属于自动清理对象。
- 删除前检查 `git worktree list`。若目标是当前分支，先在干净工作区切换到已确认保留的 fork 分支；其他 worktree 正在使用的分支不得强行删除或连带移除目录。普通本地删除优先用 `git branch -d`；仅在已核实 squash / rebase 合并完整保留内容后才可用 `-D`。
- 远端删除仅针对已核实的用户 fork 和明确分支名，并用预期提交 SHA 的 lease 防止误删检查后新增的提交。操作后验证本地与远端分支均已移除，报告清理结果及保留原因。

## 本地文件

- 本地工具、缓存、worktree 和临时文件的忽略规则写入本仓 `.git/info/exclude`，不覆盖已有条目。仅在用户明确要求共享忽略规则时修改受版本控制的 `.gitignore`。

## 代码审批门禁、开发者职责边界与合并后阶段总结

1. **所有代码必须经过审批之后才能够合入**：
   - 任何代码与文档改动合入前，必须通过自动化测试/构建门禁（`tsc`/`vitest`/`i18n:check`/Fumadocs 构建）与实测检查，并由**独立 Reviewer Agent** 按模块审批规则（Review Rubric）逐条核验零违规、在 `D:/github/_wt/g0-agent-bus/roadmap/handoffs/reviews/` （独立分支 `codex/g0-agent-bus`，禁写 `master`）落盘 `PASS` 签字单；严禁开发者自审自合。
   - **分层放行边界**：本地 `pur1fy_dev` 可凭独立 Reviewer 签字（涉跨仓契约须加总控契约评审签字）自动合入；**规划定稿、合入 `dev`/`main`、`git push`/提 PR 与标准修订提案**必须暂停等待 `@pur1fy` 人工终审。
2. **严格遵守 `@pur1fy` 职责边界（严禁越界修改 `@Kiramei` 主导模块）**：
   - `@pur1fy` 持续迭代仅限 `pur1fy_dev` 下的 **BAAS Raid 工作台**（`src/features/auto-fight/`、`src/pages/AutoFightPage.tsx`、`src/store/useAutoFight*.ts`、`tests/autofight/`、`WorkspaceSwitcher` Raid 入口）、**文档站**（`docs/content/docs/{zh,en}/`）及最小接入点（`TacticalConfig.tsx`、`WebsocketStore.ts` `auto_fight_event` 回调）。
   - **严禁越界触碰 `@Kiramei` 主导模块**：`crates/baas-updater/`、`baasx/`、`src-tauri/`、`src-tauri/gen/android/`（含 `bootstrap.py` overlay）、主客户端常规页面（Home/Settings/`VersionOverview`/`ShaDiagnostics`/Setup/Plugins/Scheduler/Android 导航栏）与发版流水线；需联动时一律在 `D:/github/_wt/g0-agent-bus/roadmap/handoffs/contracts/` 输出接口契约或 Issue 提案移交。
3. **活标准演进协议（Standard RFC）**：
   - 分模块审批规则与边界为可演进基线；持续开发中若需调整，须在 `D:/github/_wt/g0-agent-bus/roadmap/handoffs/rfc/` 提交 Standard RFC，经复核与 `@pur1fy` 批准后同步更新本文件，严禁擅自破规合入。
4. **每次代码合并后必须输出阶段总结并写入文档**：
   - 每次代码合入后，由总控文档组在 `D:/github/_wt/g0-agent-bus/roadmap/stage-summaries/` 归档阶段复盘并完成 `roadmap/` 5 步同步；里程碑级合入须提炼架构/接口/性能结论并中英 1:1 同步写入本仓 `docs/content/docs/{zh,en}/`。
