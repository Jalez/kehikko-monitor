import { describe, expect, test } from 'bun:test'

import { LABEL_GAP, anchorOf, edgeTicks, labelPx } from '../src/view/axis.tsx'

/*
 * The time axis's labels, as boxes on a line: each label's box from where it is anchored, at the plot widths a
 * container draws the timeline at (380, 280 and 200 px, less the y axis and margin). Every box inside the plot, and
 * no two touching. `visual/shoot.mjs` measures the same of the labels as Chromium draws them.
 */

const FROM = Date.UTC(2026, 11, 9, 12, 0, 0)
const TO = FROM + 5 * 60_000
const LABEL = labelPx('12:04:55')
/** The figure at each container width, less the page's padding (24), the y axis (34) and the right margin (4). */
const PLOTS = [380, 280, 200].map((width) => width - 24 - 34 - 4)

function boxes(ticks: readonly number[], plot: number) {
  return ticks.map((value) => {
    const x = ((value - FROM) / (TO - FROM)) * plot
    const anchor = anchorOf(value, ticks)
    const left = anchor === 'start' ? x : anchor === 'end' ? x - LABEL : x - LABEL / 2
    return { left, right: left + LABEL }
  })
}

describe('edgeTicks', () => {
  for (const plot of [...PLOTS, 60, 90, 120, 600, 1200]) {
    test(`a ${plot} px plot: every label inside it, none overlapping`, () => {
      const ticks = edgeTicks(FROM, TO, plot, LABEL)
      expect(ticks.at(-1)).toBe(TO)
      const drawn = boxes(ticks, plot)
      for (const box of drawn) {
        expect(box.left).toBeGreaterThanOrEqual(0)
        expect(box.right).toBeLessThanOrEqual(plot)
      }
      for (let i = 1; i < drawn.length; i++) expect(drawn[i]!.left - drawn[i - 1]!.right).toBeGreaterThanOrEqual(LABEL_GAP)
    })
  }

  test('the first and last while two fit; more as the plot widens; the last alone when two do not fit', () => {
    expect(edgeTicks(FROM, TO, 2 * LABEL + LABEL_GAP, LABEL)).toEqual([FROM, TO])
    expect(edgeTicks(FROM, TO, 2 * LABEL + LABEL_GAP - 1, LABEL)).toEqual([TO])
    expect(edgeTicks(FROM, TO, 1200, LABEL).length).toBeGreaterThan(edgeTicks(FROM, TO, 324, LABEL).length)
    expect(edgeTicks(FROM, TO, 1200, LABEL)[0]).toBe(FROM)
  })

  test('not measured yet: the first and last; one time only: that time', () => {
    expect(edgeTicks(FROM, TO, null, LABEL)).toEqual([FROM, TO])
    expect(edgeTicks(TO, TO, 300, LABEL)).toEqual([TO])
  })
})

describe('anchorOf', () => {
  test('the first at its start, the last at its end, any between centred, one alone at its end', () => {
    expect(anchorOf(1, [1, 2, 3])).toBe('start')
    expect(anchorOf(2, [1, 2, 3])).toBe('middle')
    expect(anchorOf(3, [1, 2, 3])).toBe('end')
    expect(anchorOf(3, [3])).toBe('end')
  })
})
