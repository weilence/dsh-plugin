import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import { HttpError } from '@dsh-plugins/shared/http'
import type { ProductSite, SiteDraft } from './shared'
import {
  TOOL_CONF_REQUEST,
  TOOL_JIRA_ADD_COMMENT,
  TOOL_JIRA_REQUEST,
  TOOL_JIRA_TRANSITION_ISSUE,
  TOOL_JIRA_UPDATE_ISSUE,
} from './shared'

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

/** 写请求体的序列化上限：预览要完整展示精确请求，同时又不能让产物无界。 */
export const MAX_REQUEST_BODY_BYTES = 64 * 1024

const WRITE_TOOLS = new Set([TOOL_JIRA_ADD_COMMENT, TOOL_JIRA_TRANSITION_ISSUE, TOOL_JIRA_UPDATE_ISSUE])

/** 站点写开关的单一判定点；所有写入口先过这里。 */
export function assertWritesEnabled(site: SiteDraft): void {
  if (site.allowWrites !== true) {
    throw new HttpError(
      403,
      `站点「${site.name}」未开启写操作：请在插件详情页编辑站点并勾选「允许写操作」后再试`,
    )
  }
}

/** 写请求必须带 JSON 体且大小有界；返回实际字节数供调用方留白。 */
export function assertRequestBodyBounded(body: unknown): void {
  if (body === undefined) return
  let serialized: string | undefined
  try {
    serialized = JSON.stringify(body)
  } catch (error) {
    throw new HttpError(400, `请求体不是合法 JSON：${String(error)}`)
  }
  if (serialized === undefined) throw new HttpError(400, '请求体不是合法 JSON')
  const bytes = Buffer.byteLength(serialized, 'utf8')
  if (bytes > MAX_REQUEST_BODY_BYTES) {
    throw new HttpError(
      413,
      `请求体 ${bytes} 字节，超过单次写请求上限 ${MAX_REQUEST_BODY_BYTES} 字节；请拆分或缩短内容`,
    )
  }
}

/**
 * 把调用方给的 path 收敛到产品根地址之下：
 * - 只接受以 / 开头的同源路径，拒绝绝对 URL、协议相对 URL 与反斜杠；
 * - URL 归一化后再核对 origin 与 base path（Server 可能是 /jira 这类上下文路径）；
 * - 返回可重新用于客户端拼接的 canonical path（含 query），以及完整 URL 供预览。
 */
export function normalizeApiPath(site: ProductSite, rawPath: string): { path: string; url: string } {
  const value = rawPath.trim()
  if (value === '') throw new HttpError(400, 'path 不能为空')
  if (!value.startsWith('/') || value.startsWith('//')) {
    throw new HttpError(400, 'path 必须是以 / 开头的相对路径（不接受绝对 URL）')
  }
  if (/[\\#\s\u0000-\u001f\u007f]/.test(value)) {
    throw new HttpError(400, 'path 不允许包含反斜杠、片段（#）或空白字符')
  }
  if (value.length > 2048) throw new HttpError(400, 'path 过长（最多 2048 字符）')

  const baseUrl = site.url.replace(/\/+$/, '')
  const base = new URL(baseUrl)
  const target = new URL(`${baseUrl}${value}`)
  if (target.origin !== base.origin) {
    throw new HttpError(400, 'path 必须留在已配置站点的同源地址内')
  }
  const basePath = base.pathname.replace(/\/+$/, '')
  if (basePath !== '' && target.pathname !== basePath && !target.pathname.startsWith(`${basePath}/`)) {
    throw new HttpError(400, `path 必须留在已配置站点的 base path（${basePath}）内`)
  }
  // 某些 Server 会在路由前解码 %2e%2e / %2f；用解码后的路径再确认不会逃出 base path。
  let decodedBase: string
  let decodedTarget: string
  try {
    decodedBase = posix.normalize(decodeURIComponent(base.pathname)).replace(/\/+$/, '')
    decodedTarget = posix.normalize(decodeURIComponent(target.pathname))
  } catch {
    throw new HttpError(400, 'path 的百分号编码无法解码')
  }
  if (decodedBase !== '' && decodedTarget !== decodedBase && !decodedTarget.startsWith(`${decodedBase}/`)) {
    throw new HttpError(400, `path 解码后必须仍留在已配置站点的 base path（${decodedBase}）内`)
  }
  const relative = basePath === '' ? target.pathname : target.pathname.slice(basePath.length) || '/'
  return { path: `${relative}${target.search}`, url: target.toString() }
}

/** 稳定序列化：对象键排序，供预览摘要与校验使用；数组顺序保持。 */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(',')}]`
  const record = value as Record<string, unknown>
  const entries = Object.keys(record)
    .sort()
    .filter((key) => record[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
  return `{${entries.join(',')}}`
}

export interface PreviewInput {
  product: 'jira' | 'confluence'
  site: ProductSite
  method: HttpMethod
  /** normalizeApiPath 归一化后的相对 path（含 query）。 */
  path: string
  body?: unknown
}

/**
 * 预览摘要绑定完整目标（站点名 + baseUrl + method + path + body）。
 * 它证明「执行的是预览过的同一请求」，不代替宿主审批。
 */
export function confirmationOf(input: PreviewInput): string {
  const digest = createHash('sha256')
    .update(
      stableStringify({
        product: input.product,
        site: input.site.name,
        baseUrl: input.site.url.replace(/\/+$/, ''),
        method: input.method,
        path: input.path,
        body: input.body,
      }),
    )
    .digest('hex')
  return digest
}

export function assertConfirmation(input: PreviewInput, confirmation: string | undefined): string {
  const expected = confirmationOf(input)
  if (confirmation === undefined || confirmation === '') {
    throw new HttpError(400, '写操作需要先以 dryRun: true 预览，再把返回的 confirmation 原样传入执行')
  }
  if (confirmation !== expected) {
    throw new HttpError(409, 'confirmation 与当前请求不匹配：请求可能在预览后发生变化，请重新 dryRun 预览')
  }
  return expected
}

/** 宿主 tools/pre-execute 只对「已带 confirmation 的真实写调用」弹审批；预览不弹。 */
export function needsHostApproval(toolName: string, args: unknown): boolean {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return false
  const record = args as Record<string, unknown>
  if (record['dryRun'] === true) return false
  if (typeof record['confirm'] !== 'string' || record['confirm'] === '') return false
  if (WRITE_TOOLS.has(toolName)) return true
  if (toolName === TOOL_JIRA_REQUEST || toolName === TOOL_CONF_REQUEST) {
    return typeof record['method'] === 'string' && record['method'].toUpperCase() !== 'GET'
  }
  return false
}
