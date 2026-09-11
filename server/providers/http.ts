export async function fetchJson(url: URL | string, init: RequestInit = {}, timeoutMs = 15_000): Promise<unknown> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)
  const abortFromCaller = () => controller.abort(init.signal?.reason)
  init.signal?.addEventListener('abort', abortFromCaller, { once: true })
  if (init.signal?.aborted) abortFromCaller()

  try {
    const response = await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        ...init.headers,
      },
    })

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`)
    }

    return await response.json()
  } finally {
    clearTimeout(timeout)
    init.signal?.removeEventListener('abort', abortFromCaller)
  }
}

export function safeErrorMessage(error: unknown): string {
  if (error instanceof DOMException && error.name === 'AbortError') return '请求超时'
  if (error instanceof Error) {
    return error.message
      .replace(/(^|[?&\s])((?:api[_-]?key|access[_-]?token|token|secret|key))=[^&\s]+/gim, '$1$2=***')
      .replace(/\b(APCA-API-(?:KEY-ID|SECRET-KEY))\s*:\s*\S+/gi, '$1: ***')
  }
  return '未知错误'
}
