/**
 * Browser half of the MiniMax quota plugin.
 *
 * One entry, one slot: a pill under the composer that carries both windows of
 * the coding plan — the rolling 5h one and the weekly one — and a popover with
 * the bars and reset countdowns. The pill only renders while the session's
 * model is a MiniMax model, because only those runs spend the plan.
 *
 * The quota itself comes from the Host half: the page posts to one route and
 * gets the numbers back. The MiniMax API key never reaches a browser.
 */

window.__ModuleLoader__.load({
  id: 'dsh-minimax-quota',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState, useSyncExternalStore } = React

    /**
     * `createPortal` keeps the popover outside the composer's clipping box; the
     * docked composer contains fixed children, so an in-flow panel would clip.
     */
    let createPortal
    try {
      createPortal = require('react-dom').createPortal
    } catch {
      createPortal = undefined
    }

    /** Locale namespace and route the Host half answers on; keep in step with `index.js`. */
    const NS = 'dsh-minimax-quota'
    const ROUTE = '/plugins/dsh-minimax-quota/quota'

    /** Idle refresh interval, matching the Host cache window. */
    const REFRESH_MS = 5 * 60 * 1000
    /** A refresh that resolves in 80ms would read as "nothing happened"; keep the spinner up. */
    const MIN_LOADING_MS = 1000
    /** A hung route must not leave the pill loading forever. */
    const REQUEST_TIMEOUT_MS = 15_000
    /** The popover's countdowns are recomputed this often while it is open. */
    const TICK_MS = 30_000
    /** Popover geometry: gap above the pill and the viewport margin. */
    const GAP = 8
    const MARGIN = 8
    const WIDTH = 260

    const MESSAGES = {
      en: {
        'pill': 'MiniMax 5h {fiveHour}% · week {week}%',
        'loading': 'MiniMax …',
        'unavailable': 'MiniMax n/a',
        'title': 'MiniMax quota',
        'close': 'Close',
        'refresh': 'Refresh',
        'refreshing': 'Refreshing…',
        'window5h': '5h limit',
        'windowWeek': 'Weekly limit',
        'used': '{used}% used of 100%',
        'reset.minutes': 'Resets in {n} min',
        'reset.hours': 'Resets in {n} h',
        'reset.hoursMinutes': 'Resets in {h} h {m} min',
        'reset.days': 'Resets in {n} d',
        'reset.daysHours': 'Resets in {d} d {h} h',
        'reset.done': 'Reset',
        'updated': 'Updated {time}',
        'failed': 'Failed: {reason}',
        'error.noKey': 'No MiniMax API key. Set MINIMAX_CN_API_KEY or MINIMAX_API_KEY in Models settings.',
        'error.unauthorized': 'The page is not signed in to this Harness. Reload the page and try again.',
      },
      zh: {
        'pill': 'MiniMax 5h {fiveHour}% · 周 {week}%',
        'loading': 'MiniMax …',
        'unavailable': 'MiniMax n/a',
        'title': 'MiniMax 额度',
        'close': '关闭',
        'refresh': '刷新',
        'refreshing': '刷新中…',
        'window5h': '5h 限额',
        'windowWeek': '周限额',
        'used': '总额度 100% · 已用 {used}%',
        'reset.minutes': '{n} 分钟后重置',
        'reset.hours': '{n} 小时后重置',
        'reset.hoursMinutes': '{h} 小时 {m} 分钟后重置',
        'reset.days': '{n} 天后重置',
        'reset.daysHours': '{d} 天 {h} 小时后重置',
        'reset.done': '已重置',
        'updated': '更新时间: {time}',
        'failed': '获取失败: {reason}',
        'error.noKey': '未找到 MiniMax API key。请在 Models 设置里配置 MINIMAX_CN_API_KEY 或 MINIMAX_API_KEY。',
        'error.unauthorized': '页面未通过本 Harness 的认证。请刷新页面后重试。',
      },
    }

    /**
     * The shared quota state. `quota` is the last good answer and survives a
     * failed refresh; `loading` is separate so a background refresh keeps the
     * numbers on screen instead of blanking them.
     */
    const IDLE = {
      loading: false,
      quota: null,
      error: '',
      code: '',
      defaultModel: null,
      loaded: false,
    }
    let state = IDLE
    let inflight
    let queuedForce = false
    const listeners = new Set()

    const publish = (next) => {
      state = { ...state, ...next }
      for (const listener of [...listeners]) listener()
    }

    const subscribe = (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    }

    const snapshot = () => state
    const useQuota = () => useSyncExternalStore(subscribe, snapshot)

    /** Blocks until the minimum loading window has elapsed. */
    const holdFor = async (started) => {
      const left = MIN_LOADING_MS - (Date.now() - started)
      if (left > 0) await new Promise((resolve) => { setTimeout(resolve, left) })
    }

    /** One request to the Host half; `force` skips the Host cache. */
    const request = async (force) => {
      const started = Date.now()
      publish({ loading: true })
      const controller = new AbortController()
      const timer = setTimeout(() => { controller.abort() }, REQUEST_TIMEOUT_MS)
      try {
        const response = await fetch(ROUTE, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ refresh: force }),
          signal: controller.signal,
        })
        const text = await response.text()
        let payload
        try {
          payload = text === '' ? undefined : JSON.parse(text)
        } catch {
          payload = undefined
        }
        // The trust fence answers with a status and no body; say so instead of a parse error.
        if (response.status === 401 || response.status === 403) {
          publish({ code: 'unauthorized', error: `HTTP ${String(response.status)}` })
          return
        }
        if (!response.ok) throw new Error(payload?.error ?? `HTTP ${String(response.status)}`)
        if (payload === undefined) throw new Error(`HTTP ${String(response.status)}`)
        publish({ defaultModel: payload.defaultModel ?? null, loaded: true })
        if (payload.ok !== true) {
          publish({ code: String(payload.code ?? 'failed'), error: String(payload.error ?? 'unknown error') })
          return
        }
        if (force) await holdFor(started)
        publish({ quota: payload.quota, error: '', code: '' })
      } catch (error) {
        if (force) await holdFor(started)
        publish({
          code: 'failed',
          error: error instanceof Error ? error.message : String(error),
          loaded: true,
        })
      } finally {
        clearTimeout(timer)
        publish({ loading: false })
      }
    }

    /**
     * Ask the Host for the plan's quota. A forced read is never swallowed by an
     * automatic one already in flight: it runs again once that one settles.
     */
    const load = async (force) => {
      if (inflight !== undefined) {
        if (force) queuedForce = true
        return inflight
      }
      inflight = (async () => {
        try {
          await request(force)
        } finally {
          inflight = undefined
        }
        if (queuedForce) {
          queuedForce = false
          await load(true)
        }
      })()
      return inflight
    }

    /** Only a MiniMax model spends the MiniMax plan. */
    const isMiniMax = (picked) => {
      if (!picked) return false
      const provider = String(picked.provider ?? '').toLowerCase()
      const model = String(picked.model ?? '').toLowerCase()
      return provider.startsWith('minimax') || model.startsWith('minimax')
    }

    /** High usage is the bad direction, so the level follows the worse window. */
    const level = (used5h, usedWeekly) => {
      const worst = Math.max(used5h, usedWeekly)
      if (worst >= 50) return 'high'
      if (worst >= 20) return 'mid'
      return 'low'
    }

    /** "3 小时 4 分钟后重置" / "5 天 18 小时后重置", shaped like the MiniMax console. */
    const untilReset = (t, resetAt, now) => {
      const ms = resetAt - now
      if (!resetAt || ms <= 0) return t('reset.done')
      const minutes = Math.floor(ms / 60_000)
      if (minutes < 60) return t('reset.minutes', { n: minutes })
      const hours = Math.floor(minutes / 60)
      if (hours < 24) {
        const rest = minutes % 60
        return rest ? t('reset.hoursMinutes', { h: hours, m: rest }) : t('reset.hours', { n: hours })
      }
      const days = Math.floor(hours / 24)
      const rest = hours % 24
      return rest ? t('reset.daysHours', { d: days, h: rest }) : t('reset.days', { n: days })
    }

    /** The failure in the page's own language; unknown upstream text is shown as it came. */
    const failureText = (t, view) => {
      if (view.code === 'no-key') return t('error.noKey')
      if (view.code === 'unauthorized') return t('error.unauthorized')
      return t('failed', { reason: view.error })
    }

    /** A slot entry that names a locale always receives `t`; keep rendering if a build stops injecting it. */
    const localized = (Component) => (props) => h(Component, {
      ...props,
      t: typeof props.t === 'function' ? props.t : (key) => key,
    })

    /** One window of the plan: title, bar, then used share and reset countdown on one line. */
    function Window({ t, title, used, resetAt, now }) {
      const tone = level(used, 0)
      return h('div', { className: 'mmq-section' },
        h('div', { className: 'mmq-section-title' }, title),
        h('div', {
          className: 'mmq-bar',
          'data-level': tone,
          role: 'progressbar',
          'aria-valuemin': 0,
          'aria-valuemax': 100,
          'aria-valuenow': used,
          'aria-label': title,
        }, h('div', { className: 'mmq-bar-fill', style: { width: `${String(used)}%` } })),
        h('div', { className: 'mmq-section-meta' },
          h('span', { className: 'mmq-used', 'data-level': tone }, t('used', { used })),
          h('span', { className: 'mmq-reset' }, untilReset(t, resetAt, now))))
    }

    /** The popover: both windows, the last update time, and a refresh action. */
    function QuotaPanel({ t, view, panelRef, floating, geometry, onRefresh, onClose }) {
      const quota = view.quota
      const body = [
        // An invisible row holding the widest text this panel can ever show, so the
        // width stays fixed while the numbers change instead of jumping per value.
        h('div', { className: 'mmq-sizer', 'aria-hidden': true, key: 'sizer' },
          h('span', null, t('used', { used: 100 })),
          h('span', null, t('reset.daysHours', { d: 99, h: 23 }))),
      ]
      if (view.error !== '') {
        body.push(h('div', { className: 'mmq-error', key: 'error' }, failureText(t, view)))
      }
      if (quota !== null) {
        const now = Date.now()
        body.push(h(Window, { key: '5h', t, title: t('window5h'), used: quota.used5h, resetAt: quota.reset5h, now }))
        body.push(h(Window, { key: 'week', t, title: t('windowWeek'), used: quota.usedWeekly, resetAt: quota.resetWeekly, now }))
        body.push(h('div', { className: 'mmq-updated', key: 'updated' },
          t('updated', { time: new Date(quota.updatedAt).toLocaleTimeString() })))
      }

      return h('div', {
        ref: panelRef,
        className: floating ? 'mmq-panel mmq-panel--floating' : 'mmq-panel mmq-panel--anchored',
        style: floating && geometry !== null
          ? { left: `${String(geometry.left)}px`, bottom: `${String(geometry.bottom)}px` }
          : undefined,
        role: 'dialog',
        'aria-label': t('title'),
      },
        h('div', { className: 'mmq-panel-header' },
          h('span', { className: 'mmq-panel-title' }, t('title')),
          h('button', {
            type: 'button',
            className: 'mmq-panel-action',
            disabled: view.loading,
            onClick: onRefresh,
          }, view.loading ? t('refreshing') : t('refresh')),
          h('button', {
            type: 'button',
            className: 'mmq-panel-close',
            'aria-label': t('close'),
            title: t('close'),
            onClick: onClose,
          }, '×')),
        h('div', { className: 'mmq-panel-body' }, body))
    }

    /**
     * The pill under the composer, with its popover above it.
     * @param props - slot props: locale `t` and the model-selection projection.
     */
    function QuotaEntry({ t, useProjection }) {
      const selection = useProjection('modelSelection')
      const view = useQuota()
      const anchor = useRef(null)
      const button = useRef(null)
      const panel = useRef(null)
      const [open, setOpen] = useState(false)
      const [geometry, setGeometry] = useState(null)
      const [, setTick] = useState(0)

      // The projection is empty until the session records a selection or its first
      // request, so a preset default model is only known from the Host's answer.
      const picked = selection?.next ?? selection?.lastUsed ?? null
      const visible = isMiniMax(picked) || (picked === null && isMiniMax(view.defaultModel))

      // One read on mount learns the default model; idle refresh keeps the numbers current.
      useEffect(() => {
        void load(false)
      }, [])

      useEffect(() => {
        if (!visible) {
          setOpen(false)
          return undefined
        }
        const timer = setInterval(() => { void load(false) }, REFRESH_MS)
        return () => { clearInterval(timer) }
      }, [visible])

      // Countdowns are computed at render time, so an open popover re-renders on a tick.
      useEffect(() => {
        if (!open) return undefined
        const timer = setInterval(() => { setTick((value) => value + 1) }, TICK_MS)
        return () => { clearInterval(timer) }
      }, [open])

      /**
       * Align the popover's right edge with the pill's right edge, 8px above it,
       * and keep it there while the window resizes, the page scrolls, or the
       * panel's own width changes. The width is the panel's own: CSS sizes it to
       * its content between a base and the viewport, and this only positions it.
       */
      useEffect(() => {
        if (!open || createPortal === undefined) return undefined
        const measure = () => {
          const node = button.current
          if (node === null) return
          const rect = node.getBoundingClientRect()
          const width = panel.current?.getBoundingClientRect().width ?? WIDTH
          const left = Math.min(
            Math.max(rect.right - width, MARGIN),
            Math.max(window.innerWidth - width - MARGIN, MARGIN),
          )
          setGeometry({ left, bottom: Math.max(window.innerHeight - rect.top + GAP, MARGIN) })
        }
        measure()
        window.addEventListener('resize', measure)
        window.addEventListener('scroll', measure, true)
        const observer = typeof ResizeObserver === 'function' && panel.current !== null
          ? new ResizeObserver(measure)
          : null
        observer?.observe(panel.current)
        return () => {
          window.removeEventListener('resize', measure)
          window.removeEventListener('scroll', measure, true)
          observer?.disconnect()
        }
      }, [open, view.quota, view.loading, view.error])

      /** Escape, an outside pointer press, and an outside keyboard activation dismiss the popover. */
      useEffect(() => {
        if (!open) return undefined
        const onPointer = (event) => {
          const target = event.target
          if (!(target instanceof Node)) return
          if (anchor.current?.contains(target) === true) return
          if (panel.current?.contains(target) === true) return
          setOpen(false)
        }
        const onKey = (event) => {
          if (event.key === 'Escape') setOpen(false)
        }
        document.addEventListener('pointerdown', onPointer)
        document.addEventListener('click', onPointer, true)
        document.addEventListener('keydown', onKey)
        return () => {
          document.removeEventListener('pointerdown', onPointer)
          document.removeEventListener('click', onPointer, true)
          document.removeEventListener('keydown', onKey)
        }
      }, [open])

      const refresh = useCallback(() => { void load(true) }, [])

      if (!visible) return null

      const quota = view.quota
      const text = quota !== null
        ? t('pill', { fiveHour: quota.used5h, week: quota.usedWeekly })
        : view.loading ? t('loading') : t('unavailable')
      const floating = createPortal !== undefined && geometry !== null
      const popover = open
        ? h(QuotaPanel, {
          t,
          view,
          panelRef: panel,
          floating,
          geometry,
          onRefresh: refresh,
          onClose: () => { setOpen(false) },
        })
        : null

      return h('div', { className: 'mmq-anchor', ref: anchor },
        h('button', {
          ref: button,
          type: 'button',
          className: 'mmq-pill',
          'data-level': quota === null ? 'none' : level(quota.used5h, quota.usedWeekly),
          'aria-busy': view.loading ? 'true' : 'false',
          'aria-haspopup': 'dialog',
          'aria-expanded': open ? 'true' : 'false',
          title: t('title'),
          onClick: (event) => {
            event.preventDefault()
            event.stopPropagation()
            setOpen((value) => !value)
          },
        }, text),
        popover !== null && floating ? createPortal(popover, document.body) : popover)
    }

    const CSS = `
.mmq-anchor {
  position: relative;
  display: inline-flex;
  align-items: center;
}
.mmq-pill {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 8px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  cursor: pointer;
  font: inherit;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  line-height: 1;
  white-space: nowrap;
}
.mmq-pill:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.mmq-panel {
  display: flex;
  flex-direction: column;
  width: max-content;
  min-width: 260px;
  max-width: calc(100vw - 16px);
  overflow: hidden;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  box-shadow: 0 8px 24px rgb(0 0 0 / 12%);
  font-size: 13px;
  line-height: 1.6;
}
.mmq-panel--floating {
  position: fixed;
  z-index: 60;
}
.mmq-panel--anchored {
  position: absolute;
  right: 0;
  bottom: calc(100% + 8px);
  z-index: 30;
}
.mmq-panel-header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  white-space: nowrap;
}
.mmq-panel-title {
  flex: 1;
  font-weight: 600;
}
.mmq-panel-action,
.mmq-panel-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 24px;
  padding: 0 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
  font: inherit;
  font-size: 12px;
}
.mmq-panel-action:disabled {
  cursor: default;
  opacity: 0.6;
}
.mmq-panel-close {
  width: 24px;
  padding: 0;
  font-size: 16px;
  line-height: 1;
}
.mmq-panel-action:hover:not(:disabled),
.mmq-panel-close:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.mmq-panel-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-height: min(420px, calc(100vh - 96px));
  overflow: auto;
  padding: 10px 12px 12px;
}
.mmq-section {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.mmq-section-title {
  font-weight: 600;
}
.mmq-bar {
  display: block;
  flex: none;
  width: 100%;
  height: 8px;
  box-sizing: border-box;
  overflow: hidden;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-3);
}
.mmq-bar-fill {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: var(--mmq-tone, var(--dsw-alias-brand-primary));
}
/* Tier colours live on the bar only, toned down toward the neutral label colour. */
.mmq-bar[data-level="low"] {
  --mmq-tone: color-mix(in srgb, var(--dsw-alias-state-success-primary) 50%, var(--dsw-alias-label-tertiary));
}
.mmq-bar[data-level="mid"] {
  --mmq-tone: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 50%, var(--dsw-alias-label-tertiary));
}
.mmq-bar[data-level="high"] {
  --mmq-tone: color-mix(in srgb, var(--dsw-alias-state-error-primary) 55%, var(--dsw-alias-label-tertiary));
}
.mmq-sizer {
  display: flex;
  gap: 8px;
  height: 0;
  overflow: hidden;
  visibility: hidden;
  white-space: nowrap;
}
.mmq-section-meta {
  display: flex;
  align-items: baseline;
  gap: 8px;
  white-space: nowrap;
  color: var(--dsw-alias-label-secondary);
}
.mmq-used {
  font-variant-numeric: tabular-nums;
}
.mmq-reset,
.mmq-updated {
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
}
.mmq-error {
  width: 0;
  min-width: 100%;
  color: var(--dsw-alias-state-error-primary);
  overflow-wrap: anywhere;
}
`

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { en: MESSAGES.en, zh: MESSAGES.zh }), 'dsh-minimax-quota: dictionaries')

        ctx.effect(() => {
          const style = document.createElement('style')
          style.dataset.dshMinimaxQuota = ''
          style.textContent = CSS
          document.head.append(style)
          return () => { style.remove() }
        }, 'dsh-minimax-quota: styles')

        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'dsh-minimax-quota',
          order: 5,
          locale: NS,
        }, localized(QuotaEntry)))
      },
    }
  },
})
