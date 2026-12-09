import { useEffect, useMemo } from 'react'
import { LIMITS, activityItemSchema, type ActivityItem } from 'kehikot-module-protocol'

import { whereSaid } from './checkouts/model.ts'
import { outsideSaid, outsideWhat, type Outside } from './health/heavy.ts'
import { BAD_FOR_MS, type Quality } from './health/quality.ts'
import { IDLE, coreSaid, processViewer, type IdleNow } from './health/sessions.ts'
import { callerName } from './traffic/model.ts'

/**
 * What Monitor puts in the person's Inbox, reported whole (`activity.set`) whenever it changes, so an item
 * goes when what it says is over. The host's "Use inbox" for Monitor holds.
 *
 * - One item per run of heavy work an agent session started on its own, while it runs: `working` and
 *   `normal`, never "needs you". Its id is the run's pid.
 * - One item while the connection has been Poor or Offline for more than `BAD_FOR_MS`: `working` and
 *   `normal`, a thing going on that nobody has to answer; it goes when the connection recovers.
 * - One item while idle agent conversations together have used `IDLE.inboxCores` of a core or more for
 *   `IDLE.inboxForMs` (`idleItems`): `attention` and `low`, since only the person can stop them. Its id is
 *   the set of conversations, so once dismissed it stays dismissed until the set changes; its words name the
 *   threshold, never the moving figure, so it is not reported again on every sample.
 */
export function heavyItems(outside: readonly Outside[], provider: string | null): ActivityItem[] {
  return outside.map((one) =>
    activityItemSchema.parse({
      id: `heavy-${one.pid}`,
      state: 'working',
      priority: 'normal',
      label: `${one.word} running outside ${outsideWhat(provider)}`,
      detail: `${outsideSaid([one], provider)}.`,
      group: 'Heavy work',
    }),
  )
}

/** The connection's item, when it has been Poor or Offline for more than a minute at `now`; none otherwise. */
export function connectionItems(quality: Pick<Quality, 'badSince' | 'verdict'> | null | undefined, now: number): ActivityItem[] {
  if (!quality || quality.badSince === null || now - quality.badSince < BAD_FOR_MS) return []
  const { verdict } = quality
  if (verdict.level !== 'poor' && verdict.level !== 'offline') return []
  return [
    activityItemSchema.parse({
      id: 'connection',
      state: 'working',
      priority: 'normal',
      since: quality.badSince,
      label: verdict.level === 'offline' ? 'This computer is offline' : 'The internet connection is poor',
      detail: `${verdict.word}: ${verdict.reason}. Pushes, pulls and downloads may be slow or fail; this goes when it recovers.`.slice(0, LIMITS.ACTIVITY_DETAIL),
      group: 'Connection',
    }),
  ]
}

/** A short, stable name for a set of pids, whatever their order: FNV-1a over the sorted list. */
export function setKey(pids: readonly number[]): string {
  let hash = 0x811c9dc5
  for (const char of [...pids].sort((a, b) => a - b).join(',')) {
    hash ^= char.charCodeAt(0)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

const clip = (text: string, most: number): string => (text.length <= most ? text : `${text.slice(0, most - 1)}…`)

/** The idle conversations' item, once they together have used `IDLE.inboxCores` or more for `IDLE.inboxForMs` at `now`; none otherwise. */
export function idleItems(idle: IdleNow | undefined, now: number, platform: string | undefined): ActivityItem[] {
  if (!idle?.sessions.length || idle.burningSince === null || now - idle.burningSince < IDLE.inboxForMs) return []
  const n = idle.sessions.length
  /* By pid, not by rate: the busiest-first order moves between samples, and the words must not. */
  const named = [...idle.sessions].sort((a, b) => a.pid - b.pid).map((one) => `${whereSaid(one.cwd ?? undefined, [])} (${one.program}, pid ${one.pid}${one.by ? `, started by ${callerName(one.by)}` : ''})`).join(', ')
  const how = `Stop each where it runs, or in ${processViewer(platform)} by its pid; Monitor’s Checkouts view says how.`
  return [
    activityItemSchema.parse({
      id: `idle-${setKey(idle.sessions.map((one) => one.pid))}`,
      state: 'attention',
      priority: 'low',
      since: idle.burningSince,
      label: `${n} idle agent conversation${n === 1 ? ' keeps' : 's keep'} using over ${coreSaid(IDLE.inboxCores)}`,
      detail: clip(`${clip(named, LIMITS.ACTIVITY_DETAIL - how.length - 2)}. ${how}`, LIMITS.ACTIVITY_DETAIL),
      group: 'Idle conversations',
    }),
  ]
}

/**
 * Report Monitor's items when they change (the runs, the provider's name, the connection's item): not on
 * every read, since only the CPU and the round trip move between two. An empty list clears them.
 */
export function useInbox(
  activity: ((items: ActivityItem[]) => unknown) | undefined,
  outside: readonly Outside[] | undefined,
  provider: string | null | undefined,
  quality: Pick<Quality, 'badSince' | 'verdict' | 'at'> | null = null,
  idle: { idle?: IdleNow; at: number; platform?: string } | null = null,
): void {
  const runs = outside ?? []
  const connection = connectionItems(quality, quality?.at ?? 0)
  const idling = idleItems(idle?.idle, idle?.at ?? 0, idle?.platform)
  const said = (items: readonly ActivityItem[]) => items.map((one) => `${one.id}:${one.label}:${one.detail}`).join(',')
  const key = `${provider ?? ''}|${runs.map((one) => `${one.pid}:${one.word}:${one.session ?? one.sessionPid}`).join(',')}|${said(connection)}|${said(idling)}`
  /* eslint-disable-next-line react-hooks/exhaustive-deps */
  const items = useMemo(() => [...heavyItems(runs, provider ?? null), ...connection, ...idling], [key])
  useEffect(() => {
    activity?.(items)
  }, [activity, items])
}
