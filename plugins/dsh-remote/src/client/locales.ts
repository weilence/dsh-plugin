import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'

/**
 * 本插件的词典命名空间：经 `ctx.locale.register` 注册、`ctx.locale.bind` 取词，
 * 语言选择与回退由宿主 locale 服务统一裁决，插件不自建语言状态。
 */
export const NS = 'dsh-remote'

/**
 * 面板消息描述子：可翻译文案用词典 key + `{参数}` 插值参数表达；Host errMsg、
 * ssh 输出等外部事实用 text 原样展示，不猜不吞。
 */
export type PanelMessage = { key: RemoteKey; params?: Record<string, unknown> } | { text: string }

export type RemoteT = TranslateNS<typeof NS>

/** zh 是键集的事实源；en 逐键补全，缺失键在编译期报错。 */
export const zh = {
  'section.label': '远程开发',

  'panel.title': '远程开发',
  'panel.subtitle': '连接远端机器上的完整 DSH 实例，并把技能、MCP、插件与全局指令同步过去。',
  'panel.create': '新建',
  'panel.refresh': '刷新',
  'panel.loading': '正在读取连接库…',
  'panel.empty': '还没有远程开发连接。',

  'env.noSsh':
    '本机未找到 ssh 可执行文件：请安装 OpenSSH 客户端（Windows 的「可选功能 → OpenSSH 客户端」）；在此之前所有远端操作不可用。',
  'phase.idle': '空闲',
  'phase.probing': '探测中',
  'phase.deploying': '部署中',
  'phase.starting': '启动中',
  'phase.running': '运行中',
  'phase.error': '错误',

  'op.connect': '连接',
  'op.recover': '自动恢复',
  'op.upgrade': '升级远端',
  'op.restart': '重启实例',
  'op.sync-skills': '同步 Skills',
  'op.sync-mcp': '同步 MCP',
  'op.sync-plugins': '同步插件',
  'op.sync-prompts': '同步全局指令',

  // 心跳对远端实例的结论（running 仍在，实例有状况——见 engine 的心跳段）
  'health.restarting': '实例重启中',
  'health.unresponsive': '实例无响应',
  'health.unknown': '实例状态未知',
  'health.lastAt': '最后一次心跳观测：{at}（systemd 状态与日志尾部见下）',

  // 版本漂移（心跳实时刷新，基准是本机现读的已装 dsh 版本）：远端旧于本机可
  // 升级远端（入口是动作区「升级远端」）；本机旧于远端只提示、不强制。
  'drift.remoteBehind': '远端可升级',
  'drift.remoteBehind.title': '远端 dsh {remote} 低于本机 {local}，可升级远端（升级会重启远端实例）',
  'drift.localBehind': '本机版本落后',
  'drift.localBehind.title': '本机 dsh {local} 低于远端 {remote}，建议升级本机 dsh（不做强制）',

  'noun.skills': 'skills',
  'noun.mcp': 'MCP',
  'noun.plugins': '插件',
  'noun.prompts': '全局指令',

  'action.open': '打开',
  'action.reconnect': '重新连接',

  'card.access': '实例地址 http://{host}:{port}',
  'card.errorDetail.title': '完整错误详情',
  'card.errorDetail.expand': '查看完整',
  'card.opLog.title': '操作过程',
  'failed.connect': '连接失败',
  'failed.sync': '同步失败',
  'failed.recover': '自动恢复失败',
  'failed.upgrade': '升级失败',
  'failed.restart': '重启失败',
  'card.syncMenu': '同步 ▾',

  'upgrade.title': '升级远端 dsh',
  'upgrade.body':
    '确认升级「{label}」（{target}）？远端 dsh 将从 {remote} 升级到本机版本 {local}；远端实例会重启，进行中的会话会中断，本机不受影响。',
  'restart.title': '重启远端实例',
  'restart.body':
    '确认重启「{label}」的远端实例？重启让已同步的插件内容立即生效；实例会重启，进行中的会话会中断，本机不受影响。',

  'lastSync.skills': '上次 Skills 同步：推送 {pushed}',
  'lastSync.mcp': '上次 MCP 同步：{count} 行',
  'lastSync.plugins': '上次插件同步：装 {count}',
  'lastSync.prompts': '上次全局指令同步：{result}',
  'lastSync.prompts.pushed': '已推送',
  'lastSync.prompts.unchanged': '未勾选（未变更）',
  'lastSync.at': '（{at}）',

  'connect.title': '连接远端',
  'connect.description': '同步需要远端已连接（同步经远端实例接口执行）。现在连接「{label}」（{target}）？',

  'delete.title': '删除连接',
  'delete.body':
    '确认删除「{label}」（{target}）？只清除本机记录与已保存的口令；远端实例会继续在后台运行，已装插件与已下发配置保留。',

  // 依赖安装脚本批准（build-blocked 的重试入口）：批准按包名持久写入远端
  // profile 的 pnpm allowBuilds（官方 GUI 插件页同一语义），之后的同步不再询问
  'approval.title': '批准依赖安装脚本',
  'approval.body':
    '远端 pnpm 拦截了以下依赖包的安装脚本：{packages}。批准会按包名写入远端 profile 的 pnpm 配置并对之后的安装持续生效；确认后按上次的勾选重新同步。',
  'approval.action': '允许脚本并重试',

  // 事件 toast 是跨语言切换存活的描述子：模板整句入词典（不把可译片段当参数
  // 拼接），渲染期经 messageText 取词。自动恢复 / 重连与同步结果由 store 的
  // op 迁移检测投递；用户发起的连接 / 升级完成不发 toast——卡片终态已是反馈。
  'toast.recovered': '远端实例曾停止，已自动恢复「{label}」——点「打开」重新进入',
  'toast.syncFailed.skills': '同步 Skills 失败：{detail}',
  'toast.syncFailed.mcp': '同步 MCP 失败：{detail}',
  'toast.syncFailed.plugins': '同步插件失败：{detail}',
  'toast.syncFailed.prompts': '同步全局指令失败：{detail}',
  'toast.syncDone.skills': '同步 Skills 完成：推送 {pushed}',
  'toast.syncDone.mcp': '同步 MCP 完成：写入 {count} 行',
  'toast.syncDone.plugins': '同步插件完成：安装 {count}',
  'toast.syncDone.promptsPushed': '同步全局指令完成：已推送',
  'toast.syncDoneGeneric.skills': '同步 Skills 完成',
  'toast.syncDoneGeneric.mcp': '同步 MCP 完成',
  'toast.syncDoneGeneric.plugins': '同步插件完成',
  'toast.syncDoneGeneric.prompts': '同步全局指令完成',

  'form.label': '显示名',
  'form.labelPlaceholder': '如：开发机 A',
  'form.login': '登录方式',
  'form.login.alias': 'SSH 别名',
  'form.login.password': '密码',
  'form.login.key': '密钥文件',
  'form.login.hint.alias': '认证完全交给 ~/.ssh/config；该别名需要已能免交互登录（密钥 / agent / 证书）',
  'form.login.hint.password': '用远端账号的登录密码认证；地址、端口、用户按需填写',
  'form.login.hint.key': '指定本地私钥文件；私钥设了口令时在下面填写',
  'form.alias': 'SSH 主机',
  'form.aliasPlaceholder': '~/.ssh/config 里的主机别名',
  'form.aliasRequired': 'SSH 别名不能为空（~/.ssh/config 里的主机别名）',
  'form.pickHost': '选择…',
  'form.host': '地址',
  'form.hostPlaceholder': 'IP 或域名',
  'form.port': '端口',
  'form.portPlaceholder': '22',
  'form.user': '用户',
  'form.userPlaceholder': '默认当前系统用户',
  'form.identityFile': '密钥文件',
  'form.identityFilePlaceholder': '~/.ssh/id_ed25519',
  'form.identityFileHint': '支持 ~/；私钥若设了口令，请填写「私钥口令」',
  'form.secretPassword': '密码',
  'form.secretPassphrase': '私钥口令',
  'form.secretHint': '勾选「记住」才会写入本机；否则只在本次运行内有效',
  'form.secretHintReuse': '勾选「记住」才会更新已保存的口令；留空表示继续使用已有口令',
  'form.secretSaved': '已保存到本机',
  'form.secretSession': '仅本次运行有效',
  'form.secretNone': '未提供',
  'form.rememberSecret': '记住口令（保存到本机）',
  'form.clearSecret': '清除已保存的口令',
  'form.test': '测试',
  'form.testing': '测试中…',
  'form.saving': '保存中…',
  'form.labelRequired': '显示名不能为空',
  'form.hostRequired': '地址不能为空',
  'form.hostInvalid': '地址不合法（只允许字母、数字、. _ - 与 IPv6 的冒号，且不能以 - 开头）',
  'form.portInvalid': '端口必须是 1–65535 的整数',
  'form.userInvalid': '用户名只能包含字母、数字、. _ -，且不能以 - 开头',
  'form.keyFileRequired': '密钥文件不能为空',
  'form.passwordRequired': '密码不能为空（没有可复用的已保存密码）',
  'form.configLoading': '正在读取 ~/.ssh/config…',
  'form.configMissing': '{path} 不存在；可直接输入别名',
  'form.configHint': '已从 {path} 读取 {count} 个主机；也可直接输入别名',
  'form.configError': '读取 {path} 失败：{detail}',
  // 测试按钮的行内结果（随表单常驻，下一次测试开始时清空）：不走 toast。
  'form.testOk': '测试通过：node {node}，npm {npm}，dsh {dsh}',
  'form.testOkNoDsh': '测试通过：node {node}，npm {npm}，未安装 dsh',
  'form.testOkAddresses': '测试通过：node {node}，npm {npm}，dsh {dsh}；候选绑定地址：{addresses}',
  'form.testOkNoDshAddresses': '测试通过：node {node}，npm {npm}，未安装 dsh；候选绑定地址：{addresses}',
  'form.testFailed': '测试失败：{detail}',
  'form.testFailedNoReason': '测试失败（没有输出）',

  // 访问配置（直连暴露）：绑定地址留空 = 连接时自动探测远端主网卡；访问主机名
  // 用主机名访问时填写（写进实例 --trusted-host）。实例以明文 HTTP 暴露，
  // 凭据保护依赖启动 token 与浏览器 Cookie。
  'form.accessHeading': '实例访问',
  'form.bindAddress': '绑定地址',
  'form.bindAddressPlaceholder': '自动探测远端网卡地址',
  'form.bindAddressHint':
    '留空 = 连接时自动探测（远端首个非回环 IPv4）；实例以明文 HTTP 绑定该地址，凭据保护依赖启动 token 与浏览器 Cookie，请仅在可信网络使用；远端防火墙 / 云安全组需放行实例端口',
  'form.bindAddressInvalid': '绑定地址必须是 IP 字面量（IPv4 / IPv6）；留空则自动探测',
  'form.accessHost': '访问主机名（可选）',
  'form.accessHostPlaceholder': '如 dev.example.com',
  'form.accessHostHint': '用主机名访问时填写（写进实例的 trusted-host 名单）；留空则直接用绑定地址访问',
  'form.accessHostInvalid': '访问主机名形如 host.example.com（字母数字开头，可含点与连字符）',

  'hostPicker.title': '选择 SSH 主机',
  'hostPicker.description': '来自 {path}；连接参数仍由 ssh 按配置解析',
  'hostPicker.search': '搜索主机别名',
  'hostPicker.loading': '正在读取 ssh config…',
  'hostPicker.empty': '没有可选的主机别名',
  'hostPicker.error': '读取 ssh config 失败：{detail}',
  'hostPicker.proxy': '跳板',
  'hostPicker.identity': '密钥',

  'secret.title': '需要登录密码',
  'secret.description': '连接「{label}」（{target}）没有可用的密码；输入后仅本次运行有效。',
  'secret.field': '密码',
  'secret.confirm': '使用此密码',
  'secret.busy': '提交中…',

  'kind.skills': 'Skills',
  'kind.mcp': 'MCP',
  'kind.plugins': '插件',
  'kind.prompts': '全局指令（AGENTS.md）',

  'sync.title': '同步到「{label}」：{kind}',
  'sync.desc.skills':
    '勾选技能经远端实例里 dsh-remote 的同步接口按技能清目录后整体重写（远端独有技能不动）；未勾选不动，不删除远端内容。',
  'sync.desc.mcp':
    '勾选项经远端实例官方 Connectors 写为 mcp-server-* 行并即时挂载（校验 / 凭据 / 并发都在官方侧）；带凭据引用、OAuth 或表单外字段的条目不可同步；未勾选不动，不删除远端内容。',
  'sync.desc.plugins': '勾选项安装 / 升级到远端；未勾选不动，不删除远端内容。',
  'sync.desc.prompts':
    '勾选即经远端实例里 dsh-remote 的同步接口写入远端 ~/.dsh/AGENTS.md；未勾选不动，不删除远端文件。',
  'sync.busy': '同步中…',
  'sync.selfRestart.title': '同步 dsh-remote 自身',
  'sync.selfRestart.body':
    '勾选项包含 dsh-remote 自身：安装完成后远端实例会重启以加载新代码，进行中的会话会中断，本机不受影响。',
  'sync.unavailable': '本机清单不可用（当前宿主未提供 profileContext），无法选择同步内容。',
  'sync.loadingInventory': '正在读取远端清单并与本机比对…',
  'sync.inventoryError':
    '远端清单读取失败（{reason}；宿主为旧版时重启宿主可解）：无法逐条比对，以下按「无法比对」展示；确认后将按勾选推送 / 覆盖（只新增 / 覆盖，不删除远端内容）。',
  'sync.unknownReason': '未知原因',
  'sync.registryInstallLabel': '非本地插件安装方式',
  'sync.registryInstall.remote': '远端 npm 下载',
  'sync.registryInstall.push': '本地打包传输',
  'sync.empty.skills': '本机两个用户级根（~/.dsh/skills、~/.agents/skills）没有可发现的技能。',
  'sync.empty.mcp': '本机没有可同步的 MCP 行（两层 patch 里没有官方行插件的 mcp-server-* 行）。',
  'sync.empty.plugins': '本机没有可同步的插件（两层 patch 行与 bundles 激活清单均为空）。',
  'sync.empty.prompts': '本机没有全局指令文件（~/.dsh/AGENTS.md），无可同步——在「AGENTS.md」面板创建后再来。',
  'sync.summaryCount': '{count} 项{label}',
  'sync.summarySame': '{count} 项已一致（{state}）',
  'sync.hidden': '已隐藏',
  'sync.forceHint': '勾选即强制重推',
  'sync.hideSame': '隐藏已一致条目（{count}）',
  'sync.selectAll': '全选',
  'sync.allHidden': '全部条目均已一致且被隐藏——关闭「隐藏已一致」可查看，勾选后提交即强制重推。',
  'sync.remoteMcp': '远端：{summary}',
  'sync.mcp.unsupported.oauth':
    '条目使用 OAuth 授权：授权凭据在本机凭据服务里，无法跨机携带——请改在远端 Connectors 页配置',
  'sync.mcp.unsupported.credential-ref':
    '条目的值引用了凭据服务（${credential:…} 形态）：远端没有同名凭据，同步过去必然失效',
  'sync.mcp.unsupported.foreign-fields':
    '条目带官方表单之外的字段：官方写入会静默丢弃它们——为不丢字段禁止同步',
  'sync.mcp.unsupported.invalid':
    '条目配置不符合官方行 schema（serverName / transport / 结构或 __jsExpr 表达式），无法映射为官方保存草稿',
  'sync.mcp.inherited': '远端继承行：不在远端 profile patch 里，写入会被官方拒绝——请在远端实例管理',
  'sync.mcp.stateOff': '远端行已停用',
  'sync.mcp.stateFailed': '远端行启动失败：{error}',

  'status.same': '已一致',
  'status.skills.diff': '内容不同',
  'status.skills.absent': '远端没有',
  'status.skills.unknown': '无法比对',
  'status.mcp.diff': '配置不同',
  'status.mcp.absent': '远端没有',
  'status.mcp.unknown': '无法比对',
  'status.plugins.diff': '与远端版本不同',
  'status.plugins.absent': '远端未激活',
  'status.plugins.unknown': '无法比对',
  'status.prompts.diff': '内容不同',
  'status.prompts.absent': '远端没有',
  'status.prompts.unknown': '无法比对',

  'plugin.source.profile': 'profile 层',
  'plugin.source.home': 'home 层',
  'plugin.install.local': '本地',
  'plugin.install.registry': 'npm',
  'plugin.remoteActiveUnknown': '远端已激活（版本未知）',
  'plugin.remoteVersion': '远端 v{version}',
} as const

export type RemoteKey = keyof typeof zh

export const en: { [Key in RemoteKey]: string } = {
  'section.label': 'Remote',

  'panel.title': 'Remote development',
  'panel.subtitle':
    'Connect to a full DSH instance on a remote machine, and sync skills, MCP servers, plugins and the global instructions to it.',
  'panel.create': 'New',
  'panel.refresh': 'Refresh',
  'panel.loading': 'Reading the connection library…',
  'panel.empty': 'No remote development connections yet.',

  'env.noSsh':
    'No local ssh executable found: install the OpenSSH client (Windows: "Optional features → OpenSSH Client"); until then every remote operation is unavailable.',
  'phase.idle': 'Idle',
  'phase.probing': 'Probing',
  'phase.deploying': 'Deploying',
  'phase.starting': 'Starting',
  'phase.running': 'Running',
  'phase.error': 'Error',

  'op.connect': 'Connect',
  'op.recover': 'Recovering',
  'op.upgrade': 'Upgrade remote',
  'op.restart': 'Restart instance',
  'op.sync-skills': 'Sync Skills',
  'op.sync-mcp': 'Sync MCP',
  'op.sync-plugins': 'Sync plugins',
  'op.sync-prompts': 'Sync global instructions',

  'health.restarting': 'Restarting',
  'health.unresponsive': 'Unresponsive',
  'health.unknown': 'State unknown',
  'health.lastAt': 'Last heartbeat at {at} (systemd state and log tail below)',

  'drift.remoteBehind': 'Remote upgradable',
  'drift.remoteBehind.title':
    'Remote dsh {remote} is older than local {local}; the remote can be upgraded (upgrading restarts the remote instance)',
  'drift.localBehind': 'Local outdated',
  'drift.localBehind.title':
    'Local dsh {local} is older than remote {remote}; consider upgrading local dsh (not enforced)',

  'noun.skills': 'skills',
  'noun.mcp': 'MCP',
  'noun.plugins': 'plugins',
  'noun.prompts': 'global instructions',

  'action.open': 'Open',
  'action.reconnect': 'Reconnect',

  'card.access': 'instance at http://{host}:{port}',
  'card.errorDetail.title': 'Full error detail',
  'card.errorDetail.expand': 'Show full',
  'card.opLog.title': 'Operation log',
  'failed.connect': 'Connection failed',
  'failed.sync': 'Sync failed',
  'failed.recover': 'Auto-recovery failed',
  'failed.upgrade': 'Upgrade failed',
  'failed.restart': 'Restart failed',
  'card.syncMenu': 'Sync ▾',

  'upgrade.title': 'Upgrade remote dsh',
  'upgrade.body':
    'Upgrade "{label}" ({target})? Remote dsh will go from {remote} to the local version {local}; the remote instance restarts and ongoing sessions are interrupted. The local machine is unaffected.',
  'restart.title': 'Restart remote instance',
  'restart.body':
    'Restart the remote instance of "{label}"? A restart makes synced plugin content take effect immediately; the instance restarts and ongoing sessions are interrupted. The local machine is unaffected.',

  'lastSync.skills': 'Last Skills sync: pushed {pushed}',
  'lastSync.mcp': 'Last MCP sync: {count} rows',
  'lastSync.plugins': 'Last plugin sync: installed {count}',
  'lastSync.prompts': 'Last global-instruction sync: {result}',
  'lastSync.prompts.pushed': 'pushed',
  'lastSync.prompts.unchanged': 'not picked (unchanged)',
  'lastSync.at': ' ({at})',

  'connect.title': 'Connect to remote',
  'connect.description':
    'Sync needs a connected remote (it runs through the remote instance). Connect to "{label}" ({target}) now?',

  'delete.title': 'Delete connection',
  'delete.body':
    'Delete "{label}" ({target})? Only the local record and the saved secret are removed; the remote instance keeps running in the background, with installed plugins and delivered configuration kept.',

  'approval.title': 'Approve dependency install scripts',
  'approval.body':
    'pnpm on the remote blocked the install scripts of these dependency packages: {packages}. Approval is saved per package into the remote profile pnpm settings and persists for later installs; the last selection will be synced again.',
  'approval.action': 'Allow scripts and retry',

  'toast.recovered':
    'The remote instance had stopped and was recovered automatically — click "Open" to re-enter "{label}"',
  'toast.syncFailed.skills': 'Skills sync failed: {detail}',
  'toast.syncFailed.mcp': 'MCP sync failed: {detail}',
  'toast.syncFailed.plugins': 'Plugin sync failed: {detail}',
  'toast.syncFailed.prompts': 'Global-instruction sync failed: {detail}',
  'toast.syncDone.skills': 'Skills sync finished: pushed {pushed}',
  'toast.syncDone.mcp': 'MCP sync finished: wrote {count} rows',
  'toast.syncDone.plugins': 'Plugin sync finished: installed {count}',
  'toast.syncDone.promptsPushed': 'Global-instruction sync finished: pushed',
  'toast.syncDoneGeneric.skills': 'Skills sync finished',
  'toast.syncDoneGeneric.mcp': 'MCP sync finished',
  'toast.syncDoneGeneric.plugins': 'Plugin sync finished',
  'toast.syncDoneGeneric.prompts': 'Global-instruction sync finished',

  'form.label': 'Display name',
  'form.labelPlaceholder': 'e.g. Dev box A',
  'form.login': 'Login method',
  'form.login.alias': 'SSH alias',
  'form.login.password': 'Password',
  'form.login.key': 'Key file',
  'form.login.hint.alias':
    'Authentication is entirely delegated to ~/.ssh/config; that alias must already log in without interaction (key / agent / certificate)',
  'form.login.hint.password':
    'Authenticate with the remote account password; fill address, port and user as needed',
  'form.login.hint.key': 'Use a local private key file; fill in the passphrase below if the key has one',
  'form.alias': 'SSH host',
  'form.aliasPlaceholder': 'a host alias from ~/.ssh/config',
  'form.aliasRequired': 'SSH alias cannot be empty (a host alias from ~/.ssh/config)',
  'form.pickHost': 'Choose…',
  'form.host': 'Address',
  'form.hostPlaceholder': 'IP or domain name',
  'form.port': 'Port',
  'form.portPlaceholder': '22',
  'form.user': 'User',
  'form.userPlaceholder': 'defaults to the current OS user',
  'form.identityFile': 'Key file',
  'form.identityFilePlaceholder': '~/.ssh/id_ed25519',
  'form.identityFileHint': 'Accepts ~/; if the key has a passphrase, fill in "Key passphrase"',
  'form.secretPassword': 'Password',
  'form.secretPassphrase': 'Key passphrase',
  'form.secretHint':
    'Only written to this machine when "Remember" is checked; otherwise valid for this run only',
  'form.secretHintReuse':
    'Only updates the saved secret when "Remember" is checked; leave blank to keep the existing one',
  'form.secretSaved': 'saved on this machine',
  'form.secretSession': 'this run only',
  'form.secretNone': 'not provided',
  'form.rememberSecret': 'Remember the secret (save to this machine)',
  'form.clearSecret': 'Clear the saved secret',
  'form.test': 'Test',
  'form.testing': 'Testing…',
  'form.saving': 'Saving…',
  'form.labelRequired': 'Display name cannot be empty',
  'form.hostRequired': 'Address cannot be empty',
  'form.hostInvalid': 'Invalid address (letters, digits, . _ - and IPv6 colons only; must not start with -)',
  'form.portInvalid': 'Port must be an integer between 1 and 65535',
  'form.userInvalid': 'User may contain letters, digits, . _ - only, and must not start with -',
  'form.keyFileRequired': 'Key file cannot be empty',
  'form.passwordRequired': 'Password cannot be empty (no saved password to reuse)',
  'form.configLoading': 'Reading ~/.ssh/config…',
  'form.configMissing': '{path} does not exist; type an alias directly',
  'form.configHint': 'Read {count} hosts from {path}; you can also type an alias directly',
  'form.configError': 'Failed to read {path}: {detail}',
  // 测试按钮的行内结果（随表单常驻，下一次测试开始时清空）：不走 toast。
  'form.testOk': 'Test passed: node {node}, npm {npm}, dsh {dsh}',
  'form.testOkNoDsh': 'Test passed: node {node}, npm {npm}, dsh not installed',
  'form.testOkAddresses':
    'Test passed: node {node}, npm {npm}, dsh {dsh}; candidate bind addresses: {addresses}',
  'form.testOkNoDshAddresses':
    'Test passed: node {node}, npm {npm}, dsh not installed; candidate bind addresses: {addresses}',
  'form.testFailed': 'Test failed: {detail}',
  'form.testFailedNoReason': 'Test failed (no output)',

  // 访问配置（直连暴露）：绑定地址留空 = 连接时自动探测远端主网卡；访问主机名
  // 用主机名访问时填写（写进实例 --trusted-host）。实例以明文 HTTP 暴露，
  // 凭据保护依赖启动 token 与浏览器 Cookie。
  'form.accessHeading': 'Instance access',
  'form.bindAddress': 'Bind address',
  'form.bindAddressPlaceholder': 'auto-detect a remote NIC address',
  'form.bindAddressHint':
    'Leave empty to auto-detect (the first non-loopback IPv4 on the remote); the instance binds this address over plain HTTP — credentials rely on the startup token and the browser cookie, use only on trusted networks; the remote firewall / cloud security group must allow the instance port',
  'form.bindAddressInvalid': 'Bind address must be an IP literal (IPv4 / IPv6); leave empty to auto-detect',
  'form.accessHost': 'Access host name (optional)',
  'form.accessHostPlaceholder': 'e.g. dev.example.com',
  'form.accessHostHint':
    'Fill in when browsing by host name (added to the instance trusted-host list); leave empty to access via the bind address directly',
  'form.accessHostInvalid':
    'Access host name looks like host.example.com (alphanumeric start, dots and hyphens allowed)',

  'hostPicker.title': 'Choose an SSH host',
  'hostPicker.description': 'From {path}; connection parameters are still resolved by ssh',
  'hostPicker.search': 'Search host alias',
  'hostPicker.loading': 'Reading ssh config…',
  'hostPicker.empty': 'No selectable host aliases',
  'hostPicker.error': 'Failed to read ssh config: {detail}',
  'hostPicker.proxy': 'jump',
  'hostPicker.identity': 'key',

  'secret.title': 'Password required',
  'secret.description':
    'Connection "{label}" ({target}) has no usable password; it will be valid for this run only.',
  'secret.field': 'Password',
  'secret.confirm': 'Use this password',
  'secret.busy': 'Submitting…',

  'kind.skills': 'Skills',
  'kind.mcp': 'MCP',
  'kind.plugins': 'plugins',
  'kind.prompts': 'Global instructions (AGENTS.md)',

  'sync.title': 'Sync to "{label}": {kind}',
  'sync.desc.skills':
    "Picked skills are rewritten whole (their own directory cleared first) through the remote instance's dsh-remote route; remote-only skills are untouched; unpicked ones are untouched and nothing is deleted.",
  'sync.desc.mcp':
    "Picked items are saved through the remote instance's official Connectors as mcp-server-* rows and mounted at once (validation, credentials and concurrency stay official); rows with credential references, OAuth, or form-external fields cannot be synced; unpicked ones are untouched and nothing is deleted.",
  'sync.desc.plugins':
    'Picked items are installed / upgraded on the remote; unpicked ones are untouched and nothing is deleted.',
  'sync.desc.prompts':
    "Picking writes the remote ~/.dsh/AGENTS.md through the remote instance's dsh-remote route; unpicked means untouched and the file is never deleted.",
  'sync.busy': 'Syncing…',
  'sync.selfRestart.title': 'Sync dsh-remote itself',
  'sync.selfRestart.body':
    'The selection includes dsh-remote itself: after installation the remote instance restarts to load the new code; ongoing sessions are interrupted. The local machine is unaffected.',
  'sync.unavailable':
    'The local inventory is unavailable (this host provides no profileContext); sync contents cannot be selected.',
  'sync.loadingInventory': 'Reading the remote inventory and comparing with the local one…',
  'sync.inventoryError':
    'Reading the remote inventory failed ({reason}; restarting an older host may fix it): per-item comparison is unavailable, everything below is shown as "unverifiable"; confirming pushes / overwrites the picked items (add / overwrite only, nothing on the remote is deleted).',
  'sync.unknownReason': 'unknown reason',
  'sync.registryInstallLabel': 'Install method (non-local plugins)',
  'sync.registryInstall.remote': 'Remote npm download',
  'sync.registryInstall.push': 'Local pack & push',
  'sync.empty.skills':
    'No discoverable skills in the two user-level local roots (~/.dsh/skills, ~/.agents/skills).',
  'sync.empty.mcp':
    'No local MCP rows to sync (no mcp-server-* rows of the official row plugin in the two patch layers).',
  'sync.empty.plugins':
    'No local plugins to sync (both patch layers and the bundles activation list are empty).',
  'sync.empty.prompts':
    'No local global instruction file (~/.dsh/AGENTS.md); nothing to sync — create it in the "AGENTS.md" panel first.',
  'sync.summaryCount': '{count} {label}',
  'sync.summarySame': '{count} already identical ({state})',
  'sync.hidden': 'hidden',
  'sync.forceHint': 'pick to force re-push',
  'sync.hideSame': 'Hide identical items ({count})',
  'sync.selectAll': 'Select all',
  'sync.allHidden':
    'Everything is already identical and hidden — turn off "Hide identical items" to view; picked items force re-push on submit.',
  'sync.remoteMcp': 'remote: {summary}',
  'sync.mcp.unsupported.oauth':
    "The row uses OAuth: the grant lives in this machine's credential service and cannot travel — configure it on the remote Connectors tab instead",
  'sync.mcp.unsupported.credential-ref':
    'Row values reference the credential service (${credential:…}): the remote has no such credential, so syncing would break the row',
  'sync.mcp.unsupported.foreign-fields':
    'The row carries fields outside the official form: an official save silently drops them — syncing is blocked to keep them',
  'sync.mcp.unsupported.invalid':
    'The row config does not match the official row schema (serverName / transport / structure or __jsExpr expressions) and cannot map to an official save draft',
  'sync.mcp.inherited':
    'Inherited remote row: not added by the remote profile patch, an official save would refuse it — manage it on the remote instance',
  'sync.mcp.stateOff': 'remote row is switched off',
  'sync.mcp.stateFailed': 'remote row failed to start: {error}',

  'status.same': 'identical',
  'status.skills.diff': 'content differs',
  'status.skills.absent': 'not on remote',
  'status.skills.unknown': 'unverifiable',
  'status.mcp.diff': 'configuration differs',
  'status.mcp.absent': 'not on remote',
  'status.mcp.unknown': 'unverifiable',
  'status.plugins.diff': 'differs from remote version',
  'status.plugins.absent': 'not activated on remote',
  'status.plugins.unknown': 'unverifiable',
  'status.prompts.diff': 'content differs',
  'status.prompts.absent': 'not on remote',
  'status.prompts.unknown': 'unverifiable',

  'plugin.source.profile': 'profile layer',
  'plugin.source.home': 'home layer',
  'plugin.install.local': 'local',
  'plugin.install.registry': 'npm',
  'plugin.remoteActiveUnknown': 'activated on remote (version unknown)',
  'plugin.remoteVersion': 'remote v{version}',
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    'dsh-remote': RemoteKey
  }
}

/** 消息描述子 → 展示文本：key 走词典插值，text 是不翻译的事实原样。 */
export function messageText(message: PanelMessage, t: RemoteT): string {
  return 'key' in message ? t(message.key, message.params) : message.text
}
