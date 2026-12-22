// 本机已装 dsh 运行时版本的探测。
//
// 不能从本插件 import('@deepseek-ai/dsh-app-boot') 取版本：workspace link 安装的
// 插件带有自己的 node_modules，Node 会先解析到 catalog 在 devDependencies 里
// 钉住的旧副本（宿主 0.3.0-rc.4 时实测解析成 0.3.0-rc.2）；getDshRuntimeVersion
// 读的是它自己那份 package.json，于是部署目标与漂移基准全错。
// 这里改从宿主入口解析宿主实际加载的 app-boot 包，再读它的 package.json。
import { readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const APP_BOOT_PACKAGE = '@deepseek-ai/dsh-app-boot'

/** 宿主入口的真实路径。pnpm 全局安装的入口位于顶层符号链接目录，那里只暴露
 *  直接依赖；宿主自己按默认的 realpath 语义加载模块，能从包真实位置解析到
 *  同级符号链接里的 app-boot，版本探测也必须跟着宿主走。 */
function resolveHostEntry(hostEntry: string): string {
  try {
    return realpathSync(hostEntry)
  } catch {
    // 入口是 asar 内虚拟路径等无法 realpath 的形态：仍按原路径尝试解析。
    return hostEntry
  }
}

/** 宿主入口所解析到的 app-boot 包目录；解析或找到包清单前失败为 null。 */
function resolveAppBootDir(hostEntry: string): string | null {
  let resolved: string
  try {
    resolved = createRequire(resolveHostEntry(hostEntry)).resolve(APP_BOOT_PACKAGE)
  } catch {
    return null
  }
  let dir = dirname(resolved)
  for (;;) {
    try {
      const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
        name?: unknown
      }
      if (manifest.name === APP_BOOT_PACKAGE) return dir
    } catch {
      // 这一层没有可读清单：继续向上找包根。
    }
    const parent = dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

/**
 * 读宿主实际运行的 dsh 版本（宿主入口处的 app-boot 包版本，每次调用现读）。
 * 探测不到返回 null——调用方按「本机版本未知」显式中止，绝不拿插件自己的
 * devDependency 版本或 npm latest 充当目标。
 * @param hostEntry 宿主入口文件（Node 的 process.argv[1]）。
 */
export function readHostDshVersion(hostEntry: string | undefined): string | null {
  if (typeof hostEntry !== 'string' || hostEntry.length === 0) return null
  const dir = resolveAppBootDir(hostEntry)
  if (dir === null) return null
  try {
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
      version?: unknown
    }
    return typeof manifest.version === 'string' && manifest.version.length > 0 ? manifest.version : null
  } catch {
    return null
  }
}
