import { describe, expect, test } from 'bun:test'

import { EVERY_MS, LISTEN_MS, Sampler, type Deps } from '../health/sampler.ts'

/*
 * A cold sample (the `health` tool's first call after Monitor sat unwatched) waits for the slowest of its
 * spawns, not for their sum: `ps`, `lsof` and the heavy-work scan's own `ps` start together. Fixtures only.
 */

const NOW = 2_000_000_000_000
const SLOW_MS = 40

function world(listening = 'p500\nn127.0.0.1:4180\n') {
  let clock = NOW
  let running = 0
  let most = 0
  let table = ['1 0 1000 0:00', '500 1 2048 0:00.10', '900 1 4096 0:00.10']
  const ran: string[] = []
  const deps: Deps = {
    now: () => clock,
    env: { KEHIKOT_MODULES_DIR: '/reg', KEHIKOT_LOGS_DIR: '/logs' },
    home: '/nowhere',
    cores: 8,
    memory: 16e9,
    pid: 900,
    files: {
      readdir: async (dir) => (dir === '/reg' ? ['kehikot.kanban.json'] : []),
      stat: async () => ({ size: 1, mtimeMs: 1 }),
      readFile: async () => JSON.stringify({ url: 'http://127.0.0.1:4180' }),
    },
    run: async (file, args) => {
      ran.push(`${file} ${args.join(' ')}`)
      most = Math.max(most, ++running)
      await new Promise((resolve) => setTimeout(resolve, SLOW_MS))
      running--
      if (file === 'lsof') return listening
      return args.includes('pid=,ppid=,pcpu=,args=') ? table.map((line) => `${line.split(' ').slice(0, 2).join(' ')} 0.0 /bin/sleep 1`).join('\n') : table.join('\n')
    },
  }
  return {
    deps,
    ran,
    most: () => most,
    tick: (ms: number) => (clock += ms),
    drop: (pid: number) => (table = table.filter((line) => !line.startsWith(`${pid} `))),
  }
}

describe('a sample starts its spawns together', () => {
  test('cold: ps, lsof and the heavy-work ps run at once, so the sample takes about one of them', async () => {
    const { deps, ran, most } = world()
    const sampler = new Sampler(deps)
    try {
      const started = performance.now()
      const snap = await sampler.snapshot()
      const took = performance.now() - started
      expect(ran.filter((one) => one.startsWith('ps -A')).length).toBe(2)
      expect(ran.filter((one) => one.startsWith('lsof -nP')).length).toBe(1)
      expect(most()).toBe(3)
      /* Serial, three spawns took at least 3 × SLOW_MS. */
      expect(took).toBeLessThan(2 * SLOW_MS)
      expect(snap.modules.find((one) => one.id === 'kehikot.kanban')).toMatchObject({ port: 4180, running: true })
    } finally {
      sampler.stop()
    }
  })

  test('a server gone since lsof was read: lsof again, after the ps that saw it go', async () => {
    const { deps, ran, tick, drop } = world()
    const sampler = new Sampler(deps)
    try {
      await sampler.snapshot()
      tick(EVERY_MS)
      ran.length = 0
      await sampler.snapshot()
      /* Nothing gone, and before LISTEN_MS: no lsof. */
      expect(ran.filter((one) => one.startsWith('lsof'))).toEqual([])
      drop(500)
      tick(EVERY_MS)
      ran.length = 0
      await sampler.snapshot()
      expect(EVERY_MS * 2).toBeLessThan(LISTEN_MS)
      expect(ran.filter((one) => one.startsWith('lsof'))).toHaveLength(1)
      expect(ran.findIndex((one) => one.startsWith('lsof'))).toBeGreaterThan(ran.findIndex((one) => one.startsWith('ps -A -o pid=,ppid=,rss=')))
    } finally {
      sampler.stop()
    }
  })

  test('ps failing still says why, and waits for what it started', async () => {
    const { deps, ran } = world()
    const failing: Deps = { ...deps, run: async (file, args, ms) => (file === 'ps' && args.includes('pid=,ppid=,rss=,time=,etime=,comm=') ? Promise.reject(new Error('no ps')) : deps.run(file, args, ms)) }
    const sampler = new Sampler(failing)
    try {
      const snap = await sampler.snapshot()
      expect(snap.why).toContain('no ps')
      expect(ran.filter((one) => one.startsWith('lsof'))).toHaveLength(1)
    } finally {
      sampler.stop()
    }
  })

  test('every spawn failing (ps for the sample and for the heavy scan, lsof): the sample still answers, with why', async () => {
    const { deps, ran } = world()
    const broken: Deps = {
      ...deps,
      run: async (file, args) => {
        ran.push(`${file} ${args.join(' ')}`)
        throw new Error(`no ${file}`)
      },
    }
    const sampler = new Sampler(broken)
    try {
      const snap = await sampler.snapshot()
      expect(snap.why).toContain('no ps')
      expect(snap.outside).toEqual([])
      /* Both ps were tried: the failure of the heavy scan's own is its own, not the sample's. */
      expect(ran.filter((one) => one.startsWith('ps -A'))).toHaveLength(2)
    } finally {
      sampler.stop()
    }
  })
})
