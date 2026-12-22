import { createHash } from 'node:crypto'
import type { OpenedPptx, Slide, SlideElement, TextElement } from '@genoffice/pptx-engine'

// Legacy Gorden 1.0.20 drafts copied docProps/app.xml verbatim and allocated
// new slide parts after the originals. Match just those drafts, never the
// original templates or user presentations that explicitly disable autofit.
// Entries are the first 24 hex digits of SHA-256 of the uncompressed app.xml.
const legacyProperties = new Set([
  '8325e15392517b0ef2d8d63a', // architecture-deck
  '1041fd7ca823db9ab4def5cc', // competition-speech
  '1407cf505641972642e66c81', // cute-orange-class
  'ecbbe03d69452992f024e870', // data-viz-deck
  '69c7e23926fb45f716ae52df', // geometric-summary
  '4b1758ecdc224d4762dc49b7', // mckinsey-style
  'c37b4ef5a171d3897ee645d8', // minimal-business-summary
  '79a53c3e0895ce08b351e503', // operations-deck
  '8d69f395312789a4d0be3893', // premium-corp
  '311809b8da20e48c641930ca', // quarterly-illust
  '87a30cd4ff5a6099037e4c42', // red-patriot-general
  '2255c3f2e973a84077a02f52', // red-patriot-youth
  'c5cf6139d0f5aaa2dd95b79e', // red-teaching-framework
  'e8abd3ef4ed8c22e3a1dd813', // red-teaching-models
  '1a926409c8d70e7889cf06ab', // report-massive (charts, models, reports)
  'e3ef98a4e6e300510c56fe24', // report-savior
  '9ac100bad2bec77ef2a7ebb1', // thesis-formula
  '49c41257851c5e7dde43e981', // thesis-novice
  '7dcd3e0ae1bb9f0479f6b8a0', // top-thesis
])

const known = new WeakMap<OpenedPptx, boolean>()
function isTemplateDraft(opened: OpenedPptx) {
  const cached = known.get(opened)
  if (cached != null) return cached
  const props = opened.archive.readBytes('docProps/app.xml')
  const match =
    !!props &&
    !opened.archive.has('ppt/slides/slide1.xml') &&
    legacyProperties.has(createHash('sha256').update(props).digest('hex').slice(0, 24))
  known.set(opened, match)
  return match
}

function content(el: TextElement) {
  return (
    el.text?.paragraphs
      .flatMap((p) => p.runs.map((r) => r.text))
      .join('')
      .trim() ?? ''
  )
}

// A quarter-turned row label in some comparison layouts was positioned
// using its bottom-left corner. Its unrotated width matches the row height.
function alignRowLabel(el: TextElement, elements: SlideElement[]): TextElement {
  const b = el.transform.offset
  const row = elements.find((other) => {
    const r = other.transform.offset
    return (
      other.type === 'shape' &&
      other.presetGeometry === 'rect' &&
      !other.transform.rot &&
      !content(other) &&
      r.cy === b.cx &&
      r.x > b.x &&
      r.x - b.x < b.cy * 1.25 &&
      Math.abs(r.y + r.cy - b.y) < b.cy / 3
    )
  })
  if (!row) return el
  const r = row.transform.offset
  const x = r.x - (b.cy + b.cx) / 2
  const y = r.y + (b.cx - b.cy) / 2
  return { ...el, transform: { ...el.transform, offset: { ...b, x, y } } }
}

// Some layouts place a numbered circle at the lower right of a paragraph,
// or a large percentage over the right half of a caption. Reserve this area
// in the text insets, without moving the shape or its selection rectangle.
function fitLabel(el: TextElement, obstacles: SlideElement[], rightEdge?: number): TextElement {
  const { x, y, cx, cy } = el.transform.offset
  const body = el.text!
  const insets = { ...body.insets! }
  const first = body.paragraphs[0]!
  const label =
    !body.vert &&
    first.align === 'center' &&
    body.paragraphs.length === 1 &&
    content(el).length <= 16 &&
    cx > cy * 2.5
  // Tapered banner shapes have narrower lower edges than their bounding box.
  if (el.customGeometry && cx > 4 * cy && body.paragraphs.length > 1) {
    insets.l = Math.max(insets.l, cx * 0.1)
    insets.r = Math.max(insets.r, cx * 0.1)
  }
  if (rightEdge && !el.transform.rot && x < rightEdge && x + cx > rightEdge)
    insets.r += x + cx - rightEdge
  for (const badge of obstacles) {
    if (el === badge) continue
    const b = badge.transform.offset
    if (badge.type === 'group' && label && b.cy >= cy * 2 && b.y <= y && b.y + b.cy >= y + cy) {
      // A central diagram can cover the ends of both flanking headers.
      const left = b.x + b.cx - x
      const right = x + cx - b.x
      if (left > 0 && left < cx / 4) insets.l += left
      if (right > 0 && right < cx / 4) insets.r += right
    }
    if (badge.type !== 'shape' && badge.type !== 'text') continue
    if (b.x <= x || b.x >= x + cx || b.y >= y + cy || b.y + b.cy <= y) continue
    if (badge.presetGeometry === 'ellipse' && b.y > y + cy * 0.6 && b.x > x + cx * 0.65) {
      insets.b = Math.max(insets.b, y + cy - b.y)
    } else if (
      Math.abs(b.y - y) < cy * 0.2 &&
      b.x + b.cx <= x + cx &&
      /[%％]$/.test(content(badge))
    ) {
      insets.r = Math.max(insets.r, x + cx - b.x - b.cx * 0.12)
    }
  }
  const wrap = !label && (body.wrap || body.paragraphs.length > 1 || insets.r > body.insets!.r)
  // Some one-line tags use fixed paragraph spacing to position text on a
  // curved background. Retain that offset without shrinking the whole title.
  if (label && first.lineExact && first.spaceBefore && first.spaceBefore >= first.lineExact) {
    const shift = first.spaceBefore * 12700 * 0.75
    insets.t += shift
    insets.b -= shift
    insets.l += cx * 0.06
    insets.r += cx * 0.06
  }
  return { ...el, text: { ...body, insets, wrap, autofit: 'shrink' } }
}

// Use a display copy so opening and saving an existing file never rewrites
// the original text, font sizes or geometry.
export function fitTemplateElements(
  elements: SlideElement[],
  rightEdge?: number,
  camera = false,
): SlideElement[] {
  const obstacles = elements.filter(
    (el) =>
      !el.hidden &&
      (el.type === 'group' ||
        ((el.type === 'shape' || el.type === 'text') &&
          /^(?:\d{1,2}|\d+(?:\.\d+)?[%％])$/.test(content(el)))),
  )
  return elements.map((el) => {
    if (el.type === 'group')
      return { ...el, children: fitTemplateElements(el.children, undefined, !!el.cameraRollDeg) }
    if (
      el.type === 'shape' &&
      el.presetGeometry === 'round2SameRect' &&
      el.transform.rot === 270 * 60000 &&
      !el.dirtyTransform &&
      !content(el)
    )
      return alignRowLabel(el, elements)
    if ((el.type !== 'shape' && el.type !== 'text') || !el.text?.insets || el.text.arch) return el
    const box = el.transform.offset
    if (!box.cx || !box.cy || !content(el)) return el
    // Keep single-digit markers on the chart segments in the 2D projection.
    if (camera && /^\d$/.test(content(el)) && el.presetGeometry === 'rect') {
      const paragraphs = el.text.paragraphs.map((p) => ({ ...p, align: 'center' as const }))
      return { ...el, text: { ...el.text, paragraphs, anchor: 'middle', autofit: 'shrink' } }
    }
    return fitLabel(el, obstacles, rightEdge)
  })
}

export function displaySlide(opened: OpenedPptx, slide: Slide): Slide {
  if (!isTemplateDraft(opened)) return slide
  return { ...slide, elements: fitTemplateElements(slide.elements, opened.deck.size.cx) }
}
