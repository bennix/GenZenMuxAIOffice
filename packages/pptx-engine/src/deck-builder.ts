import PptxGenJS from 'pptxgenjs'

export interface SlidePlanItem {
  title: string
  badge?: string
  bullets: string[]
  layout?: 'cover' | 'bullets' | 'cards' | 'summary'
}

export interface DeckStylePreset {
  id: string
  bg: string
  ink: string
  accent: string
  surface: string
  font: string
}

export interface BuildDeckPlanInput {
  title: string
  subtitle?: string
  style: DeckStylePreset
  largeFont?: boolean
  slides: SlidePlanItem[]
}

const cleanHex = (color: string, fallback: string): string => {
  const m = String(color || '')
    .replace('#', '')
    .trim()
    .match(/^[0-9a-f]{6}$/i)
  return m ? m[0].toUpperCase() : fallback
}

const isDarkHex = (hex: string): boolean => {
  const r = parseInt(hex.slice(0, 2), 16)
  const g = parseInt(hex.slice(2, 4), 16)
  const b = parseInt(hex.slice(4, 6), 16)
  return (r * 299 + g * 587 + b * 114) / 1000 < 128
}

/**
 * Build an editable widescreen PPTX from a structured slide plan.
 * Enforces projection-readable font sizes and mathematically centered text
 * inside every pill, numbered circle, and card container.
 */
export async function buildDeckPptxBytes(plan: BuildDeckPlanInput): Promise<Uint8Array> {
  const pptx = new PptxGenJS()
  pptx.layout = 'LAYOUT_WIDE'
  pptx.author = 'GenOffice AI'
  pptx.title = plan.title || 'Presentation'

  const bg = cleanHex(plan.style.bg, 'F4F7FB')
  const ink = cleanHex(plan.style.ink, '172B4D')
  const accent = cleanHex(plan.style.accent, '2459B8')
  const surface = cleanHex(plan.style.surface, isDarkHex(bg) ? '1D3B38' : 'FFFFFF')
  const accentInk = isDarkHex(accent) ? 'FFFFFF' : '111827'
  const mutedInk = isDarkHex(bg) ? 'CBD5E1' : '475569'
  const fontFace =
    (plan.style.font || 'Arial').split(',')[0]?.replace(/["']/g, '').trim() || 'Arial'
  const large = plan.largeFont !== false

  const coverTitlePt = large ? 42 : 36
  const coverSubPt = large ? 20 : 18
  const pageTitlePt = large ? 30 : 26
  const bodyPt = large ? 20 : 18
  const cardBodyPt = large ? 18 : 16
  const badgePt = large ? 15 : 14
  const footerPt = 12

  const items = plan.slides.length
    ? plan.slides
    : [
        {
          title: plan.title || '演示文稿',
          badge: 'OVERVIEW',
          bullets: [plan.subtitle || '由 GenOffice AI 自动生成'],
          layout: 'cover' as const,
        },
      ]

  const totalPages = items.length

  items.forEach((item, index) => {
    const slide = pptx.addSlide()
    slide.background = { color: bg }
    const layout =
      item.layout ??
      (index === 0
        ? 'cover'
        : item.bullets.length >= 2 && item.bullets.length <= 3
          ? 'cards'
          : 'bullets')

    if (layout === 'cover') {
      // Centered accent pill badge
      if (item.badge?.trim()) {
        const pillW = 3.2
        const pillH = 0.56
        const pillX = (13.333 - pillW) / 2
        const pillY = 1.65
        slide.addShape(pptx.ShapeType.roundRect, {
          x: pillX,
          y: pillY,
          w: pillW,
          h: pillH,
          fill: { color: accent },
          line: { color: accent, transparency: 100 },
          rectRadius: 0.5,
        })
        slide.addText(item.badge.trim(), {
          x: pillX,
          y: pillY,
          w: pillW,
          h: pillH,
          margin: 0,
          align: 'center',
          valign: 'middle',
          fontFace,
          fontSize: badgePt,
          bold: true,
          color: accentInk,
        })
      }

      slide.addText(item.title.trim() || plan.title, {
        x: 1.0,
        y: 2.55,
        w: 11.333,
        h: 1.9,
        margin: 0,
        align: 'center',
        valign: 'middle',
        fontFace,
        fontSize: coverTitlePt,
        bold: true,
        color: ink,
      })

      const subText = item.bullets.join('  ·  ') || plan.subtitle || ''
      if (subText.trim()) {
        slide.addText(subText.trim(), {
          x: 1.5,
          y: 4.65,
          w: 10.333,
          h: 1.0,
          margin: 0,
          align: 'center',
          valign: 'middle',
          fontFace,
          fontSize: coverSubPt,
          color: mutedInk,
        })
      }

      // Centered accent bar
      slide.addShape(pptx.ShapeType.roundRect, {
        x: 5.866,
        y: 5.9,
        w: 1.6,
        h: 0.08,
        fill: { color: accent },
        line: { color: accent, transparency: 100 },
        rectRadius: 0.5,
      })
      return
    }

    // Standard content slide header
    const badgeLabel = (item.badge?.trim() || `0${index}`).slice(0, 18)
    const pillW = Math.min(2.6, Math.max(1.1, badgeLabel.length * 0.16 + 0.5))
    const pillH = 0.48
    slide.addShape(pptx.ShapeType.roundRect, {
      x: 0.7,
      y: 0.55,
      w: pillW,
      h: pillH,
      fill: { color: accent },
      line: { color: accent, transparency: 100 },
      rectRadius: 0.5,
    })
    slide.addText(badgeLabel, {
      x: 0.7,
      y: 0.55,
      w: pillW,
      h: pillH,
      margin: 0,
      align: 'center',
      valign: 'middle',
      fontFace,
      fontSize: badgePt,
      bold: true,
      color: accentInk,
    })

    slide.addText(item.title.trim(), {
      x: 0.7,
      y: 1.15,
      w: 11.9,
      h: 0.85,
      margin: 0,
      align: 'left',
      valign: 'middle',
      fontFace,
      fontSize: pageTitlePt,
      bold: true,
      color: ink,
    })

    const bullets = item.bullets.map((b) => b.trim()).filter(Boolean)

    if (layout === 'cards' && bullets.length >= 2 && bullets.length <= 3) {
      const count = bullets.length
      const gap = 0.35
      const totalW = 11.933
      const cardW = (totalW - gap * (count - 1)) / count
      const cardY = 2.25
      const cardH = 4.35

      bullets.forEach((bullet, bIdx) => {
        const cardX = 0.7 + bIdx * (cardW + gap)
        slide.addShape(pptx.ShapeType.roundRect, {
          x: cardX,
          y: cardY,
          w: cardW,
          h: cardH,
          fill: { color: surface },
          line: { color: accent, transparency: 78, width: 1 },
          rectRadius: 0.08,
        })

        // Centered numbered circle badge inside each card
        const circleSize = 0.64
        const circleX = cardX + (cardW - circleSize) / 2
        const circleY = cardY + 0.35
        slide.addShape(pptx.ShapeType.roundRect, {
          x: circleX,
          y: circleY,
          w: circleSize,
          h: circleSize,
          fill: { color: accent },
          line: { color: accent, transparency: 100 },
          rectRadius: 0.5,
        })
        slide.addText(String(bIdx + 1).padStart(2, '0'), {
          x: circleX,
          y: circleY,
          w: circleSize,
          h: circleSize,
          margin: 0,
          align: 'center',
          valign: 'middle',
          fontFace,
          fontSize: badgePt,
          bold: true,
          color: accentInk,
        })

        slide.addText(bullet, {
          x: cardX + 0.3,
          y: cardY + 1.2,
          w: cardW - 0.6,
          h: cardH - 1.5,
          margin: 0,
          align: 'center',
          valign: 'middle',
          fontFace,
          fontSize: cardBodyPt,
          color: ink,
          lineSpacing: Math.round(cardBodyPt * 1.38),
        })
      })
    } else {
      // Clean spacious content card
      slide.addShape(pptx.ShapeType.roundRect, {
        x: 0.7,
        y: 2.2,
        w: 11.933,
        h: 4.45,
        fill: { color: surface },
        line: { color: accent, transparency: 80, width: 1 },
        rectRadius: 0.06,
      })

      const bodyRuns = bullets.map((b) => ({
        text: `•  ${b}`,
        options: {
          breakLine: true,
          paraSpaceAfter: 14,
        },
      }))

      slide.addText(bodyRuns.length ? bodyRuns : [{ text: item.title }], {
        x: 1.05,
        y: 2.5,
        w: 11.2,
        h: 3.85,
        margin: 0,
        align: 'left',
        valign: 'middle',
        fontFace,
        fontSize: bodyPt,
        color: ink,
        lineSpacing: Math.round(bodyPt * 1.4),
      })
    }

    // Footer page number
    slide.addText(`${plan.title}  |  ${index + 1} / ${totalPages}`, {
      x: 0.7,
      y: 6.85,
      w: 11.933,
      h: 0.38,
      margin: 0,
      align: 'right',
      valign: 'middle',
      fontFace,
      fontSize: footerPt,
      color: mutedInk,
    })
  })

  const out = await pptx.write({ outputType: 'nodebuffer' })
  return new Uint8Array(out as Buffer)
}
