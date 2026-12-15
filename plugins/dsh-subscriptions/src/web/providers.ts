/**
 * 注册进 `ctx.web` 的按账号 provider：每个国内智谱账号一对「联网搜索 / 网页阅读」。
 * 核心已返回 web 服务同构类型，本层只做接口适配，不做任何线协议转译。
 */
import type {
  WebFetchProvider,
  WebFetchRequest,
  WebFetchResult,
  WebSearchProvider,
  WebSearchRequest,
  WebSearchResult,
} from '@deepseek-ai/dsh-web'
import type { ZhipuReader } from './reader'
import type { ZhipuSearch } from './search'
import { FETCH_PROVIDER_DESCRIPTION, SEARCH_PROVIDER_DESCRIPTION } from './shared'

/**
 * provider 只在账号记录在册时注册（registry 随账号集合生灭），凭据（PAT）由
 * 账号运行时按需签发——available 恒真；ready 缺省即就绪，签发失败在调用时明确报错。
 */
export class ZhipuAccountSearchProvider implements WebSearchProvider {
  readonly description = SEARCH_PROVIDER_DESCRIPTION

  constructor(
    readonly id: string,
    readonly title: string,
    private readonly searchCore: ZhipuSearch,
  ) {}

  available(): boolean {
    return true
  }

  search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    // maxResults 由 web 服务统一截断：智谱侧无对应入参。
    return this.searchCore(request.query, signal)
  }
}

export class ZhipuAccountFetchProvider implements WebFetchProvider {
  readonly description = FETCH_PROVIDER_DESCRIPTION

  constructor(
    readonly id: string,
    readonly title: string,
    private readonly read: ZhipuReader,
  ) {}

  available(): boolean {
    return true
  }

  async fetch(request: WebFetchRequest, signal?: AbortSignal): Promise<WebFetchResult> {
    // webReader 不报告目标页状态码与最终 URL：成功即目标页取回（口径对齐官方 Fetch API provider）。
    const content = await this.read(request.url, signal)
    return { url: request.url, statusCode: 200, body: { kind: 'text', content }, truncated: false }
  }
}
