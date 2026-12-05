/**
 * Offscreen rendering for export — draws each RenderSlide page into an offscreen Konva Stage
 * and exports high-resolution PNGs. Reuses SlideThumb (same rendering as the main canvas and
 * thumbnails), guaranteeing the export matches what the editor shows.
 */
import React from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import type Konva from 'konva'
import type { RenderSlide } from '@genoffice/pptx-render'
import { SlideThumb } from './SlideThumb'

/** Pixel ratio of the exported bitmap (2x hi-res, 1280 viewport width → 2560px PNG) */
const EXPORT_PIXEL_RATIO = 2

/**
 * Render each page to PNG base64 (without the data: prefix).
 * Reuse a single offscreen root page by page, grabbing each page as it's drawn, so the whole
 * deck never sits in memory at once.
 * pixelRatio 1 is enough for AI-vision screenshots (half the tokens of the 2x export default).
 */
export async function renderSlidesToPngBase64(
  slides: RenderSlide[],
  images: Map<string, HTMLImageElement>,
  pixelRatio: number = EXPORT_PIXEL_RATIO,
  transparent = false,
  previewWidth?: number,
): Promise<string[]> {
  // Offscreen container: mounted outside the body viewport (display:none would give the Konva canvas zero size, unusable)
  const container = document.createElement('div')
  container.style.cssText = 'position:fixed;left:-100000px;top:0;pointer-events:none;'
  document.body.appendChild(container)
  const root = createRoot(container)
  const out: string[] = []
  try {
    for (const slide of slides) {
      let captured: Konva.Stage | null = null
      // 同步挂载避免回调等待无期限悬挂；快照使用同一个离屏根逐页替换。
      flushSync(() =>
        root.render(
          <SlideThumb
            transparent={transparent}
            slide={slide}
            images={images}
            width={Math.min(previewWidth ?? slide.widthPx, slide.widthPx)}
            stageRef={(stage) => {
              captured = stage
            }}
          />,
        ),
      )
      if (!captured) throw new Error('Export stage did not mount')
      const stage = captured as Konva.Stage
      // Wait one frame for Konva to finish batchDraw, then capture
      await new Promise((r) => requestAnimationFrame(r))
      const dataUrl = stage.toDataURL({ mimeType: previewWidth ? 'image/jpeg' : 'image/png', quality: 0.82, pixelRatio })
      out.push(dataUrl.replace(/^data:image\/(?:png|jpeg);base64,/, ''))
    }
  } finally {
    root.unmount()
    container.remove()
  }
  return out
}
