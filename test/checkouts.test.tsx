import { journeys } from '../behaviour/steps.ts'
import { afterEach, describe, expect, test } from 'bun:test'
import { cleanup, render, screen } from '@testing-library/react'
import type { CheckoutSize } from 'kehikot-module-protocol'

import { readCheckouts, type ReadDeps } from '../checkouts/read.ts'
import { answer, CHECKOUTS } from '../doors.ts'
import { Screen } from '../src/app.tsx'
import { CHECKOUTS_SAID, conversationCosts, groupsOf, NOT_KEHIKOTS, parseCwds, totalSaid, whereSaid } from '../src/checkouts/model.ts'
import { parseNamedPs } from '../src/health/sessions.ts'
import { headerItems, type HeaderState } from '../src/header.ts'
import type { Host } from '../src/wire/use-kehikot.ts'

const { journey, runJourneys } = journeys('checkouts.test.tsx.feature')

/*
 * Checkouts (read-only): sizes per space from the module that keeps worktrees, and each running agent
 * conversation's process-tree cost. Nothing here removes.
 */

afterEach(cleanup)

const GB = 1024 ** 3
const sizes: CheckoutSize[] = [
  { folder: '/p-worktrees/auth', branch: 'space/auth', space: ['auth'], spaceName: 'Auth', bytes: 2 * GB, measuredAt: 1 },
  { folder: '/p-worktrees/auth/login', branch: 'space/auth/login', space: ['auth', 'login'], spaceName: 'Auth › Login', bytes: GB, measuredAt: 1 },
  { folder: '/p-other/x', branch: 'x', space: null, spaceName: '', bytes: 3 * GB, measuredAt: 1 },
  { folder: '/p-other/y', branch: 'y', space: null, spaceName: '', bytes: null, measuredAt: null },
]

describe('the model', () => {
  journey('I inspect checkout usage', 'the largest spaces come first', function* () {
    const groups = groupsOf(sizes)
    yield
    expect(groups.map((one) => one.name)).toEqual(['Auth', 'Auth › Login', NOT_KEHIKOTS])
    expect(groups[2]!.bytes).toBe(3 * GB)
    expect(groups[2]!.unmeasured).toBe(1)
    expect(totalSaid(groups)).toBe('4 worktrees take 6 GB (1 not measured yet)')
  })

  test('each agent conversation with everything it started, named by the space it works in', () => {
    const procs = parseNamedPs(['  10     1  1000   1:00.00 01:00:00 /usr/local/bin/claude', '  11    10  2000   0:30.00 59:00 node', '  12    11   500   0:10.00 00:10 bun', '  20     1  4000   2:00.00 1-02:00:00 codex', '  21    20   100   0:01.00 05:00 claude', '  30     1  9000  10:00.00 3-00:00:00 Safari'].join('\n'))
    const cwds = parseCwds('p10\nn/p-worktrees/auth/login/src\np20\nn/elsewhere/repo\n')
    const costs = conversationCosts(procs, cwds, sizes)
    expect(costs.map((one) => [one.program, one.where, one.processes, one.rss, one.cpu])).toEqual([
      /* codex's tree includes the claude it started: one conversation, not two. */
      ['codex', 'repo', 2, 4100 * 1024, 121],
      ['claude', 'Auth › Login', 3, 3500 * 1024, 100],
    ])
    expect(whereSaid(undefined, sizes)).toBe('unknown folder')
  })
})

describe('reading', () => {
  /* No real process is ever listed: the processes are a fixture, as the sampler's one ps would say them. */
  const stub = (said: Partial<ReadDeps>): ReadDeps => ({ run: async () => '', procs: async () => [], ...said })

  test('with no keeper running, no sizes, and how to get the module that keeps worktrees', async () => {
    const read = await readCheckouts('/p', stub({ find: (async () => ({ ok: false, why: 'Nothing here provides checkouts.keeper (keeps the worktrees on this computer).' })) as never }))
    expect(read).toEqual({ keeper: null, why: CHECKOUTS_SAID.noKeeper, checkouts: [], conversations: [] })
  })

  test('conversations come from the sampler’s processes; ps is never run here, lsof only for the folders', async () => {
    const ran: string[] = []
    const read = await readCheckouts(
      null,
      stub({
        run: async (file, args) => (ran.push(`${file} ${args.join(' ')}`), file === 'lsof' ? 'p10\nn/w/spare\n' : ''),
        procs: async () => parseNamedPs('10 1 1000 1:00.00 01:00:00 claude\n11 10 1000 0:01.00 01:00:00 node'),
      }),
    )
    expect(read.conversations).toMatchObject([{ pid: 10, program: 'claude', where: 'spare', processes: 2 }])
    expect(ran).toEqual(['lsof -a -d cwd -p 10 -Fpn'])
  })

  test('the sizes are asked of the keeper’s sizes route, as this module, for the project', async () => {
    const asked: unknown[] = []
    const read = await readCheckouts(
      '/p',
      stub({
        find: (async () => ({ ok: true, provider: { module: 'kehikot.worktrees', name: 'Worktrees', placed: null, descriptor: { name: 'Worktrees', remove: '/api/keeper/remove', sizes: '/api/keeper/sizes' } } })) as never,
        fetch: (async (module: string, path: string, init: RequestInit, options: { from: string }) => {
          asked.push([module, path, JSON.parse(String(init.body)), options.from])
          return { ok: true, response: Response.json({ checkouts: sizes }) }
        }) as never,
      }),
    )
    expect(asked).toEqual([['kehikot.worktrees', '/api/keeper/sizes', { project: '/p' }, 'kehikot.monitor']])
    expect(read.keeper).toBe('Worktrees')
    expect(read.checkouts).toHaveLength(4)
  })

  test('the keeper’s remove route is never called', async () => {
    const paths: string[] = []
    await readCheckouts(
      '/p',
      stub({
        find: (async () => ({ ok: true, provider: { module: 'k.k', name: 'K', placed: null, descriptor: { name: 'K', remove: '/api/r', sizes: '/api/s' } } })) as never,
        fetch: (async (_m: string, path: string) => (paths.push(path), { ok: true, response: Response.json({ checkouts: [] }) })) as never,
      }),
    )
    expect(paths).toEqual(['/api/s'])
  })

  test('the door reads for an absolute project folder only', async () => {
    const was = CHECKOUTS.read
    const got: (string | null)[] = []
    CHECKOUTS.read = async (project) => (got.push(project), { keeper: null, why: null, checkouts: [], conversations: [] })
    try {
      expect((await answer('GET', '/api/checkouts', new URLSearchParams('project=/p'), null, null))?.status).toBe(200)
      await answer('GET', '/api/checkouts', new URLSearchParams('project=relative'), null, null)
      expect((await answer('POST', '/api/checkouts', new URLSearchParams(), null, null))?.status).toBe(405)
      expect(got).toEqual(['/p', null])
    } finally {
      CHECKOUTS.read = was
    }
  })
})

describe('the view', () => {
  const host = (over: Partial<Host> = {}): Host => ({ where: 'hosted', projectPath: '/p', theme: 'light', header: () => {}, request: async () => ({}), ...over })
  const state: HeaderState = { view: 'checkouts', range: 5, style: 'lines', paused: false, caller: null, callers: [] }
  const traffic = { calls: [], budgets: [], limits: null, processes: null, problem: null, gap: false, at: 1 } as never

  test('the header sets nothing up; the view lists by space with sizes and conversations, and offers no Remove', () => {
    expect(headerItems(state).map((one) => one.id)).toEqual(['view'])
    render(
      <Screen
        host={host()}
        traffic={traffic}
        items={headerItems(state)}
        state={state}
        order={[]}
        filter={{ by: null, text: '' }}
        checkouts={{ read: { state: 'read', answer: { keeper: 'Worktrees', why: null, checkouts: sizes, conversations: [{ pid: 10, program: 'claude', where: 'Auth › Login', processes: 3, rss: GB, cpu: 90 }] } }, again: () => {} }}
      />,
    )
    expect(screen.getByText('4 worktrees take 6 GB (1 not measured yet)')).toBeTruthy()
    expect(screen.getByText(NOT_KEHIKOTS)).toBeTruthy()
    expect(screen.getByText(/Removing a worktree is Worktrees’s/)).toBeTruthy()
    expect(document.querySelector('[data-conversation="10"]')!.textContent).toContain('1 GB · 2 min of CPU · 3 processes')
    expect(screen.queryByRole('button', { name: /remove/i })).toBeNull()
  })
})

runJourneys()
