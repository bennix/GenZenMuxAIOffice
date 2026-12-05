import type { RenderSlide } from '@genoffice/pptx-render'

export function illustrationSlot(slide: RenderSlide) {
  const { widthPx: width, heightPx: height } = slide
  const occupied = slide.nodes.filter(n => !n.background && !n.decoration &&
    (n.type !== 'shape' || n.text?.lines.length)).map(n => n.box)
  const gap = width * 0.015
  for (const fraction of [0.42, 0.35, 0.28, 0.2]) {
    const wPx = width * fraction, hPx = wPx * 2 / 3
    const xs = [width - gap - wPx, gap, ...occupied.map(r => r.x + r.w + gap)]
    const ys = [(height - hPx) / 2, gap, height - hPx - gap, ...occupied.map(r => r.y + r.h + gap)]
    for (const xPx of xs) for (const yPx of ys) {
      if (xPx < 0 || yPx < 0 || xPx + wPx > width || yPx + hPx > height) continue
      if (occupied.every(r => xPx + wPx <= r.x || r.x + r.w <= xPx || yPx + hPx <= r.y || r.y + r.h <= yPx))
        return { xPx, yPx, wPx, hPx }
    }
  }
  return null
}
