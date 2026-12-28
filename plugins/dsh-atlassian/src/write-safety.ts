import { posix } from 'node:path'
import type { ApprovalPolicy } from '@deepseek-ai/dsh-user-approval'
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

/** 写请求体的序列化上限，防止无界请求。 */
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
 * - 返回可重新用于客户端拼接的 canonical path（含 query），以及完整 URL。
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

/** tools/pre-execute 是否向宿主申请人工审批：策略为 ask 的真实写调用才申请；never（完全权限）直接放行。 */
export function needsHostApproval(toolName: string, args: unknown, policy: ApprovalPolicy = 'ask'): boolean {
  if (policy === 'never') return false
  if (WRITE_TOOLS.has(toolName)) return true
  if (toolName === TOOL_JIRA_REQUEST || toolName === TOOL_CONF_REQUEST) {
    if (typeof args !== 'object' || args === null || Array.isArray(args)) return false
    const record = args as Record<string, unknown>
    return typeof record['method'] === 'string' && record['method'].toUpperCase() !== 'GET'
  }
  return false
}
