import type { CheckoutSize } from 'kehikot-module-protocol'

import { AGENT } from '@/health/heavy'
import { cpuSeconds, treeOf, type Proc } from '@/health/model'

/**
 * Checkouts (read-only): what the worktrees of the open project take on the disk, by space, and what each
 * running agent conversation costs — its whole process tree. Pure; shared by the page and the door.
 *
 * The sizes come from the ONE module that keeps worktrees (protocol 2.127.0 `checkouts.keeper`, its `sizes`):
 * Monitor measures nothing on the disk and removes nothing. Removing is that module's, under its rules; nothing
 * here offers it.
 */

/** One space's worktrees, or the ones Kehikot did not make (`space: null`). */
export interface CheckoutGroup {
  space: string[] | null
  name: string
  folders: CheckoutSize[]
  /** Bytes measured; folders not measured yet count nothing. */
  bytes: number
  unmeasured: number
}

export const NOT_KEHIKOTS = 'Not made by Kehikot'

/** The worktrees by space, the largest first; those Kehikot did not make last, in one group. */
export function groupsOf(checkouts: readonly CheckoutSize[]): CheckoutGroup[] {
  const by = new Map<string, CheckoutGroup>()
  for (const one of checkouts) {
    const key = one.space ? one.space.join('/') : ''
    const group = by.get(key) ?? { space: one.space, name: one.space ? one.spaceName || one.space.join(' › ') : NOT_KEHIKOTS, folders: [], bytes: 0, unmeasured: 0 }
    group.folders.push(one)
    if (one.bytes === null) group.unmeasured += 1
    else group.bytes += one.bytes
    by.set(key, group)
  }
  const groups = [...by.values()]
  for (const group of groups) group.folders.sort((a, b) => (b.bytes ?? -1) - (a.bytes ?? -1))
  return groups.sort((a, b) => Number(a.space === null) - Number(b.space === null) || b.bytes - a.bytes || a.name.localeCompare(b.name))
}

/* ---- conversations ---- */

/** A process as `ps -A -o pid=,ppid=,rss=,time=,comm=` says it. */
export interface NamedProc extends Proc {
  command: string
}

/** `ps -A -o pid=,ppid=,rss=,time=,comm=`: one process a line, rss in KiB. Lines that do not read are skipped. */
export function parseNamedPs(text: string): NamedProc[] {
  const out: NamedProc[] = []
  for (const line of text.split('\n')) {
    const [pid, ppid, rss, time, ...command] = line.trim().split(/\s+/)
    const proc = { pid: Number(pid), ppid: Number(ppid), rss: Number(rss) * 1024, cpu: cpuSeconds(time ?? ''), command: command.join(' ') }
    if (Number.isInteger(proc.pid) && proc.pid > 0 && Number.isInteger(proc.ppid) && Number.isFinite(proc.rss) && Number.isFinite(proc.cpu) && proc.command) out.push(proc)
  }
  return out
}

/** `lsof -a -d cwd -p <pids> -Fpn`: each pid's working directory. */
export function parseCwds(text: string): Map<number, string> {
  const out = new Map<number, string>()
  let pid = 0
  for (const line of text.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1))
    else if (line.startsWith('n') && pid > 0) out.set(pid, line.slice(1))
  }
  return out
}

/** One running agent conversation: its program, where it works, and what its whole process tree costs. */
export interface ConversationCost {
  pid: number
  program: string
  /** The space whose worktree it works in, or its folder's last name. */
  where: string
  /** Every process of its tree. */
  processes: number
  /** Resident memory of the whole tree, bytes. */
  rss: number
  /** CPU time the whole tree has used, seconds. */
  cpu: number
}

const isAgent = (command: string): string | null => AGENT.exec(command)?.[1] ?? null
const last = (path: string): string => path.split('/').filter(Boolean).at(-1) ?? path

/** Where a folder is, said: the space whose worktree holds it, else its last name. */
export function whereSaid(cwd: string | undefined, checkouts: readonly CheckoutSize[]): string {
  if (!cwd) return 'unknown folder'
  /* The deepest folder that holds it: a space's worktree may sit inside its parent's folder of worktrees. */
  const held = checkouts.filter((one) => cwd === one.folder || cwd.startsWith(`${one.folder}/`)).sort((a, b) => b.folder.length - a.folder.length)[0]
  if (held?.space) return held.spaceName || held.space.join(' › ')
  return last(held?.folder ?? cwd)
}

/**
 * Each agent conversation running on this computer — an agent CLI not started by another agent CLI — with the
 * cost of everything it started. The biggest first.
 */
export function conversationCosts(procs: readonly NamedProc[], cwds: ReadonlyMap<number, string>, checkouts: readonly CheckoutSize[]): ConversationCost[] {
  const byPid = new Map(procs.map((one) => [one.pid, one]))
  const roots = procs.filter((one) => isAgent(one.command) && !isAgent(byPid.get(one.ppid)?.command ?? ''))
  const others = new Set(roots.map((one) => one.pid))
  return roots
    .map((root) => {
      const tree = treeOf(root.pid, procs, others).map((pid) => byPid.get(pid)).filter((one): one is NamedProc => one !== undefined)
      return {
        pid: root.pid,
        program: isAgent(root.command)!,
        where: whereSaid(cwds.get(root.pid), checkouts),
        processes: tree.length,
        rss: tree.reduce((sum, one) => sum + one.rss, 0),
        cpu: tree.reduce((sum, one) => sum + one.cpu, 0),
      }
    })
    .sort((a, b) => b.rss - a.rss)
}

/** What `/api/checkouts` answers. */
export interface CheckoutsAnswer {
  /** The keeper's registered name, or null when none is running here. */
  keeper: string | null
  /** Why there are no sizes, in words; null when they were read. */
  why: string | null
  checkouts: CheckoutSize[]
  conversations: ConversationCost[]
}

/* ---- the words ---- */

export function bytesSaid(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes)) return 'not measured yet'
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value >= 100 ? Math.round(value) : Math.round(value * 10) / 10} ${units[unit]}`
}

export function cpuTimeSaid(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)} s of CPU`
  if (seconds < 3600) return `${Math.round(seconds / 60)} min of CPU`
  return `${Math.round((seconds / 3600) * 10) / 10} h of CPU`
}

/** "12 worktrees take 8.4 GB (2 not measured yet)". */
export function totalSaid(groups: readonly CheckoutGroup[]): string {
  const folders = groups.reduce((sum, one) => sum + one.folders.length, 0)
  const bytes = groups.reduce((sum, one) => sum + one.bytes, 0)
  const unmeasured = groups.reduce((sum, one) => sum + one.unmeasured, 0)
  return `${folders} worktree${folders === 1 ? '' : 's'} take ${bytesSaid(bytes)}${unmeasured ? ` (${unmeasured} not measured yet)` : ''}`
}

export const CHECKOUTS_SAID = {
  noProject: 'Open a project to see what its worktrees take.',
  removal: (keeper: string) => `Read-only. Removing a worktree is ${keeper}’s, when nothing in it would be lost.`,
  none: 'This project has no worktrees.',
  conversations: 'Running agent conversations, each with everything it started.',
  noConversations: 'No agent conversation is running on this computer.',
} as const
