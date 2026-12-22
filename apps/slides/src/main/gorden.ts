import { readFile, readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  deleteSlide,
  duplicateSlide,
  escapeXmlText,
  moveSlide,
  openPptx,
  PackageArchive,
  pasteSlide,
  savePptx,
  setSections,
  unescapeXml,
  type OpenedPptx,
} from '@genoffice/pptx-engine'
import { relsPathFor, resolveTarget } from '../../../../packages/pptx-engine/src/zip'
import { collectSlideBundle } from '../../../../packages/pptx-engine/src/slide-transfer'
import type { GordenFill, GordenPage, GordenTemplate } from '../shared/gorden'

// Read only the user's local assets. Do not ship the non-commercial library or run downloaded code.
const library = join(homedir(), '.codex', 'skills', 'gorden-ppt-skill', 'templates')
function asset(slug: string, file: string) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(slug)) throw new Error('Invalid Gorden template')
  return join(library, slug, file)
}

interface Detail {
  name: string
  slide_count: number
  skip_pages: number[]
  pages: (GordenPage & { auto_promo_flag?: boolean })[]
}
async function detail(slug: string): Promise<Detail> {
  return JSON.parse(await readFile(asset(slug, 'detail.json'), 'utf8'))
}

export async function listTemplates(): Promise<GordenTemplate[]> {
  const files = await readdir(library, { withFileTypes: true }).catch(() => [])
  const result: GordenTemplate[] = []
  for (const file of files) {
    if (!file.isDirectory()) continue
    const slug = file.name
    try {
      const d = await detail(slug)
      if ((await stat(asset(slug, 'template.pptx'))).size < 1024) continue // Git LFS pointer
      await stat(asset(slug, 'preview.png'))
      result.push({ slug, name: d.name, count: d.slide_count })
    } catch {
      /* A partial download must not block other designs. */
    }
  }
  return result
}

export const previewPath = (slug: string) => asset(slug, 'preview.png')
export const templateBytes = (slug: string) => readFile(asset(slug, 'template.pptx'))

// Use the template's own shape IDs and paragraph/run addresses, including shapes inside groups.
// Keep the template's runs, drawing geometry, colours and animation IDs.
function visitText(
  xml: string,
  visit: (id: number, paragraph: number, texts: string[]) => string[] | void,
) {
  return xml.replace(/<p:sp\b[^>]*>[\s\S]*?<\/p:sp>/g, (shape) => {
    const id = Number(/<p:cNvPr\s[^>]*\bid="(\d+)"/.exec(shape)?.[1])
    let index = 0
    const edited = shape.replace(/<a:p(?:\s[^>]*?)?(?:\/>|>[\s\S]*?<\/a:p>)/g, (paragraph) => {
      const run = /<a:r\b[^>]*>[\s\S]*?<\/a:r>/g
      const content = /(<a:t\b[^>]*>)([\s\S]*?)(<\/a:t>)/
      const texts = Array.from(paragraph.matchAll(run), (m) =>
        unescapeXml(content.exec(m[0])?.[2] ?? ''),
      )
      const changed = visit(id, index++, texts)
      if (!changed) return paragraph
      let i = 0
      return paragraph.replace(run, (r) => {
        const text = changed[i++]
        if (text === undefined) return r
        if (!content.test(r)) throw new Error('Missing text run in template')
        return r.replace(content, (_, start, _old, end) => start + escapeXmlText(text) + end)
      })
    })
    if (edited === shape || /<a:(?:normAutofit|prstTxWarp)\b/.test(edited)) return edited
    // Use native PPTX autofit only on rewritten boxes. Keep the position and
    // font size when the text fits, even in other presentation viewers.
    return edited.replace(/<a:bodyPr\b[^>]*?(?:\/>|>[\s\S]*?<\/a:bodyPr>)/, (body) => {
      const fit = '<a:normAutofit/>'
      if (body.endsWith('/>')) return body.slice(0, -2) + '>' + fit + '</a:bodyPr>'
      if (/<a:(?:noAutofit|spAutoFit)\b/.test(body))
        return body.replace(/<a:(noAutofit|spAutoFit)\b[^>]*?(?:\/>|>[\s\S]*?<\/a:\1>)/, fit)
      return body.replace(/<a:(?:scene3d|sp3d|flatTx|extLst)\b|<\/a:bodyPr>/, fit + '$&')
    })
  })
}

function customPage(xml: string, number: number): GordenPage {
  const text_slots: GordenPage['text_slots'] = []
  visitText(xml, (shape_id, paragraph, texts) => {
    const current_text = texts.join('').trim()
    if (!current_text) return
    text_slots.push({
      role: text_slots.length ? 'text' : 'title',
      current_text,
      address: { shape_id, paragraph },
      editable: !/^0?\d{1,2}[.)、]?$/.test(current_text),
      max_chars: Math.max(current_text.length, 6),
    })
  })
  return {
    slide_number: number,
    role: number === 1 && text_slots.length <= 4 ? 'cover' : 'content',
    layout: 'PPTX',
    text_slots,
  }
}

export async function availablePages(slug: string, bytes: Uint8Array) {
  return readLayouts(slug, await PackageArchive.open(bytes))
}

async function readLayouts(slug: string, archive: PackageArchive) {
  const d = slug.startsWith('custom:') ? null : await detail(slug)
  const { slidePaths } = archive.readPresentation()
  if (d && slidePaths.length !== d.slide_count) throw new Error('Gorden template version mismatch')
  return slidePaths.flatMap((path, i) => {
    const xml = archive.readText(path) ?? ''
    // Static sample data would be misleading in a text-only rewrite.
    if (/<(?:c:chart|a:tbl|dgm:relIds)\b/.test(xml)) return []
    const page = d ? d.pages.find((p) => p.slide_number === i + 1) : customPage(xml, i + 1)
    if (
      !page ||
      d?.skip_pages.includes(i + 1) ||
      page.role === 'template_promo' ||
      ('auto_promo_flag' in page && page.auto_promo_flag)
    )
      return []
    if (page.text_slots.some((s) => !s.editable && /\d\s*[%％]/.test(s.current_text))) return []
    const text_slots = page.text_slots.filter((s) => s.editable)
    if (!text_slots.length || text_slots.some((s) => /模板使用说明|感谢下载/.test(s.current_text)))
      return []
    return [{ ...page, text_slots }]
  })
}

export function fillPage(xml: string, page: GordenPage, texts: string[]) {
  if (
    !Array.isArray(texts) ||
    texts.length !== page.text_slots.length ||
    texts.some((t) => typeof t !== 'string' || !t.trim() || t.length > 4096)
  )
    throw new Error('Incomplete Gorden page ' + page.slide_number)
  const pending = new Set(page.text_slots)
  const result = visitText(xml, (id, pi, runs) => {
    const changes: string[] = []
    for (const slot of pending) {
      const a = slot.address
      if (a.shape_id !== id || (a.paragraph ?? 0) !== pi) continue
      const text = texts[page.text_slots.indexOf(slot)]!
      if ((a.run ?? 0) >= runs.length) throw new Error('Invalid template address')
      if (a.run == null) changes.push(...runs.map((_, i) => (i ? '' : text)))
      else changes[a.run] = text
      pending.delete(slot)
    }
    if (changes.length) return changes
  })
  if (pending.size) throw new Error('Unresolved template text on page ' + page.slide_number)
  return result
}

// Dropping the sample slides also leaves their notes, chart workbooks and media orphaned.
function removeUnusedParts({ archive }: OpenedPptx) {
  const keep = new Set(['[Content_Types].xml'])
  function walk(path: string) {
    if (keep.has(path)) return
    keep.add(path)
    keep.add(relsPathFor(path))
    for (const rel of archive.readRels(path).values()) {
      if (rel.targetMode === 'External') continue
      const next = resolveTarget(path, rel.target)
      if (archive.has(next)) walk(next)
    }
  }
  walk('')
  if (!keep.has('ppt/presentation.xml')) throw new Error('Invalid PPTX relationships')
  for (const path of archive.entries.keys()) if (!keep.has(path)) archive.entries.delete(path)
  const ct = '[Content_Types].xml'
  const xml = archive
    .readText(ct)!
    .replace(/<Override\b[^>]*\bPartName="\/([^"]+)"[^>]*\/>/g, (tag, path) =>
      keep.has(path) ? tag : '',
    )
  archive.entries.set(ct, Buffer.from(xml))
}

// The template stays read-only. Import only the next slide and its assets into the
// live deck so edits to already-visible slides survive each subsequent page.
export async function prepareGordenSource(slug: string, bytes: Uint8Array) {
  const archive = await PackageArchive.open(bytes)
  const pages = await readLayouts(slug, archive)
  const { slidePaths } = archive.readPresentation()
  return {
    pages,
    append(opened: OpenedPptx, fill: GordenFill) {
      const page = pages.find((p) => p.slide_number === fill.slide)
      const path = slidePaths[fill.slide - 1]
      if (!page || !path) throw new Error('Invalid Gorden layout')
      const xml = fillPage(archive.readText(path)!, page, fill.texts)
      const bundle = collectSlideBundle(archive, path, xml)
      const index = opened.deck.slides.length
      if (!pasteSlide(opened, index - 1, bundle, { keepSourceFormatting: true }))
        throw new Error('无法追加模板页')
    },
  }
}

export async function buildGorden(
  slug: string,
  bytes: Uint8Array,
  fills: GordenFill[],
  pages?: GordenPage[],
) {
  if (!Array.isArray(fills) || !fills.length || fills.length > 100)
    throw new Error('Invalid slide count')
  pages ??= await availablePages(slug, bytes)
  const opened = await openPptx(bytes)
  const originals = [...opened.deck.slides]
  setSections(opened, [])
  // Copy in reverse after the final original page so duplicate layouts can have different text.
  for (const fill of [...fills].reverse()) {
    const page = pages.find((p) => p.slide_number === fill.slide)
    const source = originals[fill.slide - 1]
    if (!page || !source) throw new Error('Invalid Gorden layout')
    const copy = duplicateSlide(opened, fill.slide - 1)
    if (!copy) throw new Error('Could not duplicate Gorden layout')
    const xml = fillPage(source.originalXml, page, fill.texts)
    opened.archive.entries.set(copy.path, Buffer.from(xml))
    const index = opened.deck.slides.indexOf(copy)
    if (index !== originals.length && !moveSlide(opened, index, originals.length))
      throw new Error('Could not arrange template pages')
  }
  for (let i = originals.length - 1; i >= 0; i--) {
    if (!deleteSlide(opened, i)) throw new Error('Could not remove template page')
  }
  removeUnusedParts(opened)
  return savePptx(opened)
}
