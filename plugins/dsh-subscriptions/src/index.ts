import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-authorization'
import { credentialKeyId, credentialKeyScope } from '@deepseek-ai/dsh-credentials'
import type { CredentialKey } from '@deepseek-ai/dsh-credentials'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-web'
import { errMsg } from '@dsh-plugins/shared'
import { HttpError } from '@dsh-plugins/shared/http'
import { registerAccountRoutes } from './accounts/bridge'
import { InstallationIdStore } from './accounts/device-id'
import { HiddenModelsStore, subscriptionsDomain } from './accounts/hidden-models'
import { RECORD_SCOPE } from './accounts/keys'
import type { UiLanguage } from './accounts/names'
import { loadPiAi } from './accounts/pi-ai'
import { AccountRuntime, accountProvidersOf } from './accounts/runtime'
import { parseCatalogWire } from './catalog/parse'
import type { ModelsDevCatalog } from './catalog/types'
import { CatalogMirror } from './mirror'
import { createUsageService } from './usage'
import type { ProviderUsage } from './usage/types'

export const inject: string[] = ['webServer', 'web']

/** models.dev 镜像按 ETag 只解析一次；镜像未就绪或解析失败返回 null，清单层暂用 pi-ai 内置目录。 */
function modelsDevReader(mirror: CatalogMirror, onWarn: (message: string) => void) {
  let etag: string | undefined
  let catalog: ModelsDevCatalog | null = null
  return () => {
    const snapshot = mirror.snapshot()
    if (snapshot.body === null || snapshot.etag === null) return null
    if (snapshot.etag !== etag) {
      etag = snapshot.etag
      try {
        catalog = parseCatalogWire(JSON.parse(snapshot.body.toString('utf8')))
      } catch (error) {
        catalog = null
        onWarn(`models.dev snapshot unparsable: ${errMsg(error)}`)
      }
    }
    return catalog
  }
}

function apply(ctx: Context) {
  // 账号运行时依赖 llm / credentials / authorization / storageDomain；任一缺席时接口给出原因，面板只显示不可用。
  let runtime: () => Promise<AccountRuntime> = () =>
    Promise.reject(
      new HttpError(503, '宿主缺少 llm / credentials / authorization / storageDomain 服务，账号运行时未启动'),
    )
  let readUsage: (key: string, force: boolean) => Promise<ProviderUsage> = () =>
    Promise.reject(new HttpError(503, '账号运行时尚未就绪'))
  let onRecordUpdated: (key: string) => void = () => {}
  // 模型选择器里的路由名在注册那一刻定死：界面语言由 client 上报，运行时就绪前的上报留到构造时生效。
  let language: UiLanguage = 'en'

  const mirror = new CatalogMirror({
    cacheDir: dshHomePath('cache', 'dsh-subscriptions'),
    // 快照晚于账号注册到达时，已建的清单还停在 pi-ai 内置目录：快照一变就按它重建。
    onChange: () =>
      void runtime().then(
        (instance) => instance.reloadListings(),
        () => {},
      ),
    onInfo: (message) => ctx.logger?.info?.(`dsh-subscriptions: ${message}`),
    onWarn: (message) => ctx.logger?.warn?.(`dsh-subscriptions: ${message}`),
  })

  void mirror.loadPersisted().finally(() => mirror.start())
  ctx.effect(() => () => mirror.stop(), 'dsh-subscriptions: stop models.dev catalog mirror')

  ctx.effect(
    () =>
      registerAccountRoutes(
        ctx,
        () => runtime(),
        (key, force) => readUsage(key, force),
        (next) => {
          if (next === language) return false
          language = next
          void runtime().then(
            (instance) => instance.setLanguage(next),
            () => {},
          )
          return true
        },
      ),
    'dsh-subscriptions: accounts bridge',
  )

  ctx.inject(['llm', 'credentials', 'authorization', 'storageDomain'], (scoped) => {
    const ready = (async () => {
      const piAi = await loadPiAi()
      const domain = await scoped.storageDomain.open(subscriptionsDomain)
      try {
        const deviceId = await new InstallationIdStore(domain.table('installation_id')).get()
        return new AccountRuntime({
          ctx: scoped,
          piAi,
          providers: accountProvidersOf(piAi.builtinProviders()),
          deviceId,
          modelsDev: modelsDevReader(mirror, (message) =>
            scoped.logger.warn(`dsh-subscriptions: ${message}`),
          ),
          modelsDevError: () => mirror.snapshot().lastError ?? undefined,
          language,
          web: scoped.web,
          hiddenModels: new HiddenModelsStore(domain.table('hidden_models'), () => domain.close()),
        })
      } catch (error) {
        await domain.close()
        throw error
      }
    })()
    runtime = () => ready
    ctx.effect(
      () => () =>
        ready.then(
          (instance) => instance.dispose(),
          () => {},
        ),
      'dsh-subscriptions: account runtime',
    )
    scoped.on('credentials/record-updated', (key: CredentialKey) => {
      if (credentialKeyScope(key) !== RECORD_SCOPE) return
      onRecordUpdated(credentialKeyId(key))
    })
    // 路由注册本身也发该事件，延后到本次提交结束后再重试冲突账号。
    scoped.on('llm/adapters-updated', () => {
      queueMicrotask(
        () =>
          void ready.then(
            (instance) => instance.retryConflicts(),
            () => {},
          ),
      )
    })
    void ready.then(
      (instance) => {
        const usage = createUsageService(instance, {
          onWarn: (message) => scoped.logger.warn(`dsh-subscriptions: ${message}`),
        })
        readUsage = (key, force) => usage.read(key, force)
        onRecordUpdated = (key) => {
          usage.invalidate(key)
          void instance.sync()
        }
        return instance.sync()
      },
      (error: unknown) =>
        scoped.logger.warn(`dsh-subscriptions: account runtime failed to start: ${errMsg(error)}`),
    )
  })
}

export { apply }
