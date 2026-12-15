/**
 * 智谱账号的 web provider 注册表：每个国内（bigmodel family）智谱账号一对
 * 「联网搜索 / 网页阅读」provider。对账时机由账号运行时驱动（账号集合变化、
 * 界面语言变化），注册随账号生灭；下拉标题带账号标识（登录用户名优先）。
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-web'
import { errMsg } from '@dsh-plugins/shared'
import { routeDisplayName } from '../accounts/keys'
import type { UiLanguage } from '../accounts/names'
import { ZhipuAccountFetchProvider, ZhipuAccountSearchProvider } from './providers'
import { createZhipuReader } from './reader'
import { createZhipuSearch } from './search'
import { zhipuFetchId, zhipuSearchId, FETCH_PROVIDER_TITLES, SEARCH_PROVIDER_TITLES } from './shared'

/** 参与对账的一个账号：路由键 + 下拉标题括号里的账号标识。 */
export interface ZhipuWebTarget {
  key: string
  suffix: string | undefined
}

interface Titles {
  searchTitle: string
  fetchTitle: string
}

interface Registration extends Titles {
  disposeSearch: () => void
  disposeFetch: () => void
}

/** 标题基名按界面语言取一：注册那一刻定死单个字符串（seam 无多语言路径）。 */
function titleOf(language: UiLanguage, titles: { zh: string; en: string }): string {
  return language === 'zh' ? titles.zh : titles.en
}

export class ZhipuWebRegistry {
  private readonly held = new Map<string, Registration>()

  constructor(
    private readonly web: Context['web'],
    private readonly language: () => UiLanguage,
    /** 账号凭据（PAT）解析：由账号运行时供给，复用模型路由的缓存与签发链。 */
    private readonly resolveToken: (key: string) => Promise<string>,
    private readonly onWarn: (message: string) => void,
  ) {}

  /** 对账：新增账号注册一对、退出账号注销、显示名变化的注销重注册（注册顺序随之变化）。 */
  reconcile(targets: readonly ZhipuWebTarget[]): void {
    const wanted = new Map<string, Titles>()
    for (const { key, suffix } of targets) {
      wanted.set(key, {
        searchTitle: routeDisplayName(titleOf(this.language(), SEARCH_PROVIDER_TITLES), suffix),
        fetchTitle: routeDisplayName(titleOf(this.language(), FETCH_PROVIDER_TITLES), suffix),
      })
    }
    for (const [key, titles] of wanted) {
      const current = this.held.get(key)
      if (current?.searchTitle === titles.searchTitle && current?.fetchTitle === titles.fetchTitle) continue
      this.release(key)
      try {
        this.held.set(key, this.register(key, titles))
      } catch (error) {
        this.onWarn(`dsh-subscriptions: web provider registration for "${key}" failed: ${errMsg(error)}`)
      }
    }
    for (const key of [...this.held.keys()]) if (!wanted.has(key)) this.release(key)
  }

  dispose(): void {
    for (const key of [...this.held.keys()]) this.release(key)
  }

  private register(key: string, titles: Titles): Registration {
    const search = createZhipuSearch(() => this.resolveToken(key))
    const read = createZhipuReader(() => this.resolveToken(key))
    const disposeSearch = this.web.registerSearchProvider(
      new ZhipuAccountSearchProvider(zhipuSearchId(key), titles.searchTitle, search),
    )
    try {
      const disposeFetch = this.web.registerFetchProvider(
        new ZhipuAccountFetchProvider(zhipuFetchId(key), titles.fetchTitle, read),
      )
      return { disposeSearch, disposeFetch, ...titles }
    } catch (error) {
      disposeSearch()
      throw error
    }
  }

  private release(key: string): void {
    const current = this.held.get(key)
    if (current === undefined) return
    this.held.delete(key)
    current.disposeSearch()
    current.disposeFetch()
  }
}
