import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import { errMsg } from '@dsh-plugins/shared'
import { HttpError, isExpectedHost, isTrustedFetch, readJsonBody, writeJson } from '@dsh-plugins/shared/http'
import { uiLanguageOf } from './names'
import type { UiLanguage } from './names'
import type { AccountRuntime } from './runtime'
import { ACCOUNTS_PATH, LOCALE_PATH, USAGE_PATH } from './wire'
import type { ProviderUsage } from '../usage/types'

type Handler = (req: IncomingMessage, res: ServerResponse) => Promise<void>
type Route = { kind: 'exact'; path: string; handler: Handler }
type RuntimeGetter = () => Promise<AccountRuntime>
type UsageReader = (key: string, force: boolean) => Promise<ProviderUsage>

/** 记下界面语言并转交运行时；返回它是否较此前不同。 */
type LanguageSetter = (language: UiLanguage) => boolean

function guard(req: IncomingMessage, host: string, method: 'GET' | 'POST', res: ServerResponse): boolean {
  if (!isExpectedHost(req, host) || req.method !== method || (method === 'POST' && !isTrustedFetch(req))) {
    writeJson(res, 403, { error: 'forbidden' })
    return false
  }
  return true
}

function keyOf(body: Record<string, unknown>): string {
  const key = body['key']
  if (typeof key !== 'string' || key.length === 0) throw new HttpError(400, '缺少 key')
  return key
}

const LANGUAGE_TAG = /^[a-z]{2,3}(-[a-z0-9]{1,8})*$/i

function languageOf(body: Record<string, unknown>): UiLanguage {
  const language = body['language']
  if (typeof language !== 'string' || !LANGUAGE_TAG.test(language)) {
    throw new HttpError(400, 'language 必须是语言标签（如 zh、en）')
  }
  return uiLanguageOf(language)
}

async function handle(res: ServerResponse, run: () => unknown | Promise<unknown>, status = 200) {
  try {
    writeJson(res, status, (await run()) as object)
  } catch (error) {
    writeJson(res, error instanceof HttpError ? error.status : 500, { error: errMsg(error) })
  }
}

/** 账号面板的同源 HTTP 面；runtime 在宿主服务齐备后才就绪，未就绪时各接口给出原因。 */
export function registerAccountRoutes(
  ctx: Pick<Context, 'webServer'>,
  runtime: RuntimeGetter,
  usage: UsageReader,
  setLanguage: LanguageSetter,
): () => void {
  const host = ctx.webServer.host
  const routes: Route[] = [
    {
      kind: 'exact',
      path: ACCOUNTS_PATH,
      handler: async (req, res) => {
        if (req.method === 'GET') {
          if (!guard(req, host, 'GET', res)) return
          await handle(res, async () => (await runtime()).directory())
          return
        }
        if (!guard(req, host, 'POST', res)) return
        await handle(res, async () => {
          const body = await readJsonBody(req)
          const provider = body['provider']
          if (typeof provider !== 'string' || provider.length === 0) throw new HttpError(400, '缺少 provider')
          return { key: (await runtime()).startAccount(provider) }
        })
      },
    },
    {
      kind: 'exact',
      path: `${ACCOUNTS_PATH}/sign-in`,
      handler: async (req, res) => {
        if (!guard(req, host, 'POST', res)) return
        await handle(res, async () => {
          const key = keyOf(await readJsonBody(req))
          const instance = await runtime()
          instance.signIn(key)
          return { ok: true }
        })
      },
    },
    {
      kind: 'exact',
      path: `${ACCOUNTS_PATH}/sign-out`,
      handler: async (req, res) => {
        if (!guard(req, host, 'POST', res)) return
        await handle(res, async () => {
          const key = keyOf(await readJsonBody(req))
          await (await runtime()).signOut(key)
          return { ok: true }
        })
      },
    },
    {
      kind: 'exact',
      path: `${ACCOUNTS_PATH}/refresh`,
      handler: async (req, res) => {
        if (!guard(req, host, 'POST', res)) return
        await handle(res, async () => {
          const key = keyOf(await readJsonBody(req))
          await (await runtime()).refreshListing(key)
          return { ok: true }
        })
      },
    },
    {
      kind: 'exact',
      path: `${ACCOUNTS_PATH}/hidden-models`,
      handler: async (req, res) => {
        if (!guard(req, host, 'POST', res)) return
        await handle(res, async () => {
          const body = await readJsonBody(req)
          const key = keyOf(body)
          const models = body['models']
          if (
            !Array.isArray(models) ||
            !models.every((item) => typeof item === 'string' && item.length > 0)
          ) {
            throw new HttpError(400, 'models 必须是非空模型 id 的数组')
          }
          const revision = body['revision']
          if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) {
            throw new HttpError(400, 'revision 必须是非负整数')
          }
          return { revision: await (await runtime()).setHiddenModels(key, models, revision) }
        })
      },
    },
    {
      kind: 'exact',
      path: `${ACCOUNTS_PATH}/events`,
      handler: async (req, res) => {
        if (!guard(req, host, 'GET', res)) return
        await handle(res, async () => {
          const url = new URL(req.url ?? '/', 'http://localhost')
          const after = Number(url.searchParams.get('after') ?? '0')
          return (await runtime()).eventsAfter(Number.isSafeInteger(after) && after >= 0 ? after : 0)
        })
      },
    },
    {
      kind: 'exact',
      path: `${ACCOUNTS_PATH}/answer`,
      handler: async (req, res) => {
        if (!guard(req, host, 'POST', res)) return
        await handle(res, async () => {
          const body = await readJsonBody(req)
          // 空字符串是合法应答（copilot 的「Enterprise URL，空 = github.com」），只有缺 value 字段才算请求形状错误。
          const answer =
            body['declined'] === true
              ? { declined: true as const }
              : typeof body['value'] === 'string'
                ? { value: body['value'] }
                : undefined
          if (answer === undefined) throw new HttpError(400, '应答必须是 { value } 或 { declined: true }')
          if (!(await runtime()).answer(answer)) throw new HttpError(409, '当前没有待应答的登录问题')
          return { ok: true }
        })
      },
    },
    {
      kind: 'exact',
      path: `${ACCOUNTS_PATH}/cancel`,
      handler: async (req, res) => {
        if (!guard(req, host, 'POST', res)) return
        await handle(res, async () => {
          await readJsonBody(req)
          const ready = await runtime()
          ready.cancel()
          return { ok: true }
        })
      },
    },
    {
      kind: 'exact',
      path: USAGE_PATH,
      handler: async (req, res) => {
        if (!guard(req, host, 'GET', res)) return
        await handle(res, async () => {
          const url = new URL(req.url ?? '/', 'http://localhost')
          const key = url.searchParams.get('key') ?? ''
          if (!key) throw new HttpError(400, '缺少 key')
          return usage(key, url.searchParams.get('force') === '1')
        })
      },
    },
    {
      kind: 'exact',
      path: LOCALE_PATH,
      handler: async (req, res) => {
        if (!guard(req, host, 'POST', res)) return
        await handle(res, async () => ({
          ok: true,
          changed: setLanguage(languageOf(await readJsonBody(req))),
        }))
      },
    },
  ]
  const disposers = routes.map((route) => ctx.webServer.register(route))
  return () => disposers.forEach((dispose) => dispose())
}
