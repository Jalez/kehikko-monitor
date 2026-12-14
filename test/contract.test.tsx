import { afterEach, describe, expect, test } from 'bun:test'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { resetServerStanding } from 'kehikot-module-protocol/client'
import { eventFrame } from 'kehikot-module-protocol/serve'

import { HEALTH_EVENTS, NETWORK_EVENTS, makeStream, stopPumps, type Sources } from '../live.ts'
import { HealthView } from '../src/view/health.tsx'
import { judged, type Snapshot } from '../src/health/model.ts'
import { emptyNet, type NetSnapshot } from '../src/health/network.ts'
import { useHealth } from '../src/wire/use-health.ts'
import { useNetwork } from '../src/wire/use-network.ts'
import { snapshotOf } from './health-fixtures.ts'

/**
 * The contract between Monitor's server and its page: the REAL stream (`makeStream`, as `doors.ts` mounts it),
 * served over real HTTP as server-sent events, into the REAL page client (`subscribe` in the hooks) and the
 * REAL Health view. Only the samplers (what is measured) are fake. If the server and the page ever drift
 * apart — an event's shape, an address, a delta merged wrongly — the charts get no points and this fails.
 */

const NOW = Date.now()
const SEC = (n: number) => n * 1000

/**
 * A page's `fetch`, over Bun's own: the browser's wire, with the page's own address to resolve against.
 * The page reads its streams with it (the protocol's `StreamSource`, 2.152.0), so the stream here is
 * the page's real client end to end.
 */
const realFetch = globalThis.fetch
function fetchAt(pageUrl: string): typeof fetch {
  return ((input: RequestInfo | URL, init?: RequestInit) =>
    realFetch(input instanceof Request ? input : new URL(String(input), pageUrl), init)) as typeof fetch
}

/** Bun serving what `doors()` would: the stream door's emit as `text/event-stream`. */
function serve(sources: Sources, every = 25) {
  const stream = makeStream(() => sources, { health: every, network: every })
  const server = Bun.serve({
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      let close = () => {}
      const body = new ReadableStream({
        start(controller) {
          const encoder = new TextEncoder()
          const opened = stream('GET', url.pathname, url.searchParams, (data, name) => controller.enqueue(encoder.encode(eventFrame(data, name))), null)
          if (!opened) return controller.error(new Error('not a stream'))
          if (!('close' in opened)) return controller.error(new Error('refused'))
          controller.enqueue(encoder.encode(': open\n\n'))
          close = opened.close
        },
        cancel: () => close(),
      })
      return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
    },
  })
  return server
}

const grow = (s: Snapshot, steps = 1): Snapshot => ({
  ...s,
  at: s.at + steps * SEC(5),
  modules: s.modules.map((m) => {
    if (!m.running) return m
    const points = [...m.points, ...Array.from({ length: steps }, (_, i) => ({ at: s.at + (i + 1) * SEC(5), cpu: 0.4, rss: 2e8 }))]
    return { ...m, points, now: points.at(-1) ?? null }
  }),
})

const net = (at: number, count: number): NetSnapshot => ({
  ...emptyNet(), at, down: 1000, up: 10, interfaces: ['en0'], every: 2,
  points: Array.from({ length: count }, (_, i) => ({ at: at - (count - 1 - i) * SEC(2), down: 1000 + i, up: 10 })),
})

function Page() {
  const health = useHealth(true, false)
  const network = useNetwork(true, false)
  return <HealthView snapshot={health.snapshot} judged={judged(health.snapshot, NOW)} problem={health.problem} now={NOW} net={network.net} netProblem={network.problem} box={{ width: 600, height: 700 }} />
}

afterEach(() => {
  cleanup()
  stopPumps()
  globalThis.fetch = realFetch
  /* What this page learnt of its server is the page's, not the next test file's. */
  resetServerStanding()
})

/** How many points a chart holds: the keyboard walks it from its last point to its first. */
const pointsIn = (testId: string): number => {
  const plot = screen.getByTestId(`${testId}-plot`).firstElementChild as HTMLElement
  return plot.tabIndex === 0 ? 1 : 0
}

describe.each([['/app'], ['/app/'], ['/app/?kehikot=1']])('the real server into the real page, framed at %s', (entry) => {
  test('Memory and Network charts receive points from the first event, and from each one after', async () => {
    let health = snapshotOf(NOW)
    let network = net(NOW, 20)
    const server = serve({ health: async () => health, network: async () => network })
    globalThis.fetch = fetchAt(`http://127.0.0.1:${server.port}${entry}`)
    render(<Page />)
    try {
      await waitFor(() => expect(screen.getByTestId('tile-memory-value').textContent).toBe('960 MB'), { timeout: 2000 })
      expect(pointsIn('tile-memory')).toBe(1)
      await waitFor(() => expect(screen.getByTestId('tile-network-plot').firstElementChild?.getAttribute('tabindex')).toBe('0'), { timeout: 2000 })
      /* A new sample arrives as a delta: the charts follow it, and the number moves. */
      health = grow(health, 1)
      await waitFor(() => expect(screen.getByTestId('tile-memory-value').textContent).not.toBe('960 MB'), { timeout: 2000 })
      expect(pointsIn('tile-memory')).toBe(1)
    } finally {
      /* The page lets go of its streams before the server goes: a stream dropped under a mounted page is the server gone. */
      cleanup()
      server.stop(true)
    }
  })
})

function Counts() {
  const health = useHealth(true, false)
  const network = useNetwork(true, false)
  const kanban = health.snapshot.modules.find((m) => m.id === 'kehikot.kanban')
  return <p data-testid="counts">{`${kanban?.points.length ?? 0}:${network.net.points.length}:${health.problem ?? ''}${network.problem ?? ''}`}</p>
}

const counts = () => screen.getByTestId('counts').textContent

describe('what the page holds as the stream goes on', () => {
  test('nothing changed: the charts keep their points, nothing blanks, and no problem is said', async () => {
    const health = snapshotOf(NOW)
    const network = net(NOW, 20)
    const server = serve({ health: async () => health, network: async () => network }, 20)
    globalThis.fetch = fetchAt(`http://127.0.0.1:${server.port}/app/`)
    render(<Counts />)
    try {
      await waitFor(() => expect(counts()).toBe('6:20:'), { timeout: 2000 })
      await new Promise((resolve) => setTimeout(resolve, 200)) /* ten ticks, none with news */
      expect(counts()).toBe('6:20:')
    } finally {
      /* The page lets go of its streams before the server goes: a stream dropped under a mounted page is the server gone. */
      cleanup()
      server.stop(true)
    }
  })

  test('deltas add points once; a reconnect (the snapshot again) replaces the history rather than doubling it', async () => {
    let health = snapshotOf(NOW)
    let network = net(NOW, 20)
    const server = serve({ health: async () => health, network: async () => network }, 20)
    globalThis.fetch = fetchAt(`http://127.0.0.1:${server.port}/app/`)
    render(<Counts />)
    const visibility = (state: 'hidden' | 'visible') => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
      act(() => void document.dispatchEvent(new Event('visibilitychange')))
    }
    try {
      await waitFor(() => expect(counts()).toBe('6:20:'), { timeout: 2000 })
      health = grow(health, 2)
      network = net(network.at + SEC(4), 22)
      await waitFor(() => expect(counts()).toBe('8:22:'), { timeout: 2000 })
      /* Hidden, then shown: the streams open again and are sent the whole. The pump has moved on meanwhile. */
      visibility('hidden')
      health = grow(health, 1)
      visibility('visible')
      await waitFor(() => expect(counts()).toBe('9:22:'), { timeout: 2000 })
      await new Promise((resolve) => setTimeout(resolve, 150))
      expect(counts()).toBe('9:22:')
    } finally {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
      cleanup()
      server.stop(true)
    }
  })

  test('a fresh start, with a source that pushes into the histories it handed out: every delta still adds its points', async () => {
    /* The real sampler did this: its rings were pushed into after a snapshot held them, so the pump's
       last snapshot already had the new point, every delta was empty, and a page opened on a fresh
       start (whose first event has no points yet) kept empty CPU and Memory charts. */
    const health: Snapshot = { ...snapshotOf(NOW), modules: snapshotOf(NOW).modules.map((m) => ({ ...m, points: [] as Snapshot['modules'][number]['points'] })) }
    const network = net(NOW, 0)
    const server = serve({ health: async () => health, network: async () => network }, 20)
    globalThis.fetch = fetchAt(`http://127.0.0.1:${server.port}/app`)
    render(<Counts />)
    const sample = (n: number) => {
      health.at = NOW + n * SEC(5)
      for (const m of health.modules) if (m.running) m.points.push({ at: health.at, cpu: 0.1, rss: 1e8 })
      network.at = NOW + n * SEC(2)
      network.points.push({ at: network.at, down: 1, up: 1 })
    }
    try {
      await waitFor(() => expect(counts()).toBe('0:0:'), { timeout: 2000 })
      sample(1)
      await waitFor(() => expect(counts()).toBe('1:1:'), { timeout: 2000 })
      sample(2)
      sample(3)
      await waitFor(() => expect(counts()).toBe('3:3:'), { timeout: 2000 })
    } finally {
      /* The page lets go of its streams before the server goes: a stream dropped under a mounted page is the server gone. */
      cleanup()
      server.stop(true)
    }
  })

  test('the addresses the page follows are the server\'s, and absolute', async () => {
    const { EVENTS } = await import('../src/wire/use-health.ts')
    const { NET_EVENTS } = await import('../src/wire/use-network.ts')
    expect([EVENTS, NET_EVENTS]).toEqual([HEALTH_EVENTS, NETWORK_EVENTS])
  })
})
