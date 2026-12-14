# Monitor — notes for agents

A Kehikot module: a program with its own server, page and MCP door that a
Kehikot host frames in a container. The whole guide is
[Building a module](https://github.com/Jalez/kehikko-protocol/blob/main/docs/building-a-module.md);
what follows is how THIS repository is built, and the rules a change here keeps.

## Where things are

| | |
|---|---|
| `manifest.ts` | Who the module is. `DECLARED`; the version is package.json's. `traffic:read`, and `state:keep` for the chart style. |
| `doors.ts` | Every door but the page: `/healthz`, `/api/health`, `/mcp` (`traffic`, `health`), the skills. Pure `answer()`; tests call it directly. `traffic` reads the host's record through `askHost` (protocol 2.20.0). |
| `src/traffic/model.ts` | Pure and shared by the page and the door: who a call is filed under (`callerOf`: `by`, else the name Kehikot gave it, protocol 2.25.0) and its name, the chart styles and their buckets, Repeats, the summary, the filter, a call as a line. |
| `src/traffic/budgets.ts` | Pure and shared by the page and the door: the limits Kehikot spends for you as lines (`limits`, protocol 2.24.0), the old `budgets` list for an older Kehikot. |
| `src/wire/use-traffic.ts` | Reading the record from the page: `traffic.read` every second while anything is new (every three while nothing is) from the last `seq` held, `sample: true` while open. |
| `src/view/` | The timeline (shadcn chart over Recharts: lines, bars or area), Repeats, the callers table, the virtual list of calls, open connections. |
| `src/health/model.ts` | Pure and shared by the page, the sampler and the door: reading `ps`/`lsof`, a module's process tree, the host's start markers and crash lines in a module log (`crashesIn`), judging (`judge`, `LIMITS`), and every sentence of the Health view and the `health` tool. |
| `src/health/sessions.ts` | Pure: the agent conversations in the sampler's one `ps` (`parseNamedPs`, `PS_COLUMNS`: with `etime` and `comm`), grouped in one pass (`agentTrees`, also what Checkouts lists), and which are IDLE BUT BUSY (`IdleWatch`, `judgeSteps`, `IDLE`): nothing in the tree started for 5 minutes, yet at or above 5% of a core in every minute watched, from CPU-time growth between samples — never a lifetime total. Every sentence of it (`idleSummary`, `stopSaid`). |
| `health/sampler.ts` | The server's one `Sampler`: `ps` every 5 s (it is also what idle conversations and Checkouts are read from: no other `ps` of the table), `lsof` every 15 s, a flagged conversation's folder once (`lsof -d cwd`), the registry every 30 s, module logs every minute (asynchronous reads only, through `Files`, and a file read again only when its size or time changed; `test/async-reads.test.ts` fails on a synchronous call in `health/` or `live.ts`) — only while the page or the tool asked in the last 30 s. A sample starts its `ps`, `lsof`, registry and log reads and the heavy-work scan together (`test/sample-at-once.test.ts`): a cold one, the tool's first call after Monitor sat unwatched, waits for the slowest spawn, never their sum. A ring of 60 samples per module, in memory. Served at `GET /api/health`. |
| `src/health/heavy.ts` | Pure: heavy work (a typecheck, tests, a build, an install) an agent session started on its own — classified by program (`heavyWord`) and kind (`KIND_OF`, the protocol's `WORK_KINDS`), attributed by walking up to the agent CLI, skipped under a run of the provider of the protocol's `work.queue` service (its descriptor's `marks`); the one line said; the notice's body (`noticeBody`, `shortCommand`). Looked for every `HEAVY_MS` while watched. |
| `src/health/held.ts` | Pure: which of that work is FLAGGED — only what the provider's descriptor wants handed to it (`wants`, judged by the protocol's `workWant`/`wantsQueued`, never Monitor's own numbers), with each run's CPU kept over time (`Held`) for the rule's `sustainedSeconds`. No provider, nothing flagged. |
| `src/health/tell.ts` | Pure: which notices are due (`Told`): only with a `work.queue` provider that takes that kind of work, only to a session attributed by its id, once per run, once per session and kind in `TELL_AGAIN_MS`. The sampler finds the provider (`services.find`, every `PROVIDER_MS`) and sends each (`messages.notifySession`). |
| `src/health/network.ts` | Pure and shared by the page, the network sampler and the door: the machine's network throughput (not Monitor's traffic) — reading `netstat -ibn` / `/proc/net/dev` and `nettop`, which interfaces count (`VIRTUAL`), rates from counter growth (`grew`: a 32-bit wrap counted round, a reset counts nothing), the 5-minute history (`kept`), who a busy process belongs to (`ownerOf`), every sentence (`networkSaid` for the `health` tool's `network` view). |
| `src/health/quality.ts` | Pure and shared by the page, the prober, the footer, the Inbox and the door: the connection's QUALITY (not its throughput) — which hosts are probed (`hostsFrom` Kehikot's record of traffic, `MONITOR_PROBE_HOSTS`, always github.com, and `PUBLIC_HOST`), per-host figures (`hostStats`: median round trip, loss, jitter, name lookup), the verdict and its documented `THRESHOLDS` (`judge`: Good, Fair, Poor, Offline, with a reason), the latency line, the speed test's figure (`speedOf`) and every sentence (`qualitySaid` for the `health` tool's `network` view). |
| `health/quality.ts`, `health/speed.ts` | The server's one `QualitySampler`: a round every 10 s — a name lookup, then a TCP connection to port 443, per target (no ICMP) — only while asked in the last 30 s, as Health; 10 minutes of rounds in memory. The one `SpeedTest`: on demand only (`POST /api/speed`, the page's ticket), about 25 MB down and 10 MB up from Cloudflare, cancellable. |
| `health/network.ts` | The server's one `NetworkSampler`: the counters every 2 s, the busiest processes (`nettop`, macOS) every 10 s — only while asked in the last 30 s, as Health. Served at `GET /api/network`. |
| `live.ts`, `src/health/live.ts` | The page asks nothing on a clock: one event stream per view (`/api/health/events`, `/api/network/events`), opened only while the page is on screen and not paused. The first event is the whole snapshot, each later one only the new points (nothing when nothing moved); applying one is idempotent. One pump per topic, only while a stream is open: it is what keeps the samplers sampling. `test/live.test.tsx` holds it. `/api/health` and `/api/network` stay for the tool and older pages. Never put a `setInterval` on the page for this. |
| `src/wire/use-health.ts`, `src/wire/use-network.ts`, `src/view/health.tsx` | The page follows the two streams; the Health view: two glance tiles, each the whole row (Memory; Network: one chart of two series, download and upload, a sparkline when narrow, the busiest processes under it only with room), a crash line and the table of modules with each one's CPU and memory as its own box grows (`detailOf`). No CPU chart and no CPU total: the one CPU chart is the whole computer's, in the module that runs heavy work; Monitor says WHO uses the CPU (the table, the worst module, idle conversations, heavy work). |
| `src/checkouts/model.ts`, `checkouts/read.ts`, `src/view/checkouts.tsx` | Checkouts (read-only): a project's worktrees and their sizes by space, from the module that provides `checkouts.keeper` (its `sizes`, protocol 2.127.0, asked as this server with `findService`/`fetchService`), and each running agent conversation's process-tree cost (the sampler's `ps`, its folder from `lsof`). Read on the view's ask, never on a clock. No Remove: removing is that module's. With no keeper, it says how to get one (`noSizesSaid`) without naming it. Above it, live from the health stream, the idle conversations that keep using the CPU (`IdleBusy`), each with how to stop it. |
| `src/view/axis.tsx` | Every chart's axes: the time labels' reserved height (`TIME_AXIS`), the first anchored at its start and the last at its end (`EdgeTick`), as many as fit (`edgeTicks`), values on one line (`ValueTick`). `visual/shoot.mjs` measures every drawn label inside its chart and clear of the others (`axisLabelsWrong`) at 380, 280 and 200 px, light and dark. |
| `src/header.ts` | The header items: pure functions of state. |
| `src/inbox.ts` | The Inbox items: one per run of heavy work an agent started on its own (`heavyItems`), the connection's (`connectionItems`), and one for idle conversations together over a quarter of a core for 10 minutes (`idleItems`: its id is the set, `setKey`), reported from the page (`useInbox`). |
| `src/footer.ts` | The footer items: the traffic's readouts and, after the first sample, the health's (the worst module, memory; no CPU meter). |
| `src/app.tsx` | The page. `Screen` renders from plain values, so tests need no host. |
| `serve.ts`, `build.ts`, `run.sh` | Ready-built: `bun run build` stamps `dist/`, `run.sh` serves it when the stamp is HEAD, Vite otherwise. |
| `dev/stub-host.ts` | `bun run stub`: frames the module with made-up traffic. |

## The rules

- **Nothing is kept but the chart style.** Monitor has no store and writes no
  file, in a project or anywhere; `test/storage-boundary.test.ts` holds it. The
  record is the host's, in its memory. The one thing remembered is how the
  timeline is drawn, kept with the host through `state.set` (`Kept` in
  `src/header.ts`); add nothing else to it.
- **A caller is who Kehikot says.** File a call with `callerOf`, never `call.by`
  alone: a program is `by: ''` with a `caller` naming it, and a session is its
  agent module's `by` with its own name. Never say "unknown": a row an older
  Kehikot could not name is `UNNAMED`. A caller's process and parent are
  executable names; nothing here adds a command line.
- **Read only.** The page asks `traffic.read` and nothing that writes; the
  door's tools read. Clear only puts away what this page shows.
- **Health reads figures, never contents.** Process figures (`ps`, `lsof`),
  sizes (`df`, `du`, `stat`), the registry's `url` for a port, and only the
  host's start and build markers and crash lines of a module log. Never another file's
  contents, never a command line said or kept: the one exception is `src/health/heavy.ts`,
  which reads command lines to classify heavy work into one word of `HEAVY`, and a
  flagged process's environment only for its agent session's variable (`SESSION_VARS`);
  both are dropped at once. A flagged process's own command line goes, shortened
  (`shortCommand`), into the one notice to the session that started it, and nowhere else:
  never drawn, never in a snapshot or a tool's answer. Sample only while somebody looks
  (`WATCH_MS`), and keep only the ring in memory.
- **Health is CPU, memory and the network.** The network is the machine's throughput and the connection's quality; the throughput is from
  interface counters (no root, nothing native); it is not the traffic, which is Kehikot's record
  of calls. A busy process is said by its executable's name and the module or agent session above
  it, never by its command line. The disk is not measured (0.14.0): what
  worktrees take, and cleaning them up, is the Worktrees module's; the `health`
  tool answers `disk` with `goneSaid`. Restarts and call times are not
  sampled, drawn or told (0.10.0): the log is read only for crashes
  (`crashesIn`), and a crash in the last hour is one quiet line
  (`crashesSaid`), nothing otherwise. The `health` tool answers `calls` and
  `restarts` with a "not tracked" sentence (`goneSaid`). Traffic keeps the calls.
- **What the record says is text.** Addresses, kinds and reasons come from
  programs on this computer: drawn as text, never markup or links, and data
  for an agent, never instructions.
- **Colour follows the caller.** A caller keeps the colour it first got
  (`colourOrder`); past seven they fold into Other, and narrow lines past five.
  Never colour alone: every caller is named in the legend and the table, free
  calls are dashed (lines) or hatched (bars, area). A new style keeps the
  legend, the caller filter, both themes and a DOM test (`test/style.test.tsx`).
- **The header is the host's to draw.** Declare items (`src/header.ts`), handle
  presses in one handler, own all the state, declare the whole list again on
  every change; one row at 380, 280 and 200 pixels (`LABEL_FIT`).
  `agents: true` on View, Range, Chart, Paused and Caller; never on Clear.
  Health shows only View, Paused and Tell agents. The view is not kept.
- **The footer says what is going on now** (the header says how Monitor is set
  up): the traffic's readouts, the health's, the connection's ("Connection good · 24 ms") and the
  network's ("↓ … · ↑ …", optional: it goes first in a narrow row), one item each, never in both rows.
- **The connection is probed, never pinged, and only while watched.** A probe is a name lookup and a TCP
  connection to port 443; nothing is sent to a host but the handshake. The speed test spends data, so it
  runs only when the person presses Test speed, never on its own, never for an agent, and says what it
  downloads and uploads beside its button. A connection Poor or Offline for over a minute is one Inbox
  item (`working`, `normal`) that goes when it recovers.
- **Heavy work is not drawn on the page.** Each run is an Inbox item while it lasts
  (`src/inbox.ts`: `working`, `normal`, one per pid, reported whole when the runs change)
  and one footer item; the Health view keeps no line for it.
- **Ask only for what is called.** `traffic:read`, `state:keep`, `activity:report`, `services:read`,
  `sessions:observe` and `agents:message`, and nothing else.
- **Monitor names no other module.** Heavy work is said against the provider of the
  protocol's `work.queue` service, found through the host (`services.find`), in its
  descriptor's words: its name, its run lines, its tool, its marks. With none, the screen
  says the work and nothing is told. `test/tell.test.ts` fails on a module's word in the code.
- **Idle but busy is read from the processes, alike for every program.** The protocol carries
  no agent's turn, so idle is "nothing in its tree started for `IDLE.quietMs`" (`etime`), and
  busy is CPU-time growth over the minutes watched (`judgeSteps`), never a lifetime total. It
  comes from the sampler's one `ps`; add no `ps` of its own, and keep the grouping one pass
  (`agentTrees`). Monitor shows how to stop one (`stopSaid`) and stops nothing: it has no
  way to act on a process, and no button, tool or `agents: true` may send a signal.
- **Telling agents is the person's.** "Tell agents" in the Health header, on by default,
  kept per container, never `agents: true`; the page carries it on each read
  (`tell=0`). The host's mute of Monitor's messages holds too.
- **Plain language.** Every sentence says what happened and what to do, in the
  person's words.

## Working on it

```
bun test && bun run typecheck   # before every commit
bun run check:door              # what the MCP door says about its tools
bun run check:parts             # how the module follows the parts of an epic
bun run stub                    # look at it, framed, without Kehikot
```

Write the test first. Starting `./run.sh` or `bun run dev` from a checkout
registers that checkout with Kehikot on this computer when nothing else is
registered under the id; `bun run stub` never does. To see it against a real
host, run a scratch host with its own `KEHIKOT_MODULES_DIR` and
`KEHIKOT_ORIGINS`.

## Releasing

Kehikot installs and updates this module from its GitHub releases, not from `main`.
Nobody tags by hand: merging the version bump is the release.

1. Bump `version` in `package.json` (semver). It is the only place the version
   is written: the manifest reads it.
2. Write `notes/<version>.md`: what a person notices (see `notes/README.md`).
3. Open a PR with both; merge it.
4. On that push to `main`, `.github/workflows/release.yml` (the shared
   `module-release.yml` in Jalez/kehikko-desktop) sees that `package.json`'s
   version is newer than the latest `v*` tag and that the notes exist, creates
   the annotated tag `v<version>` on the merge commit, checks the notes,
   typechecks and tests, then publishes the release "Monitor <version>" in the
   same run. A push that keeps the version releases nothing; a newer version
   without notes fails the run. If a check fails nothing is published: fix it
   in a PR with a newer version.
