import { SettingsIcon } from './Icons'
import type { DashboardMeta, DashboardProviderMeta } from '../api/dashboard'
import type { AppWorkspace, DashboardMode } from '../lib/preferences'

interface HeaderProps {
  mode: DashboardMode
  /** The top-level application workspace. Omitted for backwards-compatible dashboard-only callers. */
  workspace?: AppWorkspace
  onModeChange: (mode: DashboardMode) => void
  onWorkspaceChange?: (workspace: AppWorkspace) => void
  onOpenSettings: () => void
  meta?: DashboardMeta
  loading: boolean
  error?: string
  failedProviders?: readonly DashboardProviderMeta[]
  staleSince?: string
  wheelMarket?: WheelHeaderMarketState
  opportunityRadarEnabled?: boolean
  opportunityTrendEnabled?: boolean
}

export interface WheelHeaderMarketState {
  readonly loading: boolean
  readonly configured?: boolean
  readonly feed?: string
  readonly marketDataAt?: string
  readonly error?: string
}

export function Header({ mode, workspace: requestedWorkspace, onModeChange, onWorkspaceChange, onOpenSettings, meta, loading, error, failedProviders, staleSince, wheelMarket, opportunityRadarEnabled = false, opportunityTrendEnabled = false }: HeaderProps) {
  const workspace = requestedWorkspace ?? mode
  const isWheel = workspace === 'wheel'
  const isRadar = workspace === 'radar'
  const changeWorkspace = onWorkspaceChange
    ?? ((nextWorkspace: AppWorkspace) => {
      if (nextWorkspace !== 'wheel' && nextWorkspace !== 'radar') onModeChange(nextWorkspace)
    })
  const providerFailures = isWheel || isRadar ? [] : failedProviders?.length
    ? failedProviders
    : (meta?.providers.filter((provider) => !provider.ok) ?? [])
  const updated = isRadar
    ? '由机会页面独立更新'
    : isWheel
    ? wheelMarket?.marketDataAt ? formatEastern(wheelMarket.marketDataAt) : '尚未获取行情'
    : meta ? formatEastern(meta.generatedAt) : '等待真实行情'
  const statusLabel = isRadar
    ? 'Shadow Mode'
    : isWheel
    ? wheelMarket?.loading
      ? '正在读取 Alpaca 只读行情'
      : wheelMarket?.error
        ? '只读行情不可用 · 本地模拟仍可用'
        : wheelMarket?.configured
          ? `Alpaca Paper 只读已连接${wheelMarket.feed ? ` · ${wheelMarket.feed}` : ''}`
          : '本地模拟可用 · Alpaca 未配置'
    : error
      ? (meta ? '连接中断' : '真实行情不可用')
      : loading
        ? (meta ? '正在更新' : '正在连接')
        : meta
          ? (meta.status === 'live' ? '数据正常' : '部分可用')
          : '等待真实行情'
  const bannerCopy = buildBannerCopy({ meta, error, providerFailures, staleSince, wheel: false })
  const providerStatusLabel = providerFailures.length > 0
    ? `${statusLabel}：${providerFailures.map((provider) => `${provider.label} ${provider.message}`).join('；')}。打开设置查看数据源详情`
    : `${statusLabel}。打开设置查看数据源详情`

  return (
    <>
      <header className="topbar">
        <div className="brand-lockup">
          <strong>市场信号雷达</strong>
          <span>本地运行 · 仅供研究</span>
        </div>
        <nav className="mode-switcher" aria-label="应用工作区">
          <button type="button" aria-pressed={workspace === 'quick'} className={workspace === 'quick' ? 'is-active' : ''} onClick={() => changeWorkspace('quick')}>
            快速看板
          </button>
          <button type="button" aria-pressed={workspace === 'advanced'} className={workspace === 'advanced' ? 'is-active' : ''} onClick={() => changeWorkspace('advanced')}>
            全面分析
          </button>
          <button type="button" aria-pressed={workspace === 'personalized'} className={workspace === 'personalized' ? 'is-active' : ''} onClick={() => changeWorkspace('personalized')}>
            个性化决策
          </button>
          <button type="button" aria-pressed={workspace === 'wheel'} className={workspace === 'wheel' ? 'is-active' : ''} onClick={() => changeWorkspace('wheel')}>
            Wheel 工具
          </button>
          {opportunityRadarEnabled && (
            <button type="button" aria-pressed={isRadar} className={isRadar ? 'is-active' : ''} onClick={() => changeWorkspace('radar')}>
              机会雷达
            </button>
          )}
        </nav>
        <div className="header-status">
          <button type="button" className="header-provider-status" aria-label={providerStatusLabel} onClick={onOpenSettings}>
            <i className={`status-dot ${isRadar ? 'status-dot-demo' : isWheel
              ? wheelMarket?.error ? 'status-dot-error' : wheelMarket?.configured ? 'status-dot-live' : 'status-dot-demo'
              : error ? 'status-dot-error' : meta?.status === 'live' ? 'status-dot-live' : 'status-dot-demo'}`} /> {statusLabel}
          </button>
          <span><i className="status-dot" /> {isRadar
            ? opportunityTrendEnabled ? 'SEC 临床 + 收盘后价格趋势' : '仅 SEC 8-K/6-K 临床 topline'
            : isWheel ? '不会提交订单' : meta?.marketSession ?? '状态未知'}</span>
          <span className="header-time">更新：{updated}</span>
          <button className="icon-button" aria-label="打开设置" onClick={onOpenSettings}>
            <SettingsIcon />
          </button>
        </div>
      </header>
      {error && !isWheel && !isRadar && <div className="demo-banner error-banner" role="alert">{bannerCopy}</div>}
    </>
  )
}

function buildBannerCopy({
  meta,
  error,
  providerFailures,
  staleSince,
  wheel,
}: {
  meta?: DashboardMeta
  error?: string
  providerFailures: readonly DashboardProviderMeta[]
  staleSince?: string
  wheel: boolean
}): string {
  const providerCopy = providerFailures.length > 0
    ? ` 提供方诊断：${providerFailures.map((provider) => `${provider.label}：${provider.message}`).join('；')}。`
    : ''
  if (error && wheel) return `自动行情预填不可用：${error}。Wheel 工具仍可手动记录、计算和读取本地历史；请勿将缺少行情时间的记录视为实时确认。${providerCopy}`
  if (error && meta) {
    const staleCopy = staleSince ? `断线于 ${formatEastern(staleSince)}，` : ''
    return `行情连接中断：${error}。${staleCopy}页面仅保留 ${formatEastern(meta.generatedAt)} 的上次成功数据，已过期，请勿据此决策。${providerCopy}`
  }
  if (error) return `真实行情不可用：${error}。当前未展示任何演示行情，请勿据此决策。${providerCopy}`
  if (!meta) return '正在连接本地行情服务并校验真实数据。'
  return `真实行情：核心 ETF 使用 Alpaca 完整 SIP，约延迟 ${meta.delayedByMinutes} 分钟。${providerCopy}规则仍在验证中。`
}

function formatEastern(timestamp: string): string {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'America/New_York',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(new Date(timestamp))
}
