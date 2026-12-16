/**
 * systemd 托管远端实例的装配层：单元文件内容与启动/停止/轮询远端命令全部
 * 在本机构建成确定性字符串（单测直接断言文本），执行侧（engine）只吃成品
 * 并解析输出。远端实例由 systemd 用户单元托管——开机自启（enable-linger）、
 * 崩溃自动拉起（Restart=on-failure）、cgroup 级子进程回收，不再有 nohup 裸
 * 进程；远端缺 systemctl / 用户总线 / linger 任一环即显式报错，无回退。
 */

import { shQuote } from './ssh'

/** 远端服务事实（部署段探查产物）：unit 内容的原料。 */
export interface ServicePaths {
  /** 远端用户 home 绝对路径（探查时 $HOME）。 */
  home: string
  /** dsh 可执行文件绝对路径（command -v dsh）。 */
  dshPath: string
  /** 远端登录 shell 的 PATH——unit 的 Environment=PATH= 整体替换用它：systemd
   *  用户管理器的默认 PATH 极简，nvm 的 node、MCP server 的 uv/npx 等裸命令
   *  全靠登录 PATH 解析。每次连接重探重写 unit，内容变化经 cmp 检出后 restart。 */
  path: string
  /** 实例监听端口：本机选定后写进 unit，之后以 unit 为准（见 PREFERRED_PORT）。 */
  port: number
  /** 实例绑定地址（远端具体网卡 IP 字面量；官方 webserver 拒绝通配绑定）。
   *  连接的 access.bindAddress 覆写优先，否则取探查的第一个非回环 IPv4。 */
  host: string
  /** 访问主机名（非空时写进 --trusted-host：Host 栅栏只认绑定 IP、回环与信任
   *  名单——用主机名访问的连接必须带它）。 */
  trustedHost: string | null
}

/** 远端实例的 systemd 用户单元名：一台机器只有一个远端实例，单元名固定。 */
export const UNIT_NAME = 'dsh-web.service'

/** 单元文件路径（~ 形态，远端 shell 内展开）。 */
export const UNIT_PATH = `~/.config/systemd/user/${UNIT_NAME}`

/** 首选的实例端口——就是 dsh web 自己的默认端口：远端 `dsh web` 通常在 3080，
 *  用户手动 curl 调试或自行 ssh -L 时不必先查端口。被占用时按候选表换一个，
 *  选定值写进单元、之后始终以单元为准——端口稳定是「重启不打断浏览器会话」
 *  的前提（`--port 0` 每次启动换端口，Cookie 的 authority 绑定端口，systemd
 *  自动拉起等于把已登录会话全部弄丢）。只在单元里没有可用端口时才探测，
 *  探测本身不碰运行中的实例。 */
export const PREFERRED_PORT = 3080

/** 候选端口表：首选 + 紧随其后的九个，都被占用才退回内核分配的临时端口。 */
export const PORT_CANDIDATES: readonly number[] = Array.from(
  { length: 10 },
  (_, index) => PREFERRED_PORT + index,
)

/** 远端实例日志路径（~ 形态，远端 shell 内展开）。与单元名一样固定——日志
 *  路径若随本地连接 id 变化，同一台机器换个别名连就会改写单元内容并互相
 *  restart。 */
export const UNIT_LOG = '~/.dsh/dsh-remote/web.log'

/** 单元文件内的 % 转义（% 是 systemd specifier 前缀）。 */
function escapeSpec(text: string): string {
  return text.replace(/%/g, '%%')
}

/** 双引号包裹值内的转义（\ 与 " 先于 % 转义）。 */
function escapeQuoted(text: string): string {
  return escapeSpec(text).replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

/** 组装 systemd 用户单元内容。要点：
 *  - Type=exec：start 在 exec() 成功后才返回，MainPID 无竞态（要求 systemd ≥ 240）；
 *  - 登录 PATH 整体注入：dsh 的 `#!/usr/bin/env node` shebang 与 MCP server 的
 *    裸命令（uvx / npx）都按它解析；
 *  - `--host <绑定地址>` + `--port <选定端口>`：绑定地址与端口都是本机写进单元
 *    的事实，不再交给 OS——重启（Restart= / 版本收敛 / 手动 restart）落在同一
 *    地址与端口上，浏览器 Cookie（authority 绑定 host:port）继续有效；
 *  - `--trusted-host <访问主机名>`：仅在连接声明了访问主机名时写入，Host 栅栏
 *    才接受主机名形态的请求；
 *  - ExecStartPre 截断日志：重启（含 Restart= 自动拉起）先清旧就绪行，poll
 *    不会命中死实例的旧 token；停止侧（engine stopInstance）再截一次兜底；
 *  - StandardOutput/StandardError append 到既有日志路径：launch.ts 的就绪行
 *    解析与失败时的日志尾部读取保持不变；
 *  - TimeoutStopSec 有界收尾（MCP server 挨个退），对齐旧实现 10s 等待语义。
 *  Description、日志路径与端口都不含连接 id：单元内容只随机器实况（dsh 路径 /
 *  登录 PATH / 已定端口）变化，同一台机器换别名连不会触发重写与 restart。 */
export function buildUnitContent(paths: ServicePaths): string {
  const logPath = `${paths.home}/.dsh/dsh-remote/web.log`
  const lines = [
    '[Unit]',
    'Description=dsh web instance',
    'After=network-online.target',
    'Wants=network-online.target',
    '',
    '[Service]',
    'Type=exec',
    `Environment="PATH=${escapeQuoted(paths.path)}"`,
    `ExecStart="${escapeQuoted(paths.dshPath)}" --profile web --no-open --host ${paths.host} --port ${paths.port}${
      paths.trustedHost === null ? '' : ` --trusted-host ${paths.trustedHost}`
    }`,
    `ExecStartPre=/bin/sh -c ': > "${escapeQuoted(logPath)}"'`,
    `StandardOutput=append:${escapeSpec(logPath)}`,
    `StandardError=append:${escapeSpec(logPath)}`,
    'Restart=on-failure',
    'RestartSec=5s',
    'TimeoutStopSec=15s',
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ]
  return lines.join('\n')
}

/** 端口探测命令：按候选表逐个在远端 loopback 上试绑，全被占用才让内核分配。
 *  输出 `__PORT__<端口>`。只 bind + close，不监听、不留进程；node 由部署段
 *  保证可用（dsh 自己就是 node 程序）。 */
export function buildPortProbeCommand(candidates: readonly number[] = PORT_CANDIDATES): string {
  const script = [
    'const net=require("net");',
    `const ports=${JSON.stringify(candidates)};`,
    'function bind(p){return new Promise(function(resolve){',
    'const s=net.createServer();',
    's.once("error",function(){resolve(0)});',
    's.listen(p,"127.0.0.1",function(){const got=s.address().port;s.close(function(){resolve(got)})})',
    '})}',
    '(async function(){',
    'for(const p of ports){const got=await bind(p);if(got>0){console.log("__PORT__"+got);return}}',
    'const got=await bind(0);console.log("__PORT__"+got)',
    '})()',
  ].join('')
  return `node -e ${shQuote(script)}`
}

/** 绑定地址探查命令：`hostname -I` 列出远端全部网卡地址（空格分隔，首个惯例是
 *  主网卡），压成单行随部署探查一并返回。输出 `__ADDRS__<空格分隔清单>`；
 *  命令缺失或为空输出空串，由调用方判「没有可绑定地址」。 */
export function buildAddressProbe(): string {
  return `echo __ADDRS__"$(hostname -I 2>/dev/null | tr -d '\\n')"`
}

/** 既有单元里的端口（随部署段探查一并取，不额外建连）：输出 `__UNITPORT__<端口>`。
 *  单元里没有 `--port`（旧版本写的是 `--port 0`）时输出空串，由调用方探测新端口。 */
export function buildUnitPortProbe(): string {
  return `echo __UNITPORT__"$(sed -n 's/.*--port \\([0-9][0-9]*\\).*/\\1/p' ${UNIT_PATH} 2>/dev/null | head -n 1)"`
}

/** systemd 用户总线的前置环境：ssh 非交互会话通常由 pam_systemd 注入
 *  XDG_RUNTIME_DIR，缺失时按 uid 补——`systemctl --user` 找不到运行时目录
 *  会以 "Failed to connect to bus" 失败，而非缺 linger 的可读原因。 */
const BUS_ENV = `export XDG_RUNTIME_DIR="\${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"`

/** 启动命令（stdin = 单元文件内容）：探测 systemd 可用性 → 原子落盘 unit
 *  （内容不变不重写）→ enable-linger 并验证 → 用户总线就绪（daemon-reload
 *  有界重试，覆盖 linger 刚开启管理器未起完的窗口）→ enable + 复用或重启。
 *  失败经标记行输出，engine 按 markedValues 分类报错：
 *  __NOSYSTEMD__ / __LINGERFAIL__<err> / __NOBUS__<err> / __STARTFAIL__<status>；
 *  成功输出 `reuse:<pid>`（unit 未变且已 active）或 `start:<pid>`。 */
export function buildLaunchCommand(): string {
  const unitPath = `~/.config/systemd/user/${UNIT_NAME}`
  const tmp = `${unitPath}.tmp-dsh-remote`
  return [
    `${BUS_ENV};`,
    `command -v systemctl >/dev/null 2>&1 || { echo __NOSYSTEMD__; exit 0; };`,
    `command -v loginctl >/dev/null 2>&1 || { echo __NOSYSTEMD__; exit 0; };`,
    `mkdir -p ~/.config/systemd/user ~/.dsh/dsh-remote;`,
    `cat > ${tmp};`,
    `if cmp -s ${tmp} ${unitPath}; then rm -f ${tmp}; else mv -f ${tmp} ${unitPath}; changed=1; fi;`,
    `lingerErr=$(loginctl enable-linger 2>&1) || true;`,
    `lingerState=$(loginctl show-user "$(id -u)" -p Linger --value 2>/dev/null || loginctl show-user "$(id -u)" -p Linger 2>/dev/null);`,
    `case "$lingerState" in *yes*) ;; *) echo __LINGERFAIL__"$lingerErr"; exit 0;; esac;`,
    `i=0; until systemctl --user daemon-reload >/dev/null 2>&1; do i=$((i+1)); if [ "$i" -ge 10 ]; then echo __NOBUS__"$(systemctl --user daemon-reload 2>&1)"; exit 0; fi; sleep 1; done;`,
    `systemctl --user enable ${UNIT_NAME} >/dev/null 2>&1 || true;`,
    `if [ "$changed" != 1 ] && [ "$(systemctl --user is-active ${UNIT_NAME} 2>/dev/null)" = active ]; then echo "reuse:$(systemctl --user show -p MainPID --value ${UNIT_NAME} 2>/dev/null)"; exit 0; fi;`,
    `systemctl --user reset-failed ${UNIT_NAME} >/dev/null 2>&1 || true;`,
    `if ! systemctl --user restart ${UNIT_NAME} >/dev/null 2>&1; then echo __STARTFAIL__"$(systemctl --user status ${UNIT_NAME} 2>&1 | tail -n 12)"; exit 1; fi;`,
    `echo "start:$(systemctl --user show -p MainPID --value ${UNIT_NAME} 2>/dev/null)"`,
  ].join(' ')
}

/** 停止命令：systemd 按单元（cgroup）杀整组进程，无 pid 身份核验的必要；
 *  失败带 status 尾部便于定位。收尾截断日志——旧就绪行不清，下次 poll 会
 *  秒命中死实例的旧 token。 */
export function buildStopCommand(): string {
  return [
    `${BUS_ENV};`,
    `command -v systemctl >/dev/null 2>&1 || { echo __NOSYSTEMD__; exit 0; };`,
    `systemctl --user stop ${UNIT_NAME};`,
    `rc=$?;`,
    `if [ "$rc" -ne 0 ]; then echo __STOPFAIL__"$(systemctl --user status ${UNIT_NAME} 2>&1 | tail -n 12)"; exit "$rc"; fi;`,
    `: > ${UNIT_LOG} 2>/dev/null || true`,
  ].join(' ')
}

/** 就绪轮询命令：远端有界循环 grep 就绪行（只认 `dsh web: http` 的 URL 行——
 *  非回环绑定会先打一条同前缀的明文监听警告，不能让它顶替就绪行），命中时
 *  同一连接附带 systemd 的 MainPID（输出 `__PID__<值>`）。 */
export function buildPollCommand(maxAttempts: number, intervalSeconds: number): string {
  return [
    `${BUS_ENV};`,
    `for i in $(seq 1 ${maxAttempts}); do`,
    `line=$(grep -m1 '^dsh web: http' ${UNIT_LOG} 2>/dev/null) && { echo "$line";`,
    `echo __PID__"$(systemctl --user show -p MainPID --value ${UNIT_NAME} 2>/dev/null || true)"; exit 0; };`,
    `sleep ${intervalSeconds};`,
    'done;',
    'exit 1',
  ].join(' ')
}

/** 存活核实命令：本地心跳（经隧道 HTTP）判死之后的一次性分类——systemd 认为
 *  单元处于什么状态、重启过几次、日志尾部说了什么。输出标记行 `__ACTIVE__` /
 *  `__SUB__` / `__RESTARTS__` / `__LOG__`（日志多行压平成 `|` 分隔，单行协议不
 *  破坏标记解析）。**只读**：不 start、不 restart——要不要收敛由 engine 决定。 */
export function buildHealthCommand(): string {
  return [
    `${BUS_ENV};`,
    `command -v systemctl >/dev/null 2>&1 || { echo __NOSYSTEMD__; exit 0; };`,
    `echo __ACTIVE__"$(systemctl --user show -p ActiveState --value ${UNIT_NAME} 2>&1 | tr -d '\\n')"`,
    `echo __SUB__"$(systemctl --user show -p SubState --value ${UNIT_NAME} 2>&1 | tr -d '\\n')"`,
    `echo __RESTARTS__"$(systemctl --user show -p NRestarts --value ${UNIT_NAME} 2>&1 | tr -d '\\n')"`,
    `echo __LOG__"$(tail -n 6 ${UNIT_LOG} 2>/dev/null | tr '\\n' '|')"`,
  ].join(' ')
}
