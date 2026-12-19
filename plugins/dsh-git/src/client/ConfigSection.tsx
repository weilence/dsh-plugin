/** 插件详情页配置面板（plugins.bundle.config 槽位，keyed 包名）：显示位置、文件清单展示、提交图偏好与悬停弹出延时。
 *  详情页头部已带插件名与描述，Panel 整体无头部。显示位置用官方 Switch、文件清单用共享 kit 的
 *  MenuSelect，均即时生效（对齐官方偏好行口径）；两处显示位置至少保留一处——仅剩一处的开关禁用
 *  并以 title 说明原因。延时字段用官方 SettingsValueField——说明与错误同槽互斥、与默认值不同时右上
 *  「已覆盖」徽标 + 「恢复默认」入口。重置与官方同口径：只把默认值暂存进草稿，写入仍由保存完成。 */

import { useEffect, useState, useSyncExternalStore } from 'react'
import { SettingsValueField, Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { MenuSelect, Panel } from '@dsh-plugins/client-ui'
import type { BadgeMode } from './commits'
import type { NS } from './locales'
import { getFileLayout, setFileLayout, subscribeFileLayout, type FileLayout } from './fileLayout'
import {
  getGraphSettings,
  PAGE_SIZE_CHOICES,
  setGraphSettings,
  subscribeGraphSettings,
} from './graphSettings'
import {
  DEFAULT_HOVER_DELAY_MS,
  MAX_HOVER_DELAY_MS,
  MIN_HOVER_DELAY_MS,
  getHoverDelay,
  setHoverDelay,
  subscribeHoverDelay,
} from './hoverDelay'
import { getPlacement, setPlacement, subscribePlacement } from './placement'
import styles from './ConfigSection.module.css'

export type ConfigSectionProps = PropsRuntime<'plugins.bundle.config'> & PropsLocale<typeof NS>

export function ConfigSection({ t }: ConfigSectionProps) {
  const placement = useSyncExternalStore(subscribePlacement, getPlacement, getPlacement)
  const fileLayout = useSyncExternalStore(subscribeFileLayout, getFileLayout, getFileLayout)
  const settings = useSyncExternalStore(subscribeGraphSettings, getGraphSettings, getGraphSettings)
  const hoverDelayMs = useSyncExternalStore(subscribeHoverDelay, getHoverDelay, getHoverDelay)
  // 草稿：输入不即时落库，保存才写入；store 变化（保存收敛、别处修改）时跟随
  const [draft, setDraft] = useState(() => String(getHoverDelay()))
  useEffect(() => {
    setDraft(String(hoverDelayMs))
  }, [hoverDelayMs])

  const parsed = Number.parseInt(draft, 10)
  const valid = Number.isFinite(parsed) && parsed >= MIN_HOVER_DELAY_MS && parsed <= MAX_HOVER_DELAY_MS
  const changed = valid && parsed !== hoverDelayMs
  // 覆盖徽标（暂存口径）：保存后会留下与默认不同的值；重置暂存默认值即消失
  const overridden = valid && parsed !== DEFAULT_HOVER_DELAY_MS

  return (
    <Panel>
      <div className={styles.group} role="group" aria-labelledby="dsh-git-placement-title">
        <div id="dsh-git-placement-title" className={styles.groupTitle}>
          {t('config.placement')}
        </div>
        <div className={styles.row}>
          <div className={styles.rowText}>
            <div className={styles.rowLabel}>{t('config.placementSidebar')}</div>
            <p id="dsh-git-placement-sidebar-hint" className={styles.rowHint}>
              {t('config.placementSidebarHint')}
            </p>
          </div>
          <Switch
            checked={placement.sidebar}
            onChange={(next) => setPlacement({ sidebar: next, viewTab: placement.viewTab })}
            label={t('config.placementSidebar')}
            describedBy="dsh-git-placement-sidebar-hint"
            disabled={!placement.viewTab}
            title={!placement.viewTab ? t('config.placementKeepOne') : undefined}
          />
        </div>
        <div className={styles.row}>
          <div className={styles.rowText}>
            <div className={styles.rowLabel}>{t('config.placementViewTab')}</div>
            <p id="dsh-git-placement-view-tab-hint" className={styles.rowHint}>
              {t('config.placementViewTabHint')}
            </p>
          </div>
          <Switch
            checked={placement.viewTab}
            onChange={(next) => setPlacement({ sidebar: placement.sidebar, viewTab: next })}
            label={t('config.placementViewTab')}
            describedBy="dsh-git-placement-view-tab-hint"
            disabled={!placement.sidebar}
            title={!placement.sidebar ? t('config.placementKeepOne') : undefined}
          />
        </div>
      </div>
      <div className={styles.group}>
        <div className={styles.row}>
          <div className={styles.rowText}>
            <div className={styles.rowLabel}>{t('config.fileLayout')}</div>
            <p id="dsh-git-file-layout-hint" className={styles.rowHint}>
              {t('config.fileLayoutHint')}
            </p>
          </div>
          <MenuSelect<FileLayout>
            label={t('config.fileLayout')}
            value={fileLayout}
            options={[
              { value: 'flat', label: t('config.fileLayoutFlat') },
              { value: 'tree', label: t('config.fileLayoutTree') },
            ]}
            onChange={setFileLayout}
          />
        </div>
      </div>
      <div className={styles.group}>
        <div className={styles.row}>
          <div className={styles.rowText}>
            <div className={styles.rowLabel}>{t('config.badges')}</div>
            <p id="dsh-git-badges-hint" className={styles.rowHint}>
              {t('config.badgesHint')}
            </p>
          </div>
          <MenuSelect<BadgeMode>
            label={t('config.badges')}
            value={settings.badges}
            options={[
              { value: 'all', label: t('config.badgesAll') },
              { value: 'filter', label: t('config.badgesFilter') },
              { value: 'off', label: t('config.badgesOff') },
            ]}
            onChange={(badges) => setGraphSettings({ ...settings, badges })}
          />
        </div>
        <div className={styles.row}>
          <div className={styles.rowText}>
            <div className={styles.rowLabel}>{t('config.showOutgoing')}</div>
            <p id="dsh-git-outgoing-hint" className={styles.rowHint}>
              {t('config.showOutgoingHint')}
            </p>
          </div>
          <Switch
            checked={settings.showOutgoing}
            onChange={(showOutgoing) => setGraphSettings({ ...settings, showOutgoing })}
            label={t('config.showOutgoing')}
            describedBy="dsh-git-outgoing-hint"
          />
        </div>
        <div className={styles.row}>
          <div className={styles.rowText}>
            <div className={styles.rowLabel}>{t('config.showIncoming')}</div>
            <p id="dsh-git-incoming-hint" className={styles.rowHint}>
              {t('config.showIncomingHint')}
            </p>
          </div>
          <Switch
            checked={settings.showIncoming}
            onChange={(showIncoming) => setGraphSettings({ ...settings, showIncoming })}
            label={t('config.showIncoming')}
            describedBy="dsh-git-incoming-hint"
          />
        </div>
        <div className={styles.row}>
          <div className={styles.rowText}>
            <div className={styles.rowLabel}>{t('config.pageSize')}</div>
            <p id="dsh-git-page-size-hint" className={styles.rowHint}>
              {t('config.pageSizeHint')}
            </p>
          </div>
          <MenuSelect<string>
            label={t('config.pageSize')}
            value={String(settings.pageSize)}
            options={PAGE_SIZE_CHOICES.map((size) => ({ value: String(size), label: String(size) }))}
            onChange={(pageSize) => setGraphSettings({ ...settings, pageSize: Number(pageSize) })}
          />
        </div>
      </div>
      <SettingsValueField
        id="dsh-git-hover-delay"
        label={t('config.hoverDelay')}
        hint={t('config.hoverDelayHint')}
        overriddenLabel={t('config.overridden')}
        resetLabel={t('config.resetDefault')}
        invalidLabel={t('config.invalid')}
        numeric
        disabled={false}
        text={draft}
        overridden={overridden}
        invalid={!valid}
        onEdit={setDraft}
        onReset={() => {
          setDraft(String(DEFAULT_HOVER_DELAY_MS))
        }}
      />
      <div className={styles.actions}>
        <button
          type="button"
          className={styles.save}
          disabled={!changed}
          onClick={() => setHoverDelay(parsed)}
        >
          {t('config.save')}
        </button>
      </div>
    </Panel>
  )
}
