// 落盘不经本模块（插件安装与 MCP 同步都写远端官方通道；本模块只服务插件与 MCP 行的层扫描）。
import {
  emptyPatchDoc,
  parsePatchDoc,
  scanPatchDoc,
  type Document,
  type InsertRow,
  type OverrideRow,
} from '@dsh-plugins/shared/patch'

export { emptyPatchDoc, parsePatchDoc }
export type { Document, InsertRow, OverrideRow }

/** 扫描全部 insert 行（序号与文档条目对齐）。 */
export function scanInserts(document: Document): InsertRow[] {
  return scanPatchDoc(document).inserts
}

/** 扫描一个 patch 文档的 insert 行与覆盖行（fold 序：后行整值覆盖前行）。
 *  MCP 行的生效值按行 id 关联覆盖行（config 是整体替换）。 */
export function scanPatchRows(document: Document): { inserts: InsertRow[]; overrides: OverrideRow[] } {
  return scanPatchDoc(document)
}
