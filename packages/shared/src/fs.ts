// host 侧文件原语：原子落盘与内容修订号，双保险写用户数据（乐观并发 + tmp+rename）的公共件。
import { createHash, randomBytes } from 'node:crypto'
import { open, rename } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

/** 原子写文本：同目录临时文件（pid + 随机后缀防并发互撞）+ fsync + rename。 */
export async function writeTextAtomic(filename: string, text: string): Promise<void> {
  const temporary = join(
    dirname(filename),
    `.${basename(filename)}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`,
  )
  const handle = await open(temporary, 'w', 0o600)
  try {
    await handle.writeFile(text, { encoding: 'utf8' })
    await handle.sync()
  } finally {
    await handle.close()
  }
  await rename(temporary, filename)
}

/** 内容修订号：sha256 前 16 位十六进制；读取时下发、写入时校验，不符即外部修改。 */
export function contentRevision(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16)
}
