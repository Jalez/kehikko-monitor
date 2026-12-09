import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { LOGS_MS, REGISTRY_MS, Sampler, type Deps, type Files } from '../health/sampler.ts'
import { RUN_MARK } from '../src/health/model.ts'

/*
 * The sampler's timer reads files only asynchronously, and only what changed: a registration or a module log is
 * stat'ed on its clock and read again only when its size or time moved. Fixtures only: no real file is read.
 */

const HERE = join(import.meta.dir, '..')
/** The server code that runs on a timer after start: the samplers and the stream's pump. */
const TIMED = [...readdirSync(join(HERE, 'health')).map((name) => join('health', name)), 'live.ts']

describe('nothing on the timer holds the thread', () => {
  test('no synchronous file call, and no import of the synchronous fs module, in the timed server code', () => {
    for (const file of TIMED) {
      const text = readFileSync(join(HERE, file), 'utf8')
      expect({ file, sync: text.match(/\b[a-z]\w*Sync\s*\(/g) ?? [] }).toEqual({ file, sync: [] })
      expect({ file, fs: /from 'node:fs'/.test(text) }).toEqual({ file, fs: false })
    }
  })
})

describe('only what changed is read', () => {
  const NOW = 2_000_000_000_000
  const REG = '/reg'
  const LOGS = '/logs'

  function world() {
    const disk = new Map<string, { text: string; mtimeMs: number }>([
      [`${REG}/kehikot.kanban.json`, { text: JSON.stringify({ url: 'http://127.0.0.1:4180' }), mtimeMs: 1 }],
      [`${REG}/kehikot.diff.json`, { text: JSON.stringify({ url: 'http://127.0.0.1:4190' }), mtimeMs: 1 }],
      [`${LOGS}/modules/kehikot.kanban.log`, { text: `${RUN_MARK}${new Date(NOW - 60_000).toISOString()} ---\nready\n`, mtimeMs: 1 }],
    ])
    const reads: string[] = []
    const stats: string[] = []
    const files: Files = {
      readdir: async (dir) => [...disk.keys()].filter((path) => path.startsWith(`${dir}/`) && !path.slice(dir.length + 1).includes('/')).map((path) => path.slice(dir.length + 1)),
      stat: async (path) => {
        stats.push(path)
        const one = disk.get(path)
        if (!one) throw new Error('ENOENT')
        return { size: one.text.length, mtimeMs: one.mtimeMs }
      },
      readFile: async (path) => {
        reads.push(path)
        const one = disk.get(path)
        if (!one) throw new Error('ENOENT')
        return one.text
      },
    }
    let clock = NOW
    const deps: Deps = {
      now: () => clock,
      env: { KEHIKOT_MODULES_DIR: REG, KEHIKOT_LOGS_DIR: LOGS },
      home: '/nowhere',
      cores: 8,
      memory: 16e9,
      pid: 900,
      files,
      run: async (file) => (file === 'ps' ? '1 0 1000 0:00' : ''),
    }
    return { disk, reads, stats, deps, tick: (ms: number) => (clock += ms) }
  }

  test('first everything; then stats alone while nothing moves; then only the file that changed', async () => {
    const { disk, reads, stats, deps, tick } = world()
    const sampler = new Sampler(deps)
    try {
      const first = await sampler.snapshot()
      expect(first.modules.map((one) => [one.id, one.port])).toEqual([
        ['kehikot.diff', 4190],
        ['kehikot.kanban', 4180],
      ])
      expect(reads.sort()).toEqual([`${LOGS}/modules/kehikot.kanban.log`, `${REG}/kehikot.diff.json`, `${REG}/kehikot.kanban.json`])

      reads.length = 0
      stats.length = 0
      tick(Math.max(REGISTRY_MS, LOGS_MS))
      await sampler.snapshot()
      /* Asked again on their clocks, and nothing moved: stat'ed, not read. */
      expect(stats.length).toBeGreaterThan(0)
      expect(reads).toEqual([])

      disk.set(`${REG}/kehikot.diff.json`, { text: JSON.stringify({ url: 'http://127.0.0.1:4191' }), mtimeMs: 2 })
      disk.delete(`${REG}/kehikot.kanban.json`)
      tick(Math.max(REGISTRY_MS, LOGS_MS))
      const later = await sampler.snapshot()
      expect(reads).toEqual([`${REG}/kehikot.diff.json`])
      expect(later.modules.map((one) => [one.id, one.port])).toEqual([['kehikot.diff', 4191]])
    } finally {
      sampler.stop()
    }
  })
})
