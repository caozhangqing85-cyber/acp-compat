const yn = value => value === null ? '未测' : value ? '是' : '否'
const recommendations = {
  native: '优先验证宿主已有入口，常规聊天不必先启用修复。',
  'test-command-prefix': '在一次性宿主中试验启动前缀，先检查选模、停止和审批。',
  'check-version': '低于参考入口的版本线，先核对版本，不伪装发行号。',
  unverified: '证据不足，先用本地模拟模型运行对照测试。'
}

export function describe(report) {
  if (report.command === 'doctor') {
    return [
      'acp-compat ' + report.version + ' · Node ' + report.node,
      '离线演示可用  ' + yn(report.offlineFixture) + '    macOS 探测沙箱  ' + yn(report.sandbox),
      '找到指定程序  ' + yn(report.agentFound) + '    未启动 Agent，无需密钥',
      report.agentFound === false ? '请检查程序是否存在且可执行。' : '运行 demo 可离线复现一次迟到批准。'
    ].join('\n')
  }
  const lines = [
    'ACP 探测 · ' + (report.ok ? '通过请求的步骤' : '中止于 ' + report.stage + ' · ' + report.error),
    'CLI ' + (report.cliVersion ?? '未知') + '    握手版本 ' + (report.agentVersion ?? '未知') +
      (report.versionMismatch ? '    ⚠ 两个版本不一致' : ''),
    '已发送提示 0    对外连接策略 ' + report.outbound
  ]
  if (report.capabilities) {
    const caps = report.capabilities
    lines.push('声明支持    加载 ' + yn(caps.load) + '    继续 ' + yn(caps.resume) + '    删除 ' + yn(caps.delete))
  }
  if (report.options) {
    const { categories, ambiguous } = report.options
    lines.push('可选项数    模型 ' + (categories.model?.choices ?? 0) + '    模式 ' + (categories.mode?.choices ?? 0) +
      '    推理档位 ' + (categories.thought_level?.choices ?? 0))
    if (ambiguous.length) lines.push('同一类别有多个选择器，保留原始标识。')
    if (!categories.model?.choices) lines.push('空白配置中未发现模型。此结果不能代表日常配置。')
    lines.push('启动前目录数量 ' + (report.catalogCount ?? '未测') + '    收到命令列表 ' + yn(report.commandsAdvertised))
  }
  if (report.host) {
    lines.push('Orca ' + report.host.reference + ' 启动约定 · ' + report.host.profile + ' · ' + report.host.discovery)
    lines.push(recommendations[report.host.recommendation])
  }
  if (report.error && report.outbound === 'denied' && report.sessionRequested) {
    lines.push('若程序使用本机服务，核对 --profile 或在独立环境评估 --loopback。')
  }
  lines.push('聊天、工具授权和桌面界面均未由 probe 验证。')
  return lines.join('\n')
}
