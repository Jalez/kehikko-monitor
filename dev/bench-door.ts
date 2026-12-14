#!/usr/bin/env bun
/**
 * Times this module's MCP door (POST /mcp) the way an agent reaches it, over HTTP:
 *
 *   bun run dev/bench-door.ts [module dir] [cold calls]   # default: this checkout, 3
 *
 * It starts `serve.ts` from the module dir (default: this checkout) on a free port, in a scratch
 * environment (HOME and every KEHIKOT_* location in a temp folder, no host origin), so nothing on
 * this computer is read or registered, and stops that one process by its pid when done.
 *
 * What it times:
 * - `tools/list`, back to back.
 * - `health`, first call: the sampler is cold and everything is due (registry, ps, lsof, logs,
 *   the heavy-work scan, the provider lookup). This is the call an agent makes after Monitor sat
 *   unwatched, and the one the app's performance recording caught at 104 ms.
 * - `health`, cold again: each call 36 s after the last, past the sampler's 30 s watch, so every one
 *   waits for a fresh sample as the first did (the registry and lsof are due again too).
 * - `health`, warm: back to back, answered from the sample held.
 */
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const dir = resolve(process.argv[2] ?? join(import.meta.dirname, '..'))
const COLD = Number(process.argv[3] ?? 3)
/* Past WATCH_MS (30 s) and the sampler's last 5 s tick, so the next call finds nothing fresh. */
const GAP_MS = 36_000

const freePort = () =>
  new Promise<number>((done) => {
    const server = createServer()
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as { port: number }).port
      server.close(() => done(port))
    })
  })

const scratch = mkdtempSync(join(tmpdir(), 'monitor-bench-'))
for (const sub of ['modules', 'logs', 'versions', 'installed']) mkdirSync(join(scratch, sub), { recursive: true })
const port = await freePort()
const env: Record<string, string> = { ...(process.env as Record<string, string>) }
for (const name of Object.keys(env)) if (name.startsWith('KEHIKOT_') || name.startsWith('KEHIKKO_')) delete env[name]
Object.assign(env, {
  HOME: scratch,
  PORT: String(port),
  KEHIKOT_MODULES_DIR: join(scratch, 'modules'),
  KEHIKOT_LOGS_DIR: join(scratch, 'logs'),
  KEHIKOT_FRAME_DB: join(scratch, 'frame.sqlite'),
  KEHIKOT_VERSIONS_DIR: join(scratch, 'versions'),
  KEHIKOT_INSTALLS_DIR: join(scratch, 'installed'),
  KEHIKOT_OFFICIAL_CACHE: join(scratch, 'official-modules.json'),
})

const child = spawn('bun', ['run', 'serve.ts'], { cwd: dir, env, stdio: ['ignore', 'ignore', 'inherit'] })
const origin = `http://127.0.0.1:${port}`
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))

let id = 0
async function rpc(method: string, params?: unknown): Promise<{ ms: number; body: any }> {
  const started = performance.now()
  const res = await fetch(`${origin}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) })
  const body = await res.json()
  return { ms: performance.now() - started, body }
}
const health = () => rpc('tools/call', { name: 'health', arguments: {} })

const stats = (ms: number[]) => {
  const sorted = [...ms].sort((a, b) => a - b)
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!
  return `n=${ms.length} p50=${at(0.5).toFixed(1)} p95=${at(0.95).toFixed(1)} max=${sorted.at(-1)!.toFixed(1)} ms`
}

try {
  for (let i = 0; ; i++) {
    if (i > 200) throw new Error('the module did not start')
    try {
      if ((await fetch(`${origin}/healthz`)).ok) break
    } catch {}
    await sleep(50)
  }
  await rpc('initialize')

  const list: number[] = []
  for (let i = 0; i < 50; i++) list.push((await rpc('tools/list')).ms)

  const first = await health()
  if (first.body.result?.isError) console.error('health said an error:', first.body.result.content[0].text)

  const cold: number[] = []
  for (let i = 0; i < COLD; i++) {
    await sleep(GAP_MS)
    cold.push((await health()).ms)
  }

  const warm: number[] = []
  for (let i = 0; i < 50; i++) warm.push((await health()).ms)

  console.log(`module: ${dir}`)
  console.log(`tools/list            ${stats(list)}`)
  console.log(`health, first (cold)  ${first.ms.toFixed(1)} ms`)
  console.log(`health, cold again    ${stats(cold)}`)
  console.log(`health, warm          ${stats(warm)}`)
} finally {
  child.kill('SIGTERM')
  rmSync(scratch, { recursive: true, force: true })
}
