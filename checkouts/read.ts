import { execFile } from 'node:child_process'

import { CHECKOUTS_KEEPER, checkoutSizesResult, type CheckoutSize } from 'kehikot-module-protocol'
import { fetchService, findService } from 'kehikot-module-protocol/serve'

import { SAMPLER } from '../health/sampler.ts'
import { ID } from '../manifest.ts'
import { conversationCosts, noSizesSaid, parseCwds, type CheckoutsAnswer, type ConversationCost, type NamedProc } from '../src/checkouts/model.ts'

/**
 * Checkouts, read on the page's ask (never on a clock): the sizes of a project's worktrees from the module that
 * keeps them (`checkouts.keeper`'s `sizes`, protocol 2.127.0, asked as this module's server), and each running agent
 * conversation's process tree from the health sampler's own `ps` (no `ps` of its own) and its working folder from
 * `lsof`. Figures only: no command line is kept or said beyond the agent program's own name. Nothing here removes or
 * measures a folder.
 */

export type { CheckoutsAnswer }

export interface ReadDeps {
  /** Run a program: its output. Rejects when it could not be run and said nothing. */
  run(file: string, args: readonly string[], timeoutMs: number): Promise<string>
  /** This computer's processes, from the sampler's latest `ps` (taken now when it is stale). */
  procs(): Promise<readonly NamedProc[]>
  find?: typeof findService
  fetch?: typeof fetchService
}

const run: ReadDeps['run'] = (file, args, timeoutMs) =>
  new Promise((resolve, reject) =>
    execFile(file, [...args], { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' }, (error, stdout) => (error && !stdout ? reject(error) : resolve(stdout))),
  )

export const READ_DEPS: ReadDeps = { run, procs: () => SAMPLER.processes() }

async function sizes(project: string, deps: ReadDeps): Promise<Pick<CheckoutsAnswer, 'keeper' | 'why' | 'checkouts'>> {
  const found = await (deps.find ?? findService)(CHECKOUTS_KEEPER, { module: ID, project })
  if (!found.ok) return { keeper: null, why: noSizesSaid(found.why), checkouts: [] }
  const { module, name, descriptor } = found.provider
  const asked = await (deps.fetch ?? fetchService)(module, descriptor.sizes, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ project }) }, { from: ID })
  if (!asked.ok) return { keeper: name, why: asked.why, checkouts: [] }
  const read = checkoutSizesResult.safeParse(await asked.response.json().catch(() => null))
  return read.success ? { keeper: name, why: null, checkouts: read.data.checkouts } : { keeper: name, why: `${name} did not say the sizes.`, checkouts: [] }
}

async function conversations(checkouts: readonly CheckoutSize[], deps: ReadDeps): Promise<ConversationCost[]> {
  const procs = await deps.procs().catch(() => [])
  const first = conversationCosts(procs, new Map(), checkouts)
  if (!first.length) return []
  const cwds = parseCwds(await deps.run('lsof', ['-a', '-d', 'cwd', '-p', first.map((one) => one.pid).join(','), '-Fpn'], 10_000).catch(() => ''))
  return conversationCosts(procs, cwds, checkouts)
}

export async function readCheckouts(project: string | null, deps: ReadDeps = READ_DEPS): Promise<CheckoutsAnswer> {
  const said = project ? await sizes(project, deps) : { keeper: null, why: null, checkouts: [] }
  return { ...said, conversations: await conversations(said.checkouts, deps) }
}
