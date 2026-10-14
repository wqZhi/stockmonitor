export type DashboardMode = 'quick' | 'advanced' | 'personalized'
export type AppWorkspace = DashboardMode | 'wheel' | 'radar' | 'dip' | 'plan'

export const DASHBOARD_MODE_STORAGE_KEY = 'market-signal-radar:dashboard-mode:v1'
export const APP_WORKSPACE_STORAGE_KEY = 'market-signal-radar:workspace:v1'

export function parseDashboardMode(value: string | null): DashboardMode {
  return value === 'advanced' || value === 'personalized' ? value : 'quick'
}

export function parseAppWorkspace(value: string | null): AppWorkspace {
  if (value === 'wheel' || value === 'radar' || value === 'dip' || value === 'plan') return value
  return parseDashboardMode(value)
}

export function readDashboardMode(): DashboardMode {
  if (typeof window === 'undefined') return 'quick'

  try {
    return parseDashboardMode(window.localStorage.getItem(DASHBOARD_MODE_STORAGE_KEY))
  } catch {
    return 'quick'
  }
}

export function saveDashboardMode(mode: DashboardMode): void {
  try {
    window.localStorage.setItem(DASHBOARD_MODE_STORAGE_KEY, mode)
  } catch {
    // The mode still works for the current session if storage is unavailable.
  }
}

export function readAppWorkspace(): AppWorkspace {
  if (typeof window === 'undefined') return 'quick'

  try {
    const storedWorkspace = window.localStorage.getItem(APP_WORKSPACE_STORAGE_KEY)
    if (storedWorkspace !== null) return parseAppWorkspace(storedWorkspace)
    return readDashboardMode()
  } catch {
    return 'quick'
  }
}

export function saveAppWorkspace(workspace: AppWorkspace): void {
  try {
    window.localStorage.setItem(APP_WORKSPACE_STORAGE_KEY, workspace)
    if (workspace !== 'wheel' && workspace !== 'radar') window.localStorage.setItem(DASHBOARD_MODE_STORAGE_KEY, workspace)
  } catch {
    // The workspace still works for the current session if storage is unavailable.
  }
}

export const REFRESH_INTERVAL_STORAGE_KEY = 'market-signal-radar:refresh-interval-ms:v1'
export const REFRESH_INTERVAL_OPTIONS = [5_000, 15_000, 60_000] as const
export type RefreshIntervalMs = (typeof REFRESH_INTERVAL_OPTIONS)[number]

const DEFAULT_REFRESH_INTERVAL_MS: RefreshIntervalMs = 15_000

export function parseRefreshIntervalMs(value: string | null): RefreshIntervalMs {
  const parsed = Number(value)
  return (REFRESH_INTERVAL_OPTIONS as readonly number[]).includes(parsed)
    ? (parsed as RefreshIntervalMs)
    : DEFAULT_REFRESH_INTERVAL_MS
}

export function readRefreshIntervalMs(): RefreshIntervalMs {
  if (typeof window === 'undefined') return DEFAULT_REFRESH_INTERVAL_MS

  try {
    return parseRefreshIntervalMs(window.localStorage.getItem(REFRESH_INTERVAL_STORAGE_KEY))
  } catch {
    return DEFAULT_REFRESH_INTERVAL_MS
  }
}

export function saveRefreshIntervalMs(intervalMs: RefreshIntervalMs): void {
  try {
    window.localStorage.setItem(REFRESH_INTERVAL_STORAGE_KEY, String(intervalMs))
  } catch {
    // The interval still works for the current session if storage is unavailable.
  }
}
