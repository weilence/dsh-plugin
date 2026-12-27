import { mkdtemp, mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { zstdCompress } from 'node:zlib'
import type { Context } from '@deepseek-ai/cordis'
import { SessionAlreadyOwnedError } from '@deepseek-ai/dsh-session-persistence'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { migrateSession } from '../src/move'
import { migratePreset } from '../src/preset'
import { encodeIdSegment, encodeProjectKey, readSessionArtifactFile } from '../src/surgery'

const compress = promisify(zstdCompress)

interface WorkspaceFake {
  id: string
  defaultEnvironmentId: string
  sessionIds: string[]
  attachSession: ReturnType<typeof vi.fn>
  detachSession: ReturnType<typeof vi.fn>
}

interface Fixture {
  ctx: Context
  stored: Map<string, { header: Record<string, unknown>; formatStatus?: 'current' | 'migration-required' }>
  live: Set<string>
  activity: Map<string, unknown[]>
  workspaces: WorkspaceFake[]
  environmentPaths: Map<string, string[]>
  registry: {
    get: ReturnType<typeof vi.fn>
    list: () => WorkspaceFake[]
    environments: {
      mainDirectory: (environmentId: string) => string
      require: (environmentId: string) => {
        id: string
        resources: { kind: 'dir'; path: string }[]
      }
    }
  }
}

function headerOf(id: string, cwd: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: 'session',
    version: 4,
    id,
    createdAt: 1,
    isSeeded: false,
    delegationDepth: 0,
    cwd,
    ...extra,
  }
}

function eventLine(type: string, data: Record<string, unknown>, seq: number): string {
  return JSON.stringify({ type, seq, time: 1000 + seq, data })
}

const exists = async (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return false
      throw error
    },
  )

/** 假宿主：stat/list 只报磁盘上真实存在的工件，工作区账本按 0.4 的互斥归属与默认环境规则建模。 */
function makeFixture(): Fixture {
  const stored = new Map<
    string,
    { header: Record<string, unknown>; formatStatus?: 'current' | 'migration-required' }
  >()
  const live = new Set<string>()
  const activity = new Map<string, unknown[]>()
  const workspaces: WorkspaceFake[] = []
  const environmentPaths = new Map<string, string[]>()
  const registry: Fixture['registry'] = {
    get: vi.fn((id: string) => workspaces.find((entity) => entity.id === id)),
    list: () => workspaces,
    environments: {
      mainDirectory: (environmentId: string) => {
        const paths = environmentPaths.get(environmentId)
        if (paths === undefined || paths.length === 0)
          throw new Error(`unknown environment: ${environmentId}`)
        return paths[0]!
      },
      require: (environmentId: string) => {
        const paths = environmentPaths.get(environmentId)
        if (paths === undefined) throw new Error(`unknown environment: ${environmentId}`)
        return {
          id: environmentId,
          resources: paths.map((path) => ({ kind: 'dir' as const, path })),
        }
      },
    },
  }
  const presets = { list: vi.fn(async () => [{ id: 'coder' }, { id: 'writer' }]) }
  const ctx = {
    sessions: { get: (id: string) => (live.has(id) ? { id } : undefined) },
    sessionPersistence: {
      stat: vi.fn(async (id: string) => stored.get(id)),
      list: vi.fn(async () => [...stored.values()].map((entry) => ({ header: entry.header }))),
      open: vi.fn(async (id: string) => {
        throw new SessionAlreadyOwnedError(id as never)
      }),
    },
    workspaceRegistry: registry,
    waterfall: vi.fn(
      async (_name: string, payload: { sessionId: string }, next: () => Promise<unknown[]>) =>
        activity.get(payload.sessionId) ?? (await next()),
    ),
    get: (name: string) => (name === 'agentPresets' ? presets : undefined),
    logger: { warn: vi.fn(), info: vi.fn() },
  } as unknown as Context
  return { ctx, stored, live, activity, workspaces, environmentPaths, registry }
}

async function writeArtifact(
  root: string,
  id: string,
  cwd: string,
  bodyLines: readonly string[],
  zstd: boolean,
): Promise<void> {
  const dir = join(root, encodeProjectKey(cwd), encodeIdSegment(id))
  await mkdir(dir, { recursive: true })
  const headerText = JSON.stringify(headerOf(id, cwd))
  const filename = zstd ? 'session.v4.jsonl.zstd' : 'session.v4.jsonl'
  const body = bodyLines.length === 0 ? '' : `${bodyLines.join('\n')}\n`
  const bytes = zstd
    ? Buffer.concat([
        await compress(Buffer.from(`${headerText}\n`)),
        ...(body === '' ? [] : [await compress(Buffer.from(body))]),
      ])
    : Buffer.from(`${headerText}\n${body}`)
  await writeFile(join(dir, filename), bytes)
}

function workspaceEntity(
  fixture: Fixture,
  id: string,
  canonicalPath: string,
  extraPaths: readonly string[] = [],
): WorkspaceFake {
  const entity: WorkspaceFake = {
    id,
    defaultEnvironmentId: `env:${id}`,
    sessionIds: [],
    attachSession: vi.fn(async (sessionId: string) => {
      if (!entity.sessionIds.includes(sessionId)) {
        if (!fixture.stored.has(sessionId)) throw new Error('会话存储中不存在该会话')
        if (
          fixture.workspaces.some((other) => other.id !== entity.id && other.sessionIds.includes(sessionId))
        ) {
          throw new Error(`会话已归属其他工作区`)
        }
        entity.sessionIds = [sessionId, ...entity.sessionIds]
      }
    }),
    detachSession: vi.fn(async (sessionId: string) => {
      entity.sessionIds = entity.sessionIds.filter((candidate) => candidate !== sessionId)
    }),
  }
  fixture.workspaces.push(entity)
  fixture.environmentPaths.set(entity.defaultEnvironmentId, [canonicalPath, ...extraPaths])
  return entity
}

describe.each([false, true])('原地迁移（zstd=%s）', (zstd) => {
  let f: Fixture
  let root: string
  let oldCwd: string
  let newCwd: string
  let otherCwd: string
  let target: WorkspaceFake
  let old: WorkspaceFake

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-sessions-move-'))
    await mkdir(join(root, 'old-ws'))
    await mkdir(join(root, 'new-ws'))
    await mkdir(join(root, 'new-ws-other'))
    oldCwd = await realpath(join(root, 'old-ws'))
    newCwd = await realpath(join(root, 'new-ws'))
    otherCwd = await realpath(join(root, 'new-ws-other'))
    f = makeFixture()
    ;(f.stored as unknown as { __root?: string }).__root = root
    await writeArtifact(
      root,
      'root',
      oldCwd,
      [eventLine('user/message', {}, 0), eventLine('agent-preset/selected', { agentPreset: 'coder' }, 1)],
      zstd,
    )
    f.stored.set('root', { header: headerOf('root', oldCwd), formatStatus: 'current' })
    target = workspaceEntity(f, 'ws-new', newCwd, [otherCwd])
    old = workspaceEntity(f, 'ws-old', oldCwd)
    old.sessionIds = ['root']
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  const artifactDir = (cwd: string): string => join(root, encodeProjectKey(cwd), encodeIdSegment('root'))
  const artifactPath = (cwd: string): string =>
    join(artifactDir(cwd), zstd ? 'session.v4.jsonl.zstd' : 'session.v4.jsonl')

  it('快路径：cwd 已等于目标主目录时只转移账本，不动文件', async () => {
    f.stored.set('root', { header: headerOf('root', newCwd), formatStatus: 'current' })
    const result = await migrateSession(f.ctx, root, { sessionId: 'root', workspaceId: 'ws-new' })
    expect(result).toEqual({ ok: true, moved: false, attached: true })
    expect(target.sessionIds).toContain('root')
    expect(old.sessionIds).not.toContain('root')
    await expect(exists(artifactDir(oldCwd))).resolves.toBe(true)
  })

  it('手术路径：文件移动到新项目目录，头部改写、事件逐字节保留并补账本', async () => {
    const result = await migrateSession(f.ctx, root, { sessionId: 'root', workspaceId: 'ws-new' })
    expect(result).toEqual({ ok: true, moved: true, attached: true })
    const artifact = await readSessionArtifactFile(artifactPath(newCwd), zstd)
    expect(artifact.header.cwd).toBe(newCwd)
    expect(artifact.bodyText).toBe(
      `${eventLine('user/message', {}, 0)}\n${eventLine('agent-preset/selected', { agentPreset: 'coder' }, 1)}\n`,
    )
    await expect(exists(artifactDir(oldCwd))).resolves.toBe(false)
    expect(target.sessionIds).toContain('root')
    expect(old.sessionIds).not.toContain('root')
  })

  it('日志已有工作目录历史时补记 change 事件', async () => {
    await rm(artifactDir(oldCwd), { recursive: true })
    await writeArtifact(
      root,
      'root',
      oldCwd,
      [eventLine('working-directory/change', { cwd: oldCwd }, 0), eventLine('user/message', {}, 1)],
      zstd,
    )
    await migrateSession(f.ctx, root, { sessionId: 'root', workspaceId: 'ws-new' })
    const artifact = await readSessionArtifactFile(artifactPath(newCwd), zstd)
    const lines = artifact.bodyText.trimEnd().split('\n')
    const appended = JSON.parse(lines.at(-1)!) as { type: string; seq: number; data: { cwd: string } }
    expect(appended).toMatchObject({ type: 'working-directory/change', seq: 2 })
    expect(appended.data.cwd).toBe(newCwd)
  })

  it('日志已记录环境时补记目标环境的 change 事件', async () => {
    await rm(artifactDir(oldCwd), { recursive: true })
    await writeArtifact(
      root,
      'root',
      oldCwd,
      [
        eventLine('working-directory/change', { cwd: oldCwd }, 0),
        eventLine('environment/change', { id: old.defaultEnvironmentId }, 1),
        eventLine('user/message', {}, 2),
      ],
      zstd,
    )
    const result = await migrateSession(f.ctx, root, { sessionId: 'root', workspaceId: 'ws-new' })
    expect(result).toEqual({ ok: true, moved: true, attached: true })
    const artifact = await readSessionArtifactFile(artifactPath(newCwd), zstd)
    const lines = artifact.bodyText.trimEnd().split('\n')
    expect(JSON.parse(lines[3]!)).toMatchObject({
      type: 'working-directory/change',
      seq: 3,
      data: { cwd: newCwd },
    })
    expect(JSON.parse(lines[4]!)).toMatchObject({
      type: 'environment/change',
      seq: 4,
      data: { id: target.defaultEnvironmentId },
    })
  })

  it('指定环境里的其他目录作为目标：工件与日志头 cwd 一并落到该目录', async () => {
    await rm(artifactDir(oldCwd), { recursive: true })
    await writeArtifact(
      root,
      'root',
      oldCwd,
      [
        eventLine('working-directory/change', { cwd: oldCwd }, 0),
        eventLine('environment/change', { id: old.defaultEnvironmentId }, 1),
        eventLine('user/message', {}, 2),
      ],
      zstd,
    )
    const result = await migrateSession(f.ctx, root, {
      sessionId: 'root',
      workspaceId: 'ws-new',
      targetDirectory: otherCwd,
    })
    expect(result).toEqual({ ok: true, moved: true, attached: true })
    const artifact = await readSessionArtifactFile(artifactPath(otherCwd), zstd)
    expect(artifact.header.cwd).toBe(otherCwd)
    const lines = artifact.bodyText.trimEnd().split('\n')
    expect(JSON.parse(lines[3]!)).toMatchObject({
      type: 'working-directory/change',
      seq: 3,
      data: { cwd: otherCwd },
    })
    expect(JSON.parse(lines[4]!)).toMatchObject({
      type: 'environment/change',
      seq: 4,
      data: { id: target.defaultEnvironmentId },
    })
    await expect(exists(artifactDir(oldCwd))).resolves.toBe(false)
    expect(target.sessionIds).toContain('root')
  })

  it('指定目录不在目标工作区的环境内或已不存在时拒绝，原始会话不动', async () => {
    const outside = join(root, 'outside-ws')
    await mkdir(outside)
    await expect(
      migrateSession(f.ctx, root, {
        sessionId: 'root',
        workspaceId: 'ws-new',
        targetDirectory: await realpath(outside),
      }),
    ).rejects.toThrow('不在该工作区的已保存环境目录中')
    await expect(
      migrateSession(f.ctx, root, {
        sessionId: 'root',
        workspaceId: 'ws-new',
        targetDirectory: join(root, 'missing-dir'),
      }),
    ).rejects.toThrow('目标工作目录不存在或无法访问')
    await expect(exists(artifactDir(oldCwd))).resolves.toBe(true)
    expect(old.sessionIds).toContain('root')
  })

  it('旧工作区释放归属失败时报告 membershipPending，文件已迁移但不挂目标', async () => {
    old.detachSession.mockRejectedValueOnce(new Error('disk busy'))
    const result = await migrateSession(f.ctx, root, { sessionId: 'root', workspaceId: 'ws-new' })
    expect(result.moved).toBe(true)
    expect(result.attached).toBe(false)
    expect(result.membershipPending).toContain('归入目标工作区失败')
    expect(result.membershipPending).toContain('从旧工作区移除失败：disk busy')
    expect(old.sessionIds).toContain('root')
    expect(target.sessionIds).not.toContain('root')
  })

  it('目标工作区挂载失败时回滚原归属并报告 membershipPending', async () => {
    target.attachSession.mockRejectedValueOnce(new Error('target storage busy'))
    const result = await migrateSession(f.ctx, root, { sessionId: 'root', workspaceId: 'ws-new' })
    expect(result.moved).toBe(true)
    expect(result.attached).toBe(false)
    expect(result.membershipPending).toContain('归入目标工作区失败：target storage busy')
    expect(result.membershipPending).toContain('已恢复原工作区归属')
    expect(old.sessionIds).toContain('root')
    expect(target.sessionIds).not.toContain('root')
  })

  it('已加载或活跃即拒绝，文件不动', async () => {
    f.live.add('root')
    await expect(migrateSession(f.ctx, root, { sessionId: 'root', workspaceId: 'ws-new' })).rejects.toThrow(
      '仍加载在宿主内存中',
    )
    f.live.delete('root')
    f.activity.set('root', [{ kind: 'turn' }])
    await expect(migrateSession(f.ctx, root, { sessionId: 'root', workspaceId: 'ws-new' })).rejects.toThrow(
      '仍有进行中的活动',
    )
    await expect(exists(artifactDir(oldCwd))).resolves.toBe(true)
  })

  it('目标位置已有工件时拒绝：同 id 出现在多个项目目录即拒绝操作', async () => {
    await writeArtifact(root, 'root', newCwd, [], zstd)
    await expect(migrateSession(f.ctx, root, { sessionId: 'root', workspaceId: 'ws-new' })).rejects.toThrow(
      '同时出现在多个项目目录',
    )
  })

  it('subagent 与旧代格式拒绝迁移', async () => {
    await writeArtifact(root, 'sub', oldCwd, [], zstd)
    f.stored.set('sub', {
      header: headerOf('sub', oldCwd, { origin: 'subagent', parentSession: 'root' }),
      formatStatus: 'current',
    })
    await expect(migrateSession(f.ctx, root, { sessionId: 'sub', workspaceId: 'ws-new' })).rejects.toThrow(
      '子会话不提供迁移',
    )
    f.stored.set('root', { header: headerOf('root', oldCwd), formatStatus: 'migration-required' })
    await expect(migrateSession(f.ctx, root, { sessionId: 'root', workspaceId: 'ws-new' })).rejects.toThrow(
      '旧代格式',
    )
  })
})

describe('预设迁移', () => {
  let f: Fixture
  let root: string
  let oldCwd: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-sessions-preset-'))
    oldCwd = join(root, 'old-ws')
    await mkdir(oldCwd)
    f = makeFixture()
    ;(f.stored as unknown as { __root?: string }).__root = root
    await writeArtifact(
      root,
      'root',
      oldCwd,
      [eventLine('user/message', {}, 0), eventLine('agent-preset/selected', { agentPreset: 'coder' }, 1)],
      false,
    )
    f.stored.set('root', { header: headerOf('root', oldCwd), formatStatus: 'current' })
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  const artifactPath = (): string =>
    join(root, encodeProjectKey(oldCwd), encodeIdSegment('root'), 'session.v4.jsonl')

  it('改写最后一条选择事件，消息历史不动', async () => {
    const result = await migratePreset(f.ctx, root, { sessionId: 'root', toPreset: 'writer' })
    expect(result).toEqual({ migrated: true, oldPreset: 'coder', newPreset: 'writer' })
    const artifact = await readSessionArtifactFile(artifactPath(), false)
    expect(artifact.header.agentPreset).toBeUndefined()
    const lines = artifact.bodyText.trimEnd().split('\n')
    expect(JSON.parse(lines[0]!)).toMatchObject({ type: 'user/message', seq: 0 })
    expect(JSON.parse(lines[1]!)).toMatchObject({
      type: 'agent-preset/selected',
      seq: 1,
      data: { agentPreset: 'writer' },
    })
  })

  it('没有选择记录时改写日志头', async () => {
    await rm(artifactPath())
    await writeArtifact(root, 'root', oldCwd, [eventLine('user/message', {}, 0)], false)
    const result = await migratePreset(f.ctx, root, { sessionId: 'root', toPreset: 'writer' })
    expect(result.migrated).toBe(true)
    const artifact = await readSessionArtifactFile(artifactPath(), false)
    expect(artifact.header.agentPreset).toBe('writer')
    expect(artifact.bodyText).toBe(`${eventLine('user/message', {}, 0)}\n`)
  })

  it('同值幂等不改文件', async () => {
    const before = await readFile(artifactPath(), 'utf8')
    const result = await migratePreset(f.ctx, root, { sessionId: 'root', toPreset: 'coder' })
    expect(result.migrated).toBe(false)
    await expect(readFile(artifactPath(), 'utf8')).resolves.toBe(before)
  })

  it('未知预设、宿主无预设服务与已加载会话拒绝', async () => {
    await expect(migratePreset(f.ctx, root, { sessionId: 'root', toPreset: 'nope' })).rejects.toThrow(
      '不存在',
    )
    const bare = { ...f.ctx, get: () => undefined } as unknown as Context
    await expect(migratePreset(bare, root, { sessionId: 'root', toPreset: 'coder' })).rejects.toThrow(
      '未提供 Agent 预设服务',
    )
    f.live.add('root')
    await expect(migratePreset(f.ctx, root, { sessionId: 'root', toPreset: 'coder' })).rejects.toThrow(
      '仍加载在宿主内存中',
    )
  })
})
