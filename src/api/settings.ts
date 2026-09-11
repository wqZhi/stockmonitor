export interface SettingsPayload {
  ruleVersion: string
  cooldownMinutes: number
  enforceFreshness: boolean
  requireThreeSectors: boolean
}

export interface SettingsPatch {
  cooldownMinutes?: number
  enforceFreshness?: boolean
  requireThreeSectors?: boolean
}

interface SettingsResponse {
  success: boolean
  settings?: SettingsPayload
  error?: string
}

export async function fetchSettings(): Promise<SettingsPayload> {
  const response = await fetch('/api/settings', { headers: { Accept: 'application/json' } })
  const payload = await response.json() as SettingsResponse
  if (!response.ok || !payload.success || !payload.settings) {
    throw new Error(payload.error ?? '无法读取设置')
  }
  return payload.settings
}

export async function saveSettings(patch: SettingsPatch): Promise<SettingsPayload> {
  const response = await fetch('/api/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  })
  const payload = await response.json() as SettingsResponse
  if (!response.ok || !payload.success || !payload.settings) {
    throw new Error(payload.error ?? '保存设置失败')
  }
  return payload.settings
}
