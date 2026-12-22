import type { RenderNode } from '@genoffice/pptx-render'

type Flips = Pick<RenderNode['box'], 'flipH' | 'flipV'>

// PPTX rotates the flipped geometry around its center. Konva rotates around
// the local origin. Translate by center - R(angle) * flip(center).
export function nodeOriginOffset(box: Flips & { w: number; h: number; rotationDeg: number }) {
  const angle = (box.rotationDeg * Math.PI) / 180
  const vx = (box.flipH ? -box.w : box.w) / 2
  const vy = (box.flipV ? -box.h : box.h) / 2
  return {
    x: box.w / 2 - vx * Math.cos(angle) + vy * Math.sin(angle),
    y: box.h / 2 - vx * Math.sin(angle) - vy * Math.cos(angle),
  }
}

export function textFlips(parent: Flips, box: Flips): Flips {
  return { flipH: parent.flipH !== box.flipH, flipV: parent.flipV !== box.flipV }
}
