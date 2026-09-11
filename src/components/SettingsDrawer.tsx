import { useEffect, useRef, useState } from 'react'
import type { DashboardProviderMeta } from '../api/dashboard'
import { fetchSettings, saveSettings, type SettingsPayload } from '../api/settings'
import { REFRESH_INTERVAL_OPTIONS, type RefreshIntervalMs } from '../lib/preferences'
import { CloseIcon } from './Icons'

interface SettingsDrawerProps {
  open: boolean
  onClose: () => void
  providers?: readonly DashboardProviderMeta[]
  refreshIntervalMs: RefreshIntervalMs
  onRefreshIntervalChange: (intervalMs: RefreshIntervalMs) => void
}

const REFRESH_LABELS: Record<RefreshIntervalMs, string> = {
  5_000: '5 秒',
  15_000: '15 秒',
  60_000: '1 分钟',
}

const COOLDOWN_OPTIONS = [5, 10, 30] as const

export function SettingsDrawer({ open, onClose, providers, refreshIntervalMs, onRefreshIntervalChange }: SettingsDrawerProps) {
  const drawerRef = useRef<HTMLElement>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const previouslyFocusedRef = useRef<HTMLElement | null>(null)
  const onCloseRef = useRef(onClose)
  const [settings, setSettings] = useState<SettingsPayload>()
  const [status, setStatus] = useState<'idle' | 'loading' | 'saving' | 'error'>('idle')
  const [error, setError] = useState<string>()
  onCloseRef.current = onClose

  useEffect(() => {
    if (!open) return
    previouslyFocusedRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    closeButtonRef.current?.focus()

    return () => {
      previouslyFocusedRef.current?.focus()
      previouslyFocusedRef.current = null
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    let active = true
    setStatus('loading')
    setError(undefined)
    fetchSettings()
      .then((payload) => {
        if (!active) return
        setSettings(payload)
        setStatus('idle')
      })
      .catch((fetchError: unknown) => {
        if (!active) return
        setError(fetchError instanceof Error ? fetchError.message : '无法读取设置')
        setStatus('error')
      })
    return () => { active = false }
  }, [open])

  if (!open) return null

  const applyPatch = (patch: Parameters<typeof saveSettings>[0]) => {
    setStatus('saving')
    saveSettings(patch)
      .then((payload) => {
        setSettings(payload)
        setStatus('idle')
      })
      .catch((saveError: unknown) => {
        setError(saveError instanceof Error ? saveError.message : '保存设置失败')
        setStatus('error')
      })
  }

  const handleDialogKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      onCloseRef.current()
      return
    }
    if (event.key !== 'Tab' || !drawerRef.current) return

    const focusable = getFocusableElements(drawerRef.current)
    if (focusable.length === 0) {
      event.preventDefault()
      drawerRef.current.focus()
      return
    }
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }

  return (
    <div className="drawer-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <aside
        ref={drawerRef}
        className="settings-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        aria-describedby="settings-description"
        tabIndex={-1}
        onKeyDown={handleDialogKeyDown}
      >
        <div className="drawer-header"><div><p id="settings-description">本地配置</p><h2 id="settings-title">设置</h2></div><button ref={closeButtonRef} className="icon-button" aria-label="关闭设置" onClick={onClose}><CloseIcon /></button></div>

        <div className="settings-section">
          <h3>数据提供方</h3>
          {providers && providers.length > 0 ? (
            <ul className="provider-status-list">
              {providers.map((provider) => (
                <li key={provider.id} className={provider.ok ? 'is-ok' : 'is-down'}>
                  <span>{provider.label}</span>
                  <span>{provider.ok ? '已连接' : '不可用'} · {provider.message}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="settings-note">数据源状态在看板首次加载后才能读取，请先关闭本面板等待数据加载。</p>
          )}
          <p className="settings-note">数据源密钥仅保存在服务器本地的 .env 文件中，此处不做任何配置或修改。</p>
        </div>

        <div className="settings-section field-grid">
          <label>
            刷新间隔
            <select
              value={refreshIntervalMs}
              onChange={(event) => onRefreshIntervalChange(Number(event.target.value) as RefreshIntervalMs)}
            >
              {REFRESH_INTERVAL_OPTIONS.map((option) => (
                <option key={option} value={option}>{REFRESH_LABELS[option]}</option>
              ))}
            </select>
          </label>
          <label>
            信号冷却时间
            <select
              value={settings?.cooldownMinutes ?? ''}
              disabled={!settings}
              onChange={(event) => applyPatch({ cooldownMinutes: Number(event.target.value) })}
            >
              {COOLDOWN_OPTIONS.map((minutes) => (
                <option key={minutes} value={minutes}>{minutes} 分钟</option>
              ))}
            </select>
          </label>
        </div>

        <div className="settings-section">
          <h3>信号安全</h3>
          <label className="toggle-row">
            <span>数据过期时暂停确认</span>
            <input
              type="checkbox"
              checked={settings?.enforceFreshness ?? true}
              disabled={!settings}
              onChange={(event) => applyPatch({ enforceFreshness: event.target.checked })}
            />
          </label>
          <label className="toggle-row">
            <span>要求 3 个独立板块投票</span>
            <input
              type="checkbox"
              checked={settings?.requireThreeSectors ?? true}
              disabled={!settings}
              onChange={(event) => applyPatch({ requireThreeSectors: event.target.checked })}
            />
          </label>
        </div>

        <div className="drawer-footer" role={status === 'error' ? 'alert' : 'status'} aria-live="polite">
          {status === 'loading' && '正在读取设置…'}
          {status === 'saving' && '正在保存…'}
          {status === 'error' && error}
          {status === 'idle' && settings && `当前规则版本 ${settings.ruleVersion}。设置写入 config/signal-rules.json，立即对下一次刷新生效。`}
        </div>
      </aside>
    </div>
  )
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const selector = 'button:not([disabled]), select:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])'
  return [...container.querySelectorAll<HTMLElement>(selector)].filter((element) => !element.hidden)
}
