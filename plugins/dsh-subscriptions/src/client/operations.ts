import { createBridgeClient, withQuery } from '@dsh-plugins/shared/api'
import { ACCOUNTS_PATH, LOCALE_PATH, USAGE_PATH } from '../accounts/wire'
import type { AccountsDirectoryWire, AuthSequencedEvent } from '../accounts/wire'
import type { ProviderUsage } from '../usage/types'

export interface AccountsOperations {
  /** 账号目录；Host 的账号运行时未就绪时以 runtime.ok=false 返回，不抛错。 */
  directory(): Promise<AccountsDirectoryWire>
  /** 上报界面语言，Host 按它给路由取名；返回 Host 是否因此换名。 */
  reportLanguage(language: string): Promise<{ changed: boolean }>
  startAccount(provider: string): Promise<{ key: string }>
  signIn(key: string): Promise<void>
  signOut(key: string): Promise<void>
  refresh(key: string): Promise<void>
  setHiddenModels(key: string, models: readonly string[], revision: number): Promise<{ revision: number }>
  events(after: number): Promise<{ events: readonly AuthSequencedEvent[]; running: boolean }>
  answer(answer: { value: string } | { declined: true }): Promise<void>
  cancel(): Promise<void>
  usage(key: string, force: boolean): Promise<ProviderUsage>
}

const client = createBridgeClient('x-dsh-subscriptions')

export function createOperations(): AccountsOperations {
  return {
    directory: () => client.request<AccountsDirectoryWire>(withQuery(ACCOUNTS_PATH, {})),
    reportLanguage: (language) =>
      client.request(LOCALE_PATH, { method: 'POST', body: JSON.stringify({ language }) }),
    startAccount: (provider) =>
      client.request(ACCOUNTS_PATH, { method: 'POST', body: JSON.stringify({ provider }) }),
    signIn: (key) =>
      client.request(`${ACCOUNTS_PATH}/sign-in`, { method: 'POST', body: JSON.stringify({ key }) }),
    signOut: (key) =>
      client.request(`${ACCOUNTS_PATH}/sign-out`, { method: 'POST', body: JSON.stringify({ key }) }),
    refresh: (key) =>
      client.request(`${ACCOUNTS_PATH}/refresh`, { method: 'POST', body: JSON.stringify({ key }) }),
    setHiddenModels: (key, models, revision) =>
      client.request(`${ACCOUNTS_PATH}/hidden-models`, {
        method: 'POST',
        body: JSON.stringify({ key, models, revision }),
      }),
    events: (after) => client.request(withQuery(`${ACCOUNTS_PATH}/events`, { after: String(after) })),
    answer: (answer) =>
      client.request(`${ACCOUNTS_PATH}/answer`, {
        method: 'POST',
        body: JSON.stringify('declined' in answer ? { declined: true } : { value: answer.value }),
      }),
    cancel: () => client.request(`${ACCOUNTS_PATH}/cancel`, { method: 'POST', body: '{}' }),
    usage: (key, force) => client.request(withQuery(USAGE_PATH, { key, force: force ? '1' : undefined })),
  }
}
