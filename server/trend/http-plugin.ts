import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Plugin } from 'vite'

import type { TrendDetailDto, TrendListDto, TrendStatusDto } from '../../src/api/trend.ts'
import { TrendReadError, type TrendListInput } from './read-service.ts'

const LOCAL_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])

export interface TrendHttpService {
  readonly getStatus: (now?: string) => TrendStatusDto | Promise<TrendStatusDto>
  readonly list: (input: TrendListInput) => TrendListDto | Promise<TrendListDto>
  readonly getDetail: (id: string) => TrendDetailDto | undefined | Promise<TrendDetailDto | undefined>
}

export interface TrendHttpPluginOptions {
  readonly enabled: boolean
  readonly service: TrendHttpService
  readonly now?: () => Date
}

export function trendHttpPlugin(options: TrendHttpPluginOptions): Plugin {
  const now = options.now ?? (() => new Date())
  return {
    name: 'market-signal-radar-trend-api',
    configureServer(server) {
      server.middlewares.use('/api/trends', async (request, response) => {
        if (!options.enabled) {
          writeError(response, 404, 'FEATURE_DISABLED', '趋势机会功能已关闭')
          return
        }
        if (request.method !== 'GET') {
          writeError(response, 405, 'METHOD_NOT_ALLOWED', '趋势机会接口只支持 GET 请求')
          return
        }
        const originError = validateSameOrigin(request)
        if (originError) {
          writeError(response, 403, 'ORIGIN_FORBIDDEN', originError)
          return
        }
        try {
          const route = parseRoute(request.url)
          if (route.kind === 'STATUS') {
            writeJson(response, 200, { success: true, data: await options.service.getStatus(now().toISOString()) })
            return
          }
          if (route.kind === 'LIST') {
            writeJson(response, 200, { success: true, data: await options.service.list(route.input) })
            return
          }
          const detail = await options.service.getDetail(route.id)
          if (!detail) {
            writeError(response, 404, 'NOT_FOUND', '趋势机会不存在')
            return
          }
          writeJson(response, 200, { success: true, data: detail })
        } catch (error) {
          if (error instanceof HttpRequestError) {
            writeError(response, error.status, 'INVALID_REQUEST', error.message)
          } else if (error instanceof TrendReadError && error.code === 'INVALID_CURSOR') {
            writeError(response, 400, 'INVALID_CURSOR', 'cursor 无效')
          } else if (error instanceof TrendReadError) {
            writeError(response, 400, 'INVALID_REQUEST', error.message)
          } else {
            writeError(response, 500, 'INTERNAL_ERROR', '读取趋势机会失败，请稍后重试')
          }
        }
      })
    },
  }
}

type Route = Readonly<{ kind: 'STATUS' }>
  | Readonly<{ kind: 'LIST'; input: TrendListInput }>
  | Readonly<{ kind: 'DETAIL'; id: string }>

class HttpRequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
    this.name = 'HttpRequestError'
  }
}

function parseRoute(raw: string | undefined): Route {
  const requestTarget = raw ?? '/'
  const rawPath = requestTarget.split(/[?#]/, 1)[0] ?? '/'
  if (rawPath.includes('%') || rawPath.includes('//')) {
    throw new HttpRequestError(400, '趋势机会路径无效')
  }
  const parsed = new URL(requestTarget, 'http://local.invalid')
  if (parsed.hash) throw new HttpRequestError(400, '趋势机会请求不能包含片段')
  const segments = parsed.pathname.split('/').filter(Boolean)
  if (segments.length === 0) return Object.freeze({ kind: 'LIST', input: parseListQuery(parsed.searchParams) })
  if (segments.length === 1 && segments[0] === 'status') {
    if (parsed.search) throw new HttpRequestError(400, '趋势机会状态不能包含查询参数')
    return Object.freeze({ kind: 'STATUS' })
  }
  if (segments.length === 1) {
    if (parsed.search) throw new HttpRequestError(400, '趋势机会详情不能包含查询参数')
    return Object.freeze({ kind: 'DETAIL', id: parseId(segments[0] ?? '') })
  }
  throw new HttpRequestError(400, '趋势机会接口不存在')
}

function parseListQuery(params: URLSearchParams): TrendListInput {
  const allowed = ['lifecycle', 'limit', 'cursor'] as const
  if ([...params.keys()].some((key) => !allowed.includes(key as typeof allowed[number]))
    || allowed.some((key) => params.getAll(key).length > 1)) {
    throw new HttpRequestError(400, '趋势列表包含未知或重复查询参数')
  }
  const lifecycle = params.get('lifecycle') ?? 'ACTIVE'
  if (lifecycle !== 'ACTIVE' && lifecycle !== 'CLOSED') throw new HttpRequestError(400, 'lifecycle 只支持 ACTIVE 或 CLOSED')
  const rawLimit = params.get('limit') ?? '20'
  if (!/^\d+$/.test(rawLimit)) throw new HttpRequestError(400, 'limit 必须是 1–100 的整数')
  const limit = Number(rawLimit)
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new HttpRequestError(400, 'limit 必须是 1–100 的整数')
  const cursor = params.get('cursor')
  if (cursor !== null && !/^[A-Za-z0-9_-]{4,512}$/.test(cursor)) throw new HttpRequestError(400, 'cursor 无效')
  return Object.freeze({ lifecycle, limit, ...(cursor === null ? {} : { cursor }) })
}

function parseId(raw: string): string {
  let decoded: string
  try { decoded = decodeURIComponent(raw) } catch { throw new HttpRequestError(400, '趋势 ID 无效') }
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(decoded)) throw new HttpRequestError(400, '趋势 ID 无效')
  return decoded
}

function validateSameOrigin(request: IncomingMessage): string | undefined {
  const fetchSite = request.headers['sec-fetch-site']
  if (Array.isArray(fetchSite) || fetchSite?.toLowerCase() === 'cross-site') return '跨站请求不能读取趋势机会'
  const origin = request.headers.origin
  if (origin === undefined) return undefined
  const host = request.headers.host
  if (Array.isArray(origin) || !host || Array.isArray(host) || host.trim() !== host
    || !isLocalAuthority(host)) return '趋势机会请求必须来自当前应用同源页面'
  try {
    const secure = Boolean((request.socket as { encrypted?: boolean } | undefined)?.encrypted)
    const expected = new URL(`${secure ? 'https:' : 'http:'}//${host}`)
    const actual = new URL(origin)
    if (origin !== actual.origin || actual.origin !== expected.origin) return '趋势机会请求必须来自当前应用同源页面'
  } catch {
    return '趋势机会请求必须来自当前应用同源页面'
  }
  return undefined
}

function isLocalAuthority(host: string): boolean {
  try {
    const parsed = new URL(`http://${host}`)
    return LOCAL_HOSTNAMES.has(parsed.hostname.toLowerCase())
  } catch {
    return false
  }
}

function writeError(response: ServerResponse, status: number, code: string, message: string): void {
  writeJson(response, status, { success: false, error: { code, message } })
}

function writeJson(response: ServerResponse, status: number, payload: unknown): void {
  response.statusCode = status
  response.setHeader('Content-Type', 'application/json; charset=utf-8')
  response.setHeader('Cache-Control', 'no-store')
  response.end(JSON.stringify(payload))
}
