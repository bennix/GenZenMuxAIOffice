import { describe, expect, it } from 'vitest'
import { nodeOriginOffset, textFlips } from '../src/renderer/node-transform'
import { shapeGlyphs, strokeToKonva } from '../src/renderer/konva-adapter'
import {
  HeuristicMetrics,
  layoutText,
  makeViewport,
  type ShapeRenderNode,
} from '@genoffice/pptx-render'

describe('PowerPoint shape placement', () => {
  it('separates arc labels on the top and bottom with tangential glyphs', () => {
    const layout = layoutText({
      body: { paragraphs: [{ runs: [{ text: '计划', fontSize: 20 }] }] },
      boxWidthPx: 300,
      boxHeightPx: 300,
      metrics: new HeuristicMetrics(),
      vp: makeViewport({ cx: 9525 * 960, cy: 9525 * 540 }, 960),
    })
    function draw(down: boolean, angleDeg: number) {
      return shapeGlyphs({
        box: { w: 300, h: 300 },
        text: { ...layout, arch: { down, angleDeg } },
      } as ShapeRenderNode)
    }
    const upper = draw(false, 216)
    const lower = draw(true, 30)
    expect(upper.map((g) => g.text)).toEqual(['计', '划'])
    expect(upper[0]!.y).toBeLessThan(150)
    expect(lower[0]!.y).toBeGreaterThan(150)
    expect(upper[0]!.rotation).toBeLessThan(0)
    expect(lower[0]!.rotation).toBeGreaterThan(0)
  })

  it('uses the actual height for vertical transparent strokes', () => {
    const stroke = strokeToKonva(
      {
        color: '#0000FF',
        widthPt: 2,
        widthPx: 3,
        gradient: {
          kind: 'gradient',
          angleDeg: 90,
          stops: [
            { pos: 0, color: '#0000FF' },
            { pos: 1, color: '#0000FF00' },
          ],
        },
      },
      400,
      120,
    )
    expect(stroke.strokeLinearGradientStartPoint?.y).toBeCloseTo(0)
    expect(stroke.strokeLinearGradientEndPoint?.y).toBeCloseTo(120)
    expect(stroke.strokeLinearGradientColorStops).toHaveLength(4)
  })

  for (const rotationDeg of [0, 3, 90, 180, 270, -32]) {
    it(`keeps the center fixed at ${rotationDeg}° including mirrored shapes`, () => {
      const angle = (rotationDeg * Math.PI) / 180
      for (const flipH of [false, true]) {
        for (const flipV of [false, true]) {
          const box = { w: 336, h: 86, rotationDeg, flipH, flipV }
          const origin = nodeOriginOffset(box)
          const x = flipH ? -168 : 168
          const y = flipV ? -43 : 43
          expect(origin.x + x * Math.cos(angle) - y * Math.sin(angle)).toBeCloseTo(168)
          expect(origin.y + x * Math.sin(angle) + y * Math.cos(angle)).toBeCloseTo(43)
        }
      }
    })
  }

  it('cancels nested mirrors on each axis for text', () => {
    const h = { flipH: true, flipV: false }
    const v = { flipH: false, flipV: true }
    expect(textFlips(h, h)).toEqual({ flipH: false, flipV: false })
    expect(textFlips(h, v)).toEqual({ flipH: true, flipV: true })
  })
})
