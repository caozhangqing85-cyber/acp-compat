# 正式签名版 Orca 桌面实测

[快速开始](../README.md) · [逐轮数据](packaged-results.json) · [开发进程对照](desktop.md) · [CLI 对照](validation.md)

> 此页记录更名前的 0.2.0 桌面实验。0.3.0 的 MCP 验证见[客户端实测](../lab/clients/README.md)。

2026-12-26 · Orca 1.4.321 · Electron 45.6.1 · macOS 27.3 arm64 · Node.js 23.11.0 · ACP Bridge 0.2.0

**结论**　OpenCode 1.19.6 和 Nikcli 1.434.0 都能在中断后续聊、退出重开后继续原聊天，并用新聊天隔离上下文。两者都测了单文件读取审批。新建文件、修改文件、执行命令和中止运行中的命令只在 OpenCode 测过。

**使用时最重要的区别**　点击停止后，已经显示的部分回答仍会进入下一轮上下文。遇到断流错误，已显示的片段会收起，本次检查未在下一条模型请求里发现它。桥不会自动重发。涉及写入或命令时，先核对已经发生的改动，避免重复执行。

## 本次验证了什么

每组独立重复 3 次。表格计数以单个 Agent 的一次运行为单位。所有操作都在签名应用的隐藏窗口内进行。初始化通过测试配置和 IPC 注册临时项目、选择聊天模式，随后由 Playwright 在原生聊天界面新建标签、选择模型、输入、发送、停止、点击审批和重载。启动和退出前均核对全部窗口处于隐藏状态。测试没有操作已有客户端。

| 测试流程 | Agent | 发送消息 | 模型请求 | 审批卡 | 检查重点 |
|---|---|---:|---:|---:|---|
| 受控对话 | 两者分别运行 | 23 | 24 | 4 | 模型切换、跨轮历史、两种停止、空回复、三种断流、读取与重启 |
| 文件和命令 | OpenCode | 25 | 31 | 19 | 读、写、编辑、命令、执行中停止、工具完成后断流 |
| 本机推理 | 两者分别运行 | 3 | 3 | 0 | 连续三次真实生成、请求历史和屏幕文字 |
| 本机推理中断后重发 | 两者分别运行 | 4 | 4 | 0 | 第三问先断开，再从输入框主动重发原文 |

共完成 **21 组流程、30 次正式进程启动、255 条界面消息、279 次模型请求、81 张审批卡**。多出的模型请求均用于交回获批的工具结果。重载和重新启动本身没有发出新请求。这些数据不含开发进程、CLI 对照、调试与额外复核。

### 多轮对话与隔离

- 两个 CLI 都使用 `config,cancel,empty,stream`，Nikcli 另开 `nikcli,control`。在聊天中从 Alpha 切换到 Beta 和 High 后，检查实际传给本机服务的模型与推理档位。重载页面、重新启动后，原聊天仍使用切换后的设置。
- 受控对话为每条成功的普通问答分配不同文字标记。模型端按角色、顺序和出现次数核对历史。重载后核对先前的 10 对普通问答，退出并用同一临时配置启动另一个进程后核对 11 对。操作组在重启后核对 4 对普通问答。这里只验证选定的成功问答，未要求错误和工具消息与界面逐行一致。
- 重开时没有再次注册项目或通过 IPC 载入会话。看见上一条问答后先续聊，再从界面新建聊天。新请求只有一个用户回合，没有旧助手回答、工具消息、样本文字或旧问答标记。
- [本机推理](validation.md#真实推理复测) 使用 llama.cpp 和 SmolLM2 135M Instruct，单 CPU 线程，禁止工具。依次问两种颜色，再追问第一次提到的颜色。逐次核对发往模型的完整非系统对话和界面上全部回答。正常组 18 次界面回答均与各自的模型输出逐字相同。第三个回答在不同运行中有 37–78 个字符，逐次以本轮模型输出为准。这些结果用于验证历史和文本传输，未评定小模型答题质量。

### 停止和断流

| 从点击停止到满足检查条件 | OpenCode | Nikcli |
|---|---:|---:|
| 模型响应头尚未到达 | 88–140 ms | 159–184 ms |
| 看见首段文字后 | 77–114 ms | 151–184 ms |
| 命令已经写下开始标记后 | 156–171 ms | 未测 |

聊天计时要求本机模型连接关闭、输入框可编辑、停止按钮和审批卡消失，另核对中断提示。命令计时截至界面恢复并显示中断，磁盘证据另行复查。每格是 3 次实测的范围，包含自动点击与约 60 毫秒间隔的轮询。不能把它当作进程精确退出时间或远程服务延迟。

1. **普通断流**　分别在首段后立即结束 HTTP、等片段显示后省略模型终态结束 HTTP、等片段显示后强制断开连接。18 次均显示失败，每次只有 1 个模型请求。下一条新问题能正常完成，未重复显示答案。另测的 6 次合法空回复也明确报错。
2. **有副作用的断流**　先批准命令追加一行，确认带正确调用编号和命令输出的工具结果已回到模型端，再截断模型回复。3 次都显示失败。继续提问、刷新、退出重开、新建聊天和最后退出后，标记文件始终只有一行。已经执行的操作不会被撤销。
3. **原问题重发**　两个 Agent 各 3 次。第三问先由本机模型生成完整回复，回环服务只转发前几个原始 SSE 事件。等界面确实显示这段文字后断开到桥的连接。确认界面失败、残文消失且没有新请求后，再从输入框发送同一句话。6 次都得到一份与新模型输出逐字相同的回答。每次切断前实际显示 9 个字符，完整源文本为 37–78 个字符。每次重发传入模型的非系统历史都含前两对完整问答和连续两份相同的用户提问，没有半截助手回答。因此第三问记录为 `priorPairsExact: true`、`historyExact: false` 和 `questionCopies: 2`。两次输入各引发一次请求。这个流程测的是显式重发，未实现自动续写、字节级续传或去除重复提问。

### 文件和命令审批

在 `Ask for approval` 下，受控回环服务只提出预设的工具请求。真实 CLI 和 Orca 处理申请、显示卡片并执行操作。在文件和命令组，脚本每次点击前都会核对当前轮文件路径或命令，确认只有一张可见卡片，并检查测试文件快照。没有使用“总是允许”。

| OpenCode 操作 | 取消、拒绝 | 允许一次 | 再次申请 |
|---|---|---|---|
| 读取样本 | 未把样本交回模型 | 工具编号匹配，结果含样本 | 再弹卡，取消 |
| 新建文件 | 文件保持不存在 | 新文件内容准确，工具回执成功 | 覆盖请求再次弹卡，取消后内容不变 |
| 修改文件 | 原文不变 | 只出现预期替换，工具回执成功 | 再弹卡，取消后修改保留 |
| 执行短命令 | 没有产生标记文件 | 追加一行，回传预期输出 | 再弹卡，取消后仍只有一行 |

文件快照同时比较内容和状态变更时间。读取验证针对数据是否回传，未跟踪进程的每次系统调用。Nikcli 仅验证单文件读取，未给它增加写入或命令权限。

长命令先追加开始标记，等待 5 秒，再追加结束标记。第一次批准后等开始标记实际出现才点停止，等待 5.5 秒复查无结束标记。第二次重新批准完全相同的命令，等待自然完成，用时 5660–5717 ms。每轮最终恰有两个开始标记、一个结束标记。已发生的写入仍然保留。

## 复测方法

仅支持具备 `sandbox-exec` 的 macOS arm64 和下表锁定的输入。使用可信应用及可执行文件。这里的 `--packaged` 使用应用自带的 Electron，无需开发运行时压缩包。项目不会代为下载、安装或修改应用。

| 本机输入 | 版本与核验 |
|---|---|
| Orca.app | 1.4.321，Apple 签名链、应用标识、团队、CodeDirectory 和应用归档均需匹配。CDHash 为 `2b789487c905078ddeb7f73cbf8b20303ff3a6e4` |
| playwright-core 压缩包及 CLI 可执行文件 | [校验值与输入说明](desktop.md#如何复测)，playwright-core 1.66.1、OpenCode 1.19.6 或 Nikcli 1.434.0 |
| 仅真实推理需要 | [llama.cpp b13718 和量化权重](validation.md#可选命令)，按顺序添加两项 |

在项目根目录运行。参数中的文件路径需要指向对应的本机输入。测 Nikcli 时同时替换 `--profile` 和 CLI 路径，跳过 `--actions`。

```sh
node lab/desktop.mjs --packaged --profile opencode -- \
  /path/to/Orca.app /path/to/playwright-core-1.66.1.tgz /path/to/opencode

node lab/desktop.mjs --packaged --actions --profile opencode -- \
  /path/to/Orca.app /path/to/playwright-core-1.66.1.tgz /path/to/opencode

node lab/desktop.mjs --packaged --profile opencode -- \
  /path/to/Orca.app /path/to/playwright-core-1.66.1.tgz /path/to/opencode \
  /path/to/llama-b13718-bin-macos-arm64.tar.gz /path/to/SmolLM2-135M-Instruct-Q4_K_M.gguf
```

在最后一条命令的 `--packaged` 后加 `--resend`，可以复测仅限本机推理的原问题重发。

如果模型只有一个文本事件，或只能截去空白、标点和结束帧，`--resend` 会报 `PREFIX_UNAVAILABLE`。这类数据不计为完成断流验证。

成功输出一份 JSON，要求退出码 0，`ok`、`packaged`、`signatureVerified`、`singleInstanceLock`、`privateSocket`、`boundaryChecked`、`isolatedPaths` 和 `exited` 全为真。失败时只保留阶段、固定错误码和已得到的测量值。版本、签名或隔离不符时停止，不会改用日常进程。另行传入缺失的应用、无签名目录、错误的驱动压缩包和不匹配的 CLI，四项均在启动前返回 `INPUT_MISMATCH`。

## 隔离依据和边界

- [启动器](../lab/desktop-runtime.mjs) 对来源和一次性整包副本执行严格深度签名校验。直接启动副本的原生可执行文件，使用原有 `app.asar`，没有改包或重签。核对 `app.isPackaged`、应用路径、版本、进程号、`app.hasSingleInstanceLock()`、指向本次 PID 的锁和临时目录内的套接字。每次正常退出后复查副本签名。
- 新建 HOME、用户数据、CLI 数据、Git 仓库、缓存、临时目录和本机服务。单独设置 `MAC_CHROMIUM_TMPDIR`，使 Chromium 单实例套接字留在本轮目录。仅为临时进程树设置外层 macOS 沙箱，禁止在临时目录外改写普通文件，限制读用户目录和连接本机服务。通过旁路临时文件的读取与追加、未放行端口连接这三个反向测试后，才允许进入聊天。
- 临时进程使用隐藏窗口和测试环境开关，禁用后台更新与遥测。外层策略与 Chromium 内层沙箱无法叠加，副本单独带 `--no-sandbox` 参数，仍受外层策略限制。只适用于锁定的可信输入。测试不覆盖 Finder 启动、首次引导、日常账号和远程模型、系统文件选择器、外部插件、终端以及系统快捷键。
- [聊天流程](../lab/desktop-flow.mjs)、[工具检查](../lab/actions.mjs)和[本机推理](../lab/dialog.mjs)仅导出版本、计数、耗时与判定。测试结束后删除本轮副本和临时数据。报告不含对话正文、截图、设备标识、原始日志或凭据。

实现参考 Orca 的[启动配置](https://github.com/stablyai/orca/blob/v1.4.321/src/main/startup/configure-process.ts#L209-L273)、[单实例锁](https://github.com/stablyai/orca/blob/v1.4.321/src/main/startup/profile-startup/single-instance-lock.ts#L17-L60)和[窗口激活规则](https://github.com/stablyai/orca/blob/v1.4.321/src/main/window/activation/foreground-activation-policy.ts#L15-L61)，以及 [Electron 单实例 API](https://www.electronjs.org/docs/latest/api/app#apprequestsingleinstancelockadditionaldata) 和 [Playwright Electron 启动接口](https://playwright.dev/docs/api/class-electron#electron-launch)。
