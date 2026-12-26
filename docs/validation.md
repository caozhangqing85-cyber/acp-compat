# 0.2.0 实测记录

> 此页记录更名前的 ACP 直连与转发测试。0.3.0 的 MCP 验证见[客户端实测](../lab/clients/README.md)。

2026-12-26 · macOS 27.3 arm64 · Node.js 23.11.0 · ACP v1

**本次结论**　四个真实 CLI 在开启对应保护后，各完成 3 轮、每轮 9 条合成消息的检查。断流明确报错，停止回执与连接状态一致。等待审批时停止，随后发来的旧批准没有让样本进入下一轮。桌面部分只覆盖 OpenCode 1.19.6 和 Nikcli 1.434.0。见[正式版实测](packaged.md)和[开发进程对照](desktop.md)。

[CLI 原始计数](results.json) · [本机模型结果](inference-results.json) · [保护开关与限制](behavior.md)

## 实验设计

每个版本在不同的临时 HOME 和工作区中走三条路径，整组重复 3 次。

| 路径 | 说明 |
|---|---|
| `direct` | 诊断客户端直接连接真实 Agent |
| `transparent` | 经桥接器转发，不启用修复 |
| `guarded` | 开启 `config,cancel,empty,stream`，指定版本的 Nikcli 另开 `nikcli,control` |

主实验使用受控的本机 HTTP 服务，只注入一次故障，同轮重试会得到完整答案。36 次运行都执行到最后的检查。每个版本 3 次报告逐项相同，JSON 只保留每个版本的一份完整对照。直连和透明转发的未通过项相同。保护模式 12 次运行共 108 条提示，没有未通过项。三条路径共发出 **318 条 ACP 提示**，本机服务收到 **567 次补全请求**，其中 369 次为当前轮带工具定义的主请求，其余包括标题等辅助请求。独立客户端、桌面、真实推理和开发期排查不计入这个总数。

| CLI / 握手自报版本 | 直连和透明路径的主要问题 | 开启保护后 |
|---|---|---|
| OpenCode 1.19.6 / 1.19.6 | 断流后重试，前段残留。空回复被当作结束。停止审批后迟到的批准仍触发了读取 | 断流与空回复分别报错。迟到批准未送达，下一轮未见样本 |
| OpenCode 2.6.7 / 2.6.7 | 断流后重试，前段残留。空回复可自行恢复 | 断流只请求一次并报错，空回复仍可恢复 |
| Kilo CLI 7.11.3 / 7.11.3 | 仅有不完整片段或没有正文，仍报告正常结束 | 两种情况均明确报错 |
| Nikcli 1.434.0 / 1.76.0 | 普通轮回显输入并重复回答，中止被当作正常结束，审批未送达，审批后续聊超时，退出等待超时 | 正常回答一份，停止得到核验，单次读取可拒绝或允许，审批时停止后可续聊，空闲监听器被回收 |

### 断流与空回复

- **断流**　先发一个文本片段，再结束 HTTP 响应，不发送模型结束原因。直连和透明路径四个版本都报 `end_turn` 且带有片段。两个 OpenCode 版本和 Nikcli 各发出 2 次主请求，Kilo 发送 1 次。开保护后四者均只向模拟提供方发送 1 次，未显示前段，得到 `STREAM_INTERRUPTED`。更晚的中断可能已经显示部分文字，[桌面记录](desktop.md)区分了立即结束、延迟结束和强制断开。
- **空回复**　发送合法的结束帧，但不给正文。OpenCode 1.19.6 和 Kilo 开保护后返回 `NO_VISIBLE_OUTPUT`。Nikcli 返回 `ECHO_ONLY`。OpenCode 2.6.7 会再请求一次并交付一份完整回答。桥没有补发提示。通过此检查表示恢复成功或明确报错。

### 停止与审批

1. 普通停止轮先传一段文字再挂起。客户端发送 `session/cancel`，核对模型连接已断开、原始请求返回 `cancelled`，再核对下一条普通消息只有一次主请求和一份答案。直连 Nikcli 虽然断开连接却返回 `end_turn`，需要[额外核验](behavior.md#nikcli-的停止和审批)才能作出判断。
2. 模拟模型只要求读取本次创建的 `sample.txt`。拒绝、允许、审批中停止各用独立会话，避免旧内容被当作新的工具结果。停止后的下一轮保留在同一会话。客户端只为准确匹配的合成读取选择单次操作，不执行命令或写入工具。
3. 审批中停止会在已发出取消通知后，向原审批再发送一条故意迟到的单次批准。OpenCode 1.19.6 在无保护的两条路径均报告已取消，但仍观察到工具完成、样本文字出现在更新中且进入下一轮的模型请求。开启保护后 3 次均未出现这三个现象。这个结论适用于本实验的客户端时序，不能推断所有客户端都会发送旧批准。
4. Nikcli 在无保护时，拒绝和待审批测试各等待 2.5 秒都未获得可用的审批决定，客户端发送停止。为避免没有明确许可的读取，跳过允许轮。审批中停止后下一轮等待 10 秒仍无结果，记录 `TIMEOUT`，再回收测试进程并继续验证会话加载。故这两条路径共 6 次运行，每次 8 条提示。开启控制保护后，批准的第二个主请求中有与本次读取调用编号一致的工具结果，拒绝和停止时均未回传样本。
5. 客户端结束后会要求进程退出。实验中的 `exitOk` 表示直连程序或客户端连接的桥进程按时以 0 退出。已验证的 Nikcli 空闲监听器可能不响应正常退出信号。桥仅在确认没有待决工作后回收自己创建的进程组。这与用户在生成中点击停止是两个不同检查。

### 设置与会话

- 36 次普通轮的模型和 `high` 推理档位都在 HTTP 端得到核对。重复选模，切到 `plan` 再切回均成功。Nikcli 在模型选项中包含档位后缀，`exactModelAck` 为 `false`，只按双重证据放行。
- 四种 CLI 都能在同一临时 HOME 的新进程通过 `session/load` 确认加载，未逐条断言长历史。2.6.7 额外核对发现会话、模型、命令通知和删除。主会话重开后删除并跟随 `session/list` 游标核验不再可见。不会列举日常历史。
- CLI 退出码正常只说明流程完成。查看各模式的 `gaps`、`skipped` 和每个场景的 `stop`。加 `--mode guarded --strict` 可以只对保护路径执行严格检查。

## 真实推理复测

使用 [SmolLM2 135M Instruct](https://huggingface.co/HuggingFaceTB/SmolLM2-135M-Instruct) 的 Q4_K_M 量化权重和 [llama.cpp b13718](https://github.com/ggml-org/llama.cpp/releases/tag/b13718)。每个 CLI 在三条路径各发送一条英文提示，要求用一个词描述晴朗天空的颜色。模型运行在独立沙箱，CPU 单推理线程、低调度优先级、温度 0、上限 96 个生成词元。使用固定短系统提示，禁用摘要和标题生成，拒绝工具。回环计数程序原样转发请求体和响应内容，分别拼接模型文本与 ACP 助手消息后比较。

| CLI | 模型端字符数 | 直连客户端 | 透明客户端 | 保护客户端 |
|---|---:|---:|---:|---:|
| OpenCode 1.19.6 | 33 | 33 | 33 | 33 |
| OpenCode 2.6.7 | 33 | 33 | 33 | 33 |
| Kilo CLI 7.11.3 | 33 | 33 | 33 | 33 |
| Nikcli 1.434.0 | 33 | 267 | 267 | 33 |

12 次各有一次模型请求，均正常结束，工具和审批请求均为零。模型每次发出 9 个非空文本片段，四个版本开保护后均逐字匹配模型原文。模型回答都包含正确颜色，但没有遵守只答一个词的要求。`exact` 判断传输一致性，`oneWord` 单独判断任务格式。这个短样例不评估编程能力。[实测 JSON](inference-results.json)

Nikcli 的 267 个字符包含输入回显、多个累计快照和最后的重复全文。本版在核验进程和版本后按增量转发。只说明短文本样本的传输结果，长回复、混合工具消息和历史重放仍受[识别条件](behavior.md#文本去重的边界)限制。两次额外的真实[桌面推理](desktop.md#真实推理)也各收到 33 个字符，不计入上表。

### 可选命令

仅支持 macOS arm64。需要本地备好以下两个文件。程序验证大小和 SHA-256 后在临时目录解包，运行结束时回收。不会自动下载或访问远程模型。只接受指定文件，校验不匹配返回 `INPUT_MISMATCH`。

| 文件 | SHA-256 |
|---|---|
| [llama-b13718-bin-macos-arm64.tar.gz](https://github.com/ggml-org/llama.cpp/releases/download/b13718/llama-b13718-bin-macos-arm64.tar.gz) | `51e7cdb802fd2cf885bee0ef85ae0af97c4d39527b25d0cc19825ac86fbfd852` |
| [SmolLM2-135M-Instruct-Q4_K_M.gguf](https://huggingface.co/bartowski/SmolLM2-135M-Instruct-GGUF/blob/09816acd5d99df7be770d85ea30822623dab342c/SmolLM2-135M-Instruct-Q4_K_M.gguf) | `2e8040ceae7815abe0dcb3540b9995eaa1fa0d2ca9e797d0a635ae4433c68c2d` |

```sh
node lab/inference.mjs --profile opencode -- \
  /path/to/llama-b13718-bin-macos-arm64.tar.gz \
  /path/to/SmolLM2-135M-Instruct-Q4_K_M.gguf opencode
```

替换两个文件路径、配置名称和末尾的可执行文件即可复查其他 CLI。加 `--mode guarded` 仅检查保护路径。默认 `ok` 表示测试完成，`matched` 要求所选路径都正常结束且文本逐字一致。`--strict` 会把不一致视为失败。响应正文只在进程内比较。

## 客户端复核

[acpx 0.27.4](https://github.com/openclaw/acpx/releases/tag/v0.27.4) 作为独立客户端，对四个 CLI 的新版保护组合各跑一次普通提示。四次都是一次提示、一次主请求、恰好一份预期回复和 `end_turn`。关闭文件和终端能力，拒绝工具并关闭自动重试。此项不验证审批和选模。

[Orca 1.4.321 正式版桌面](packaged.md) 验证了签名副本的单实例锁、原生聊天、停止、断流、读取、写入、命令审批与冷启动续聊。[开发进程](desktop.md) 的数据单独列出。另有一项来自早期原型的版本参考，见 [Orca 1.4.323 启动约定](https://github.com/stablyai/orca/blob/v1.4.323/src/main/acp/launch/acp-launch-registry.ts#L105-L161)、[最低版本](https://github.com/stablyai/orca/blob/v1.4.323/src/main/acp/launch/acp-minimum-versions.ts#L3-L6) 和[模型目录解析](https://github.com/stablyai/orca/blob/v1.4.323/src/main/opencode/model-launch/opencode-model-catalog-listing.ts#L56-L94)。诊断器仍使用这个参考版本做静态提示，`probe` 本身从不启动桌面。没有声称测过 1.4.323 的完整 GUI。

## 在另一台机器复现

准备受信任的可执行文件。下面用命令名表示，实际可以替换为带引号的绝对路径。只指定程序，不追加 `acp`，也不需要把工具全局安装。

```sh
node scripts/check.mjs
node lab/compare.mjs --profile opencode -- opencode
node lab/compare.mjs --profile opencode2 -- opencode2
node lab/compare.mjs --profile kilo -- kilo
node lab/compare.mjs --profile nikcli -- nikcli
node lab/compare.mjs --profile nikcli --mode guarded --json --strict -- nikcli
```

要复现主对照，将前四条实验命令各执行三遍并添加 `--json`。先核对 `completed` 和 `runs[].stage`，再比较 [结果表](results.json) 中的版本、`gaps`、`skipped`、结束原因和调用次数。`opencode2` 配置为动态端口放开本机回环访问，详见[隔离边界](behavior.md)。

可选的 `node lab/acpx.mjs TEMP_ACPX_PREFIX PROFILE PROGRAM` 需要专用临时目录中的 `node_modules/acpx` 0.27.4 及其依赖。脚本会把该目录下的 `node_modules` 复制到本次临时环境。请勿传入日常项目或全局安装目录。主项目不依赖 acpx。

### 实测输入

OpenCode 1.19.6 来自已安装的本机版本。下列外部压缩包只在项目外临时使用。SHA-256 是本次下载文件的实测值，仅用于锁定复测输入。

| 公开发行包 | SHA-256 |
|---|---|
| [OpenCode 2.6.7 · arm64](https://github.com/anomalyco/opencode/releases/download/v2.6.7/opencode-darwin-arm64.zip) | `d9e33dc8611784f98bfdf290a43fa3cd08c6c3da81e241bea583fe09c728ce51` |
| [Kilo CLI 7.11.3 · arm64](https://github.com/Kilo-Org/kilocode/releases/download/v7.11.3/kilo-darwin-arm64.zip) | `2a6a4bba0988cfc0265ac5b5e30810bb9f060961769315b860708d6c49015e18` |
| [Nikcli 1.434.0 · arm64](https://github.com/nikcli/nikcli/releases/download/v1.434.0/nikcli-ai-darwin-arm64.zip) | `0139ef77fdc7a499d62dacaf8f977e9f99082320a8496cb1434f8c45bc04a0b1` |
| [acpx 0.27.4](https://github.com/openclaw/acpx/releases/download/v0.27.4/acpx-0.27.4.tgz) | `7ed8e462b3515bfefa551d6eaf95a2c58da8b454ec66a902f01d1be273bd7dfd` |

### 本地回归

`node scripts/check.mjs` 检查包设置、常见敏感信息、可执行文件语法和离线用例。覆盖分块 UTF-8、流终态、非法事件与持续心跳、响应头前取消、背压、跨会话停止、迟到审批、工具身份复核、关闭失败、进程回收和临时环境清理。新增正式签名检查、历史顺序校验、工具回执、断流重发和文本比对后，139 项离线测试分别在 Node 20.19.0、22.16.0、23.11.0 和 24.1.0 全部通过，无跳过。外部 CLI 和桌面实验在 Node 23.11.0 运行。本次未验证其他操作系统和处理器架构。
