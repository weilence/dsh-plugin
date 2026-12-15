import { useEffect, useState } from 'react'
import { Button, Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { IssueList, MetaItem, SelectField, TextAreaField, TextField } from '@dsh-plugins/client-ui'
import type { RootId, RootInfo, SaveRequest, SkillFormat, SkillRow } from '../shared'
import { SKILL_NAME_PATTERN } from '../shared'
import { bodyForEditor, parseKnown, splitFrontmatter } from '../frontmatter'
import type { SkillsStore } from './store'
import type { SkillsT } from './locales'
import { rootOptionLabel, sourceLabelT } from './locales'
import shared from '@dsh-plugins/client-ui/styles'
import local from './SkillsPanelPage.module.css'

const styles = { ...shared, ...local }

export interface SkillFormProps {
  mode: 'create' | 'edit'
  skill?: SkillRow
  roots: readonly RootInfo[]
  skills: readonly SkillRow[]
  busy: boolean
  error: string | null
  store: SkillsStore
  t: SkillsT
  /** 保存成功后回调（父级收起卡片）。 */
  onDone(): void
  /** 取消编辑（父级收起卡片，未保存的草稿丢弃）。 */
  onCancel(): void
}

interface DraftState {
  rootId: RootId
  name: string
  format: SkillFormat
  description: string
  whenToUse: string
  modelInvocable: boolean
  userInvocable: boolean
  body: string
}

export function SkillForm(props: SkillFormProps) {
  const { mode, skill, store, t } = props
  const [loaded, setLoaded] = useState<{ raw: string; revision: string } | null>(
    mode === 'create' ? { raw: '', revision: '' } : null,
  )
  const [draft, setDraft] = useState<DraftState>(() => initialDraft(props))
  const [touched, setTouched] = useState(false)

  // 编辑：拉原文并填表（frontmatter 行级往返）。
  useEffect(() => {
    if (mode === 'create' || skill === undefined || skill.path === undefined) return
    let cancelled = false
    setLoaded(null)
    void store.loadFile(skill.name, skill.path).then((file) => {
      if (cancelled || file === null) return
      setLoaded(file)
      const split = splitFrontmatter(file.raw)
      const known = parseKnown(split?.fm ?? '')
      setDraft((previous) => ({
        ...previous,
        name: skill.name,
        description: known.description ?? skill.description,
        whenToUse: known.whenToUse ?? skill.whenToUse ?? '',
        modelInvocable: !(known.disableModelInvocation === true),
        userInvocable: known.userInvocable !== false,
        body: split === undefined ? file.raw : bodyForEditor(split.body),
      }))
    })
    return () => {
      cancelled = true
    }
    // 卡片按技能身份挂载，加载一次即止。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const issues = validateDraft(draft, mode, props.skills, t)
  const busy = props.busy || loaded === null
  const bodyPlaceholder = `${t('form.bodyPlaceholderTitle')}\n\n${t('form.bodyPlaceholderBody')}`

  const submit = async (): Promise<void> => {
    setTouched(true)
    if (issues.length > 0) return
    const scope = store.getSnapshot().scope
    const request: SaveRequest = {
      cwd: scope === '' ? undefined : scope,
      rootId: draft.rootId,
      name: draft.name,
      format: mode === 'create' ? draft.format : undefined,
      description: draft.description.trim(),
      whenToUse: draft.whenToUse.trim() || undefined,
      modelInvocable: draft.modelInvocable,
      userInvocable: draft.userInvocable,
      body: draft.body,
      editPath: mode === 'edit' ? skill?.path : undefined,
      revision: mode === 'edit' ? loaded?.revision : undefined,
    }
    if (await store.save(request)) props.onDone()
  }

  return (
    <div className={styles.section}>
      {mode === 'create' ? (
        <div className={styles.grid}>
          <SelectField
            label={t('form.targetRoot')}
            value={draft.rootId}
            options={props.roots.map((root) => ({ value: root.id, label: rootOptionLabel(root, t) }))}
            onChange={(rootId) => setDraft((previous) => ({ ...previous, rootId: rootId as RootId }))}
          />
          <SelectField
            label={t('form.format')}
            value={draft.format}
            options={[
              { value: 'flat', label: t('form.formatFlat') },
              { value: 'bundle', label: t('form.formatBundle') },
            ]}
            onChange={(format) => setDraft((previous) => ({ ...previous, format: format as SkillFormat }))}
          />
          <TextField
            label={t('form.nameLabel')}
            value={draft.name}
            placeholder="my-skill"
            autoFocus
            onChange={(name) => setDraft((previous) => ({ ...previous, name }))}
          />
        </div>
      ) : (
        <div className={styles.grid}>
          <TextField label={t('form.nameLocked')} value={draft.name} disabled onChange={() => {}} />
          <div className={styles.field}>
            <span className={styles.label}>{t('form.target')}</span>
            <span className={styles.hintLine}>{skill?.path}</span>
          </div>
        </div>
      )}
      <TextField
        label={t('form.descriptionLabel')}
        wide
        value={draft.description}
        placeholder={t('form.descriptionPlaceholder')}
        onChange={(description) => setDraft((previous) => ({ ...previous, description }))}
      />
      <TextField
        label={t('form.whenToUseLabel')}
        wide
        value={draft.whenToUse}
        placeholder={t('form.whenToUsePlaceholder')}
        onChange={(whenToUse) => setDraft((previous) => ({ ...previous, whenToUse }))}
      />
      <div className={styles.checkRow}>
        <label className={styles.check}>
          <Switch
            checked={draft.modelInvocable}
            onChange={(checked) => setDraft((previous) => ({ ...previous, modelInvocable: checked }))}
            label={t('form.modelInvocable')}
          />
          {t('form.modelInvocableHint')}
        </label>
        <label className={styles.check}>
          <Switch
            checked={draft.userInvocable}
            onChange={(checked) => setDraft((previous) => ({ ...previous, userInvocable: checked }))}
            label={t('form.userInvocable')}
          />
          {t('form.userInvocableHint')}
        </label>
      </div>
      <TextAreaField
        label={t('form.bodyLabel')}
        value={draft.body}
        placeholder={bodyPlaceholder}
        spellCheck={false}
        minHeight={260}
        onChange={(body) => setDraft((previous) => ({ ...previous, body }))}
      />
      {touched && issues.length > 0 ? <IssueList issues={issues.map((message) => ({ message }))} /> : null}
      {props.error ? (
        <div className={styles.error} role="alert">
          {props.error}
        </div>
      ) : null}
      <div className={styles.formActions}>
        <Button variant="outline" disabled={props.busy} onClick={props.onCancel}>
          {t('cancel')}
        </Button>
        <Button variant="primary" disabled={busy} onClick={() => void submit()}>
          {props.busy ? t('form.saving') : t('save')}
        </Button>
      </div>
    </div>
  )
}

function initialDraft(props: SkillFormProps): DraftState {
  const preferRoot = props.roots.find((root) => root.id === 'user-dsh') ?? props.roots[0]
  return {
    rootId: preferRoot?.id ?? 'user-dsh',
    name: '',
    format: 'flat',
    description: '',
    whenToUse: '',
    modelInvocable: true,
    userInvocable: true,
    body: '',
  }
}

function validateDraft(
  draft: DraftState,
  mode: 'create' | 'edit',
  known: readonly SkillRow[],
  t: SkillsT,
): string[] {
  const issues: string[] = []
  // 名称检查只在新建做：编辑时名称锁定，无效名称的修复 = 删除后新建。
  if (mode === 'create') {
    if (!SKILL_NAME_PATTERN.test(draft.name)) {
      issues.push(t('validate.nameKebabCase'))
    } else if (known.some((skill) => skill.name === draft.name && skill.rootId === draft.rootId)) {
      // 同根同名会直接产生文件冲突（host 侧 409）；跨根同名是合法的遮蔽用法，不拦截。
      issues.push(t('validate.duplicateName', { name: draft.name }))
    }
  }
  if (draft.description.trim().length === 0) issues.push(t('validate.descriptionRequired'))
  return issues
}

/** 只读视图（只读来源 / Git 安装的技能展开体）：元信息 + 原文。 */
export function SkillView(props: {
  skill: SkillRow
  busy: boolean
  error: string | null
  store: SkillsStore
  t: SkillsT
}) {
  const { skill, store, t } = props
  const [loaded, setLoaded] = useState<{ raw: string; revision: string } | null>(null)

  useEffect(() => {
    if (skill.path === undefined) return
    let cancelled = false
    setLoaded(null)
    void store.loadFile(skill.name, skill.path).then((file) => {
      if (!cancelled && file !== null) setLoaded(file)
    })
    return () => {
      cancelled = true
    }
    // 按技能身份挂载，加载一次即止。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <div className={styles.section}>
      <div className={styles.metaGrid}>
        <MetaItem label={t('view.name')} value={skill.name} />
        <MetaItem label={t('view.source')} value={sourceLabelT(skill.source, t)} />
        {skill.git !== undefined ? (
          <MetaItem
            label={t('view.gitRepo')}
            value={t('view.gitRepoValue', {
              url: skill.git.url,
              dir: skill.git.dir,
              date: skill.git.installedAt.slice(0, 10),
            })}
            wide
          />
        ) : null}
        <MetaItem label={t('view.description')} value={skill.description} wide />
        {skill.whenToUse !== undefined ? (
          <MetaItem label={t('view.whenToUse')} value={skill.whenToUse} wide />
        ) : null}
        <MetaItem
          label={t('view.invocation')}
          value={t('view.invocationValue', {
            model: t(skill.modelInvocable ? 'view.modelInvocable' : 'view.modelNotInvocable'),
            user: t(skill.userInvocable ? 'view.userInvocable' : 'view.userNotInvocable'),
          })}
        />
      </div>
      {props.error ? (
        <div className={styles.error} role="alert">
          {props.error}
        </div>
      ) : null}
      <TextAreaField
        label={t('view.raw')}
        value={loaded?.raw ?? t('loading')}
        readOnly
        minHeight={320}
        spellCheck={false}
      />
    </div>
  )
}
