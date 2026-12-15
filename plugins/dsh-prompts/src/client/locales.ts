import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'

/** 本插件的词典命名空间：注册进宿主 locale 服务，语言选择与回退由其统一裁决。 */
export const NS = 'dsh-prompts'

export type PromptsT = TranslateNS<typeof NS>

/** zh 是键集的事实源；en 逐键补全，缺失键在编译期报错。 */
export const zh = {
  'section.label': 'AGENTS.md',
  title: 'AGENTS.md',
  subtitle:
    '编辑 DeepSeek Harness 原生加载的指令文件：全局档（~/.dsh/AGENTS.md）对所有工作区生效，工作区档（<工作区>/AGENTS.md）只随当前工作区生效。',
  'scope.label': '选择编辑哪个 AGENTS.md',
  'scope.global': '全局（~/.dsh）',
  'scope.workspace': '工作区',
  'scope.workspaceNamed': '工作区（{name}）',
  'scope.noWorkspace': '工作区未定位（主视图会话还没有工作目录），暂不可选',
  'load.failed': '读取 AGENTS.md 失败：{detail}',
  'save.failed': '保存失败：{detail}',
  'notice.saved': 'AGENTS.md 已保存',
  'editor.label': 'AGENTS.md 正文（Markdown）',
  'editor.placeholder': '在此编写随会话上下文发给模型的指令…',
  processing: '处理中…',
  create: '创建',
} as const

export type PromptsKey = keyof typeof zh

export const en: { [Key in PromptsKey]: string } = {
  'section.label': 'AGENTS.md',
  title: 'AGENTS.md',
  subtitle:
    'Edit the instruction files that DeepSeek Harness loads natively: the global one (~/.dsh/AGENTS.md) applies to every workspace, while the workspace one (<workspace>/AGENTS.md) applies to that workspace only.',
  'scope.label': 'Choose which AGENTS.md to edit',
  'scope.global': 'Global (~/.dsh)',
  'scope.workspace': 'Workspace',
  'scope.workspaceNamed': 'Workspace ({name})',
  'scope.noWorkspace': 'No workspace located yet (the main-view session has no working directory)',
  'load.failed': 'Reading AGENTS.md failed: {detail}',
  'save.failed': 'Saving failed: {detail}',
  'notice.saved': 'AGENTS.md saved',
  'editor.label': 'AGENTS.md body (Markdown)',
  'editor.placeholder': 'Write instructions sent to the model with the session context here…',
  processing: 'Working…',
  create: 'Create',
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    'dsh-prompts': PromptsKey
  }
}
