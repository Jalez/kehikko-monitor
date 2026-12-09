import { Fragment, useCallback, useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { bytesSaid, CHECKOUTS_SAID, cpuTimeSaid, groupsOf, totalSaid, whereSaid, type CheckoutsAnswer } from '@/checkouts/model'
import { coreSaid, IDLE_SAID, idleSummary, longSaid, stopSaid, type IdleNow } from '@/health/sessions'
import { callerName } from '@/traffic/model'
import type { CheckoutSize } from 'kehikot-module-protocol'

/**
 * The Checkouts view (read-only): what the open project's worktrees take on the disk, by space — Kehikot's first,
 * those it did not make in one group last — from the module that keeps worktrees; and what each running agent
 * conversation costs, its whole process tree. Read when the view opens and on Read again; never on a clock.
 * There is no Remove here: removing is that module's, under its rules.
 */

export type Read = { state: 'reading' } | { state: 'read'; answer: CheckoutsAnswer } | { state: 'failed'; why: string }

/** Reads `/api/checkouts` for a project while `on` (the view is open): when it opens, the project changes, and on `again`. */
export function useCheckouts(project: string | null, on: boolean): { read: Read; again(): void } {
  const [read, setRead] = useState<Read>({ state: 'reading' })
  const [turn, setTurn] = useState(0)
  useEffect(() => {
    if (!on) return
    let live = true
    setRead({ state: 'reading' })
    void fetch(`/api/checkouts${project ? `?project=${encodeURIComponent(project)}` : ''}`)
      .then((response) => (response.ok ? (response.json() as Promise<CheckoutsAnswer>) : Promise.reject(new Error(`${response.status}`))))
      .then((answer) => live && setRead({ state: 'read', answer }))
      .catch(() => live && setRead({ state: 'failed', why: 'Monitor could not read the checkouts. Read again in a moment.' }))
    return () => {
      live = false
    }
  }, [project, turn, on])
  const again = useCallback(() => setTurn((n) => n + 1), [])
  return { read, again }
}

/**
 * The view: idle agent conversations that keep using the CPU first, live from the health stream (they are what
 * a person can act on now), then the worktrees and every conversation, as read.
 */
export function CheckoutsView({ project, read, onAgain, idle, platform, now = Date.now() }: { project: string | null; read: Read; onAgain(): void; idle?: IdleNow; platform?: string; now?: number }) {
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {idle ? <IdleBusy idle={idle} platform={platform} now={now} checkouts={read.state === 'read' ? read.answer.checkouts : []} /> : null}
      <Checkouts project={project} read={read} onAgain={onAgain} />
    </div>
  )
}

/** "2 idle agent conversations are using 17% of a core (512 MB)", what idle means, and each one: where, its program, its rate now, memory, processes, how long idle, and how to stop it. */
export function IdleBusy({ idle, platform, now, checkouts }: { idle: IdleNow; platform?: string; now: number; checkouts: readonly CheckoutSize[] }) {
  if (!idle.sessions.length) return <p className="text-muted-foreground text-xs" data-idle-none>{IDLE_SAID.none}</p>
  return (
    <section className="min-w-0 space-y-2" aria-label="Idle agent conversations using the CPU" data-idle-busy>
      <h2 className="text-xs font-medium">{idleSummary(idle.sessions, bytesSaid)}</h2>
      <p className="text-muted-foreground text-[11px]">{IDLE_SAID.what}</p>
      <ul className="space-y-2 text-xs">
        {idle.sessions.map((one) => (
          <li key={one.pid} className="min-w-0 rounded-md border p-2" data-idle={one.pid}>
            <p className="flex min-w-0 justify-between gap-2 font-medium">
              <span className="truncate" title={one.cwd ?? undefined}>
                {whereSaid(one.cwd ?? undefined, checkouts)}
              </span>
              <span className="text-muted-foreground shrink-0">{one.program}</span>
            </p>
            {/* Each figure kept on one line ("260 MB", never "260 / MB"); the row wraps between them. */}
            <p className="text-muted-foreground tabular-nums">
              {[`${coreSaid(one.rate)} now`, bytesSaid(one.rss), `${one.processes} process${one.processes === 1 ? '' : 'es'}`, `idle ${longSaid(now - one.idleSince)}`].map((said, i) => (
                <Fragment key={i}>
                  {i ? ' · ' : ''}
                  <span className="whitespace-nowrap">{said}</span>
                </Fragment>
              ))}
            </p>
            <p className="text-muted-foreground">{stopSaid(one, platform, callerName)}</p>
          </li>
        ))}
      </ul>
    </section>
  )
}

function Checkouts({ project, read, onAgain }: { project: string | null; read: Read; onAgain(): void }) {
  if (read.state === 'reading') return <p className="text-muted-foreground text-xs" role="status">Reading…</p>
  if (read.state === 'failed') return <Said line={read.why} onAgain={onAgain} />
  const { answer } = read
  const groups = groupsOf(answer.checkouts)
  return (
    <div className="flex min-w-0 flex-col gap-4" data-checkouts>
      <section className="min-w-0 space-y-2" aria-label="Worktrees">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xs font-medium">{!project ? CHECKOUTS_SAID.noProject : answer.why ?? (groups.length ? totalSaid(groups) : CHECKOUTS_SAID.none)}</h2>
          <Button size="sm" variant="outline" onClick={onAgain}>
            Read again
          </Button>
        </div>
        {groups.map((group) => (
          <div key={group.space?.join('/') ?? ''} className="min-w-0 rounded-md border p-2" data-checkout-group={group.space?.join('/') ?? 'other'}>
            <p className="flex min-w-0 justify-between gap-2 text-xs font-medium">
              <span className="truncate">{group.name}</span>
              <span className="shrink-0 whitespace-nowrap tabular-nums">{bytesSaid(group.bytes)}</span>
            </p>
            <ul className="text-muted-foreground mt-1 space-y-0.5 text-xs">
              {group.folders.map((one) => (
                <li key={one.folder} className="flex min-w-0 justify-between gap-2">
                  <span className="truncate" title={one.folder}>
                    {one.branch ?? one.folder}
                  </span>
                  <span className="shrink-0 tabular-nums">{bytesSaid(one.bytes)}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
        {answer.keeper ? <p className="text-muted-foreground text-[11px]">{CHECKOUTS_SAID.removal(answer.keeper)}</p> : null}
      </section>
      <section className="min-w-0 space-y-1" aria-label="Conversations">
        <h2 className="text-xs font-medium">{answer.conversations.length ? CHECKOUTS_SAID.conversations : CHECKOUTS_SAID.noConversations}</h2>
        <ul className="space-y-0.5 text-xs">
          {answer.conversations.map((one) => (
            /* Wraps: at 200 px the figures go under the name instead of pushing the row wider than the container. */
            <li key={one.pid} className="flex min-w-0 flex-wrap justify-between gap-x-2" data-conversation={one.pid}>
              <span className="min-w-0 truncate">
                {one.where} <span className="text-muted-foreground">({one.program})</span>
              </span>
              <span className="text-muted-foreground min-w-0 tabular-nums">
                {bytesSaid(one.rss)} · {cpuTimeSaid(one.cpu)} · {one.processes} process{one.processes === 1 ? '' : 'es'}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}

function Said({ line, onAgain }: { line: string; onAgain(): void }) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs" role="status">
      <span className="text-muted-foreground">{line}</span>
      <Button size="sm" variant="outline" onClick={onAgain}>
        Read again
      </Button>
    </div>
  )
}
