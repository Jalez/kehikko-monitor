/**
 * The time axis under every chart: its labels inside the chart's box and clear of each other, at every width.
 *
 * - Its height is reserved (`AXIS_PX`): the label's line hangs from the top of the axis, never past the <svg>'s
 *   bottom, which clips it.
 * - The first label is anchored at its start and the last at its end (`EdgeTick`), so neither crosses the plot's
 *   left or right edge; any between is centred on its time.
 * - As many as fit (`edgeTicks`): evenly spaced from the first time to the last, thinned until no two would touch,
 *   down to the last time alone.
 *
 * `visual/shoot.mjs` measures the drawn labels (`axisLabelsWrong`) at 380, 280 and 200 px, light and dark.
 */

/** The labels' font size. */
export const TICK_PX = 10
/** The room under the plot for the labels: their 12 px line box (10 px text, its descenders) and `tickMargin` above it. */
export const AXIS_PX = 16
/**
 * Spread on every time axis: no tick mark, so Recharts puts a label's `y` `tickMargin` below the top of the axis
 * (with its default tick size, 6 px more, and the label hangs past the <svg>'s bottom).
 */
export const TIME_AXIS = { tickLine: false, axisLine: false, tickSize: 0, tickMargin: 2, height: AXIS_PX, interval: 0 } as const
/** The most a character of a label takes at `TICK_PX` (digits and a colon, tabular), rounded up. */
const CHAR_PX = 6.2
/** The least space between two labels. */
export const LABEL_GAP = 8

/** How wide a label is at most, from its characters: the ticks are chosen before anything is drawn. */
export const labelPx = (text: string): number => Math.ceil(text.length * CHAR_PX)

/**
 * The times to label between `from` and `to` on a plot `plotPx` wide, each label at most `widthPx`: evenly spaced,
 * the first and last always among them while two fit, and as many as fit with `gap` between neighbours. The first
 * and last are anchored at their outer edge (`EdgeTick`), so a pair of them needs `2w + gap`, and a pair with one of
 * them `1.5w + gap` — the tighter rule. Too narrow for two: the last time alone. `plotPx` null (not measured yet):
 * the first and last.
 */
export function edgeTicks(from: number, to: number, plotPx: number | null, widthPx: number, gap = LABEL_GAP, most = 7): number[] {
  if (!(to > from)) return [to]
  if (plotPx === null) return [from, to]
  if (plotPx < 2 * widthPx + gap) return [to]
  let count = 2
  while (count < most && plotPx / count >= 1.5 * widthPx + gap) count++
  return Array.from({ length: count }, (_, i) => (i === count - 1 ? to : Math.round(from + ((to - from) * i) / (count - 1))))
}

/** How a label at `value` is anchored among `ticks`: the first at its start, the last at its end, any other centred. */
export function anchorOf(value: number, ticks: readonly number[]): 'start' | 'middle' | 'end' {
  if (value === ticks.at(-1)) return 'end'
  if (value === ticks[0]) return 'start'
  return 'middle'
}

/** One time label, for Recharts' `tick`: hung from the top of the axis, anchored by `anchorOf`. */
export function EdgeTick({ x, y, payload, ticks, format }: { x?: number | string; y?: number | string; payload?: { value: number }; ticks: readonly number[]; format: (value: number) => string }) {
  const value = Number(payload?.value ?? 0)
  return (
    <text x={x} y={y} dominantBaseline="hanging" textAnchor={anchorOf(value, ticks)} fontSize={TICK_PX} fill="var(--muted-foreground)">
      {format(value)}
    </text>
  )
}

/**
 * One value label up the side, for Recharts' `tick`: on one line, never wrapped (Recharts' own breaks "2.5 MB/s" at
 * its space when the axis is narrow, and the upper half is clipped above the plot), centred on its value, its end at
 * the plot (`textAnchor` from the axis's side).
 */
export function ValueTick({ x, y, payload, textAnchor, format }: { x?: number | string; y?: number | string; payload?: { value: number }; textAnchor?: 'start' | 'middle' | 'end'; format: (value: number) => string }) {
  return (
    <text x={x} y={y} dominantBaseline="central" textAnchor={textAnchor ?? 'end'} fontSize={TICK_PX} fill="var(--muted-foreground)">
      {format(Number(payload?.value ?? 0))}
    </text>
  )
}
