/**
 * Host half of the MiniMax quota plugin.
 *
 * The browser cannot read the MiniMax API key, and the key must not reach a
 * page, so the single quota call lives here. The page posts to one JSON route
 * and gets the two windows back: the used share of the rolling 5h window and of
 * the weekly one, plus when each resets.
 *
 * The route asks the `connection` service for a rejection first, the same
 * trust fence the shipped HTTP routes use: the Host/Origin check defeats
 * cross-site calls and DNS rebinding, and browser authentication gates every
 * caller before any key is spent.
 */

/** Cordis function-plugin name. */
export const name = 'dsh-minimax-quota'

/** The route carrier and the trust fence; credentials stay optional. */
export const inject = ['webServer', 'connection']

/** Where the browser half posts one quota request. */
const ROUTE = '/plugins/dsh-minimax-quota/quota'

/** MiniMax runs two deployments; the credential decides which one answers. */
const ENDPOINTS = {
  'minimax-cn': 'https://api.minimaxi.com',
  'minimax': 'https://api.minimax.io',
}

/** Credential reference and environment variable per deployment. */
const CREDENTIALS = {
  'minimax-cn': 'MINIMAX_CN_API_KEY',
  'minimax': 'MINIMAX_API_KEY',
}

/** pi-ai stores an interactive login under this record scope. */
const RECORD_SCOPE = 'llm-pi-ai'

/** A cached answer is reused for this long unless the caller asks for a refresh. */
const CACHE_MS = 5 * 60 * 1000

/** One quota request is a single upstream call; anything larger is not one. */
const MAX_BODY_BYTES = 4 * 1024

/** The upstream call gives up after this long. */
const TIMEOUT_MS = 10_000

/** MiniMax answers HTTP 200 for business errors; these codes are the auth ones. */
const AUTH_CODES = new Set([1004, 2049])

/** Machine-readable failure kinds; the page turns them into its own language. */
const NO_KEY = 'no-key'
const BAD_RESPONSE = 'bad-response'

class Unauthorized extends Error {}

/** A failure the page can translate, carrying the upstream text as detail. */
class QuotaError extends Error {
  constructor(code, detail) {
    super(detail ?? code)
    this.code = code
  }
}

/** JSON response; quota answers are live facts, so they are never cached. */
function sendJson(res, status, payload) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(payload))
}

/** Collect a bounded request body as UTF-8 text; null past the ceiling. */
async function readBoundedBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.byteLength
    if (size > MAX_BODY_BYTES) {
      req.resume()
      return null
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, size).toString('utf8')
}

/** The API reports the remaining share of the plan; the console shows the used share. */
function usedPercent(remaining) {
  const left = Number(remaining)
  // A missing share would read as "nothing used"; that is a broken answer, not zero.
  if (!Number.isFinite(left)) throw new QuotaError(BAD_RESPONSE, 'missing remaining percent')
  return Math.max(0, Math.min(100, 100 - left))
}

/** The first string field that looks like a key inside a stored credential record. */
function keyFromRecord(record) {
  if (typeof record !== 'object' || record === null) return undefined
  const candidates = [record.key, record.apiKey, record.token, record.value]
  const payload = record.payload
  if (typeof payload === 'object' && payload !== null) {
    candidates.push(payload.key, payload.apiKey, payload.token, payload.value)
  }
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim() !== '') return candidate.trim()
  }
  return undefined
}

/**
 * Every candidate key, most authoritative first: environment, then the stored
 * credential reference, then a stored login record. A key that is rejected falls
 * through to the next candidate, so a stale credential cannot mask a rotated key.
 */
async function candidateKeys(ctx) {
  const credentials = ctx.get('credentials')
  const found = []
  const seen = new Set()
  const push = (integration, key) => {
    const trimmed = typeof key === 'string' ? key.trim() : ''
    if (trimmed === '') return
    const id = `${integration}:${trimmed}`
    if (seen.has(id)) return
    seen.add(id)
    found.push({ integration, key: trimmed })
  }

  for (const [integration, reference] of Object.entries(CREDENTIALS)) {
    push(integration, process.env[reference])
    if (credentials === undefined) continue
    try {
      const hit = await credentials.resolve(reference)
      push(integration, hit?.value)
    } catch {
      // A credential provider that cannot answer leaves the other candidates.
    }
    try {
      const record = await credentials.readRecord(`${RECORD_SCOPE}/${integration}`)
      push(integration, keyFromRecord(record))
    } catch {
      // Same: one unreadable record must not hide the rest.
    }
  }
  return found
}

/** Calls the official quota endpoint: GET {base}/v1/token_plan/remains */
async function fetchQuota(base, key) {
  const response = await fetch(`${base}/v1/token_plan/remains`, {
    headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })

  const body = await response.text()
  let data
  try {
    data = body ? JSON.parse(body) : undefined
  } catch {
    data = undefined
  }
  const code = data?.base_resp?.status_code
  const message = data?.base_resp?.status_msg
  if (response.status === 401 || (typeof code === 'number' && AUTH_CODES.has(code))) {
    throw new Unauthorized(message ?? `HTTP ${String(response.status)}`)
  }
  if (!response.ok) throw new Error(message ?? `HTTP ${String(response.status)}`)
  if (!data) throw new QuotaError(BAD_RESPONSE, 'unparsable response')
  if (typeof code === 'number' && code !== 0) throw new Error(message ?? `API error ${String(code)}`)

  const remain = Array.isArray(data.model_remains) ? data.model_remains[0] : undefined
  if (!remain) throw new QuotaError(BAD_RESPONSE, 'no model_remains entry')

  const now = Date.now()
  const reset = (at, remains) => {
    const absolute = Number(at)
    if (Number.isFinite(absolute) && absolute > 0) return absolute
    const left = Number(remains)
    return Number.isFinite(left) && left > 0 ? now + left : 0
  }

  return {
    used5h: usedPercent(remain.current_interval_remaining_percent),
    usedWeekly: usedPercent(remain.current_weekly_remaining_percent),
    reset5h: reset(remain.end_time, remain.remains_time),
    resetWeekly: reset(remain.weekly_end_time, remain.weekly_remains_time),
    updatedAt: now,
  }
}

/** Reads the plan's quota with the first key that answers. */
async function loadQuota(ctx) {
  const candidates = await candidateKeys(ctx)
  let failure = new QuotaError(NO_KEY)
  for (const candidate of candidates) {
    const base = ENDPOINTS[candidate.integration]
    if (!base) continue
    try {
      return await fetchQuota(base, candidate.key)
    } catch (error) {
      if (!(error instanceof Unauthorized)) throw error
      failure = error
    }
  }
  throw failure
}

/**
 * Register the quota route.
 * @param ctx - Host context carrying the route carrier and the trust fence.
 */
export function apply(ctx) {
  const connection = ctx.get('connection')

  /** The last successful answer, reused inside the cache window. */
  let cached
  /** The in-flight upstream call, so concurrent requests share one request. */
  let pending

  const read = async (force) => {
    if (pending !== undefined) {
      // A forced read must not be swallowed by an automatic one already running.
      try { await pending } catch { /* the retry below reports the failure */ }
      if (!force && cached !== undefined) return cached
    }
    if (!force && cached !== undefined && Date.now() - cached.updatedAt < CACHE_MS) return cached
    pending = (async () => {
      try {
        cached = await loadQuota(ctx)
        return cached
      } finally {
        pending = undefined
      }
    })()
    return pending
  }

  /**
   * The model a session uses before it records a selection of its own. The page
   * has no selection to read until the first request, so it falls back to this.
   */
  const defaultModel = () => {
    const selection = ctx.get('agentDefaultModel')?.currentSelection()
    if (selection === undefined || selection === null) return null
    const { provider, model } = selection
    return typeof provider === 'string' && typeof model === 'string' ? { provider, model } : null
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: ROUTE,
    handler: async (req, res) => {
      if (connection !== undefined) {
        const rejection = connection.requestRejection({ headers: req.headers })
        if (rejection !== undefined) {
          res.statusCode = rejection
          res.end()
          return
        }
      }
      if (req.method !== 'POST') {
        res.statusCode = 405
        res.setHeader('allow', 'POST')
        res.end()
        return
      }
      let body
      try {
        body = await readBoundedBody(req)
      } catch {
        sendJson(res, 400, { ok: false, error: 'request body unreadable' })
        return
      }
      if (body === null) {
        sendJson(res, 413, { ok: false, error: 'request body is too large' })
        return
      }
      let input
      try {
        input = body === '' ? {} : JSON.parse(body)
      } catch {
        sendJson(res, 400, { ok: false, error: 'request body must be JSON' })
        return
      }
      if (typeof input !== 'object' || input === null) {
        sendJson(res, 400, { ok: false, error: 'request body must be a JSON object' })
        return
      }
      try {
        sendJson(res, 200, {
          ok: true,
          quota: await read(input.refresh === true),
          defaultModel: defaultModel(),
        })
      } catch (error) {
        sendJson(res, 200, {
          ok: false,
          code: error instanceof QuotaError ? error.code : 'failed',
          error: error instanceof Error ? error.message : String(error),
          defaultModel: defaultModel(),
        })
      }
    },
  }), `dsh-minimax-quota: POST ${ROUTE}`)
}
