// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'
import PptxGenJS from 'pptxgenjs'
import { openPptx, savePptx } from '@genoffice/pptx-engine'
import { availablePages, buildGorden, fillPage, prepareGordenSource } from '../src/main/gorden'
import {
  layoutFor,
  originalRequested,
  rankedTemplates,
  slotCapacities,
} from '../src/renderer/ai/gorden'
import { displaySlide, fitTemplateElements } from '../src/main/gorden-display'
import { createSlidesSkill, type DeckAccess } from '../src/renderer/ai/slides-skill'
import type { GordenPage } from '../src/shared/gorden'

const template = { slug: 'geometric-summary', name: '课程', count: 2 }
const cover: GordenPage = {
  slide_number: 1,
  role: 'cover',
  layout: 'title',
  text_slots: [
    {
      role: 'title',
      editable: true,
      address: { shape_id: 4, paragraph: 0 },
      current_text: 'example',
      max_chars: 6,
    },
  ],
}
const body = { ...cover, slide_number: 2, role: 'content', layout: 'detail' }

function setup() {
  const write = vi.fn(async () => '{"texts":["变量"]}')
  const create = vi.fn(async () => 'draft.pptx')
  const append = vi.fn(async () => {})
  const finish = vi.fn(async () => {})
  const access: DeckAccess = {
    getSlides: () => [],
    getCurrent: () => 0,
    getSelectedIds: () => [],
    applySlide: () => {},
    applyDeck: () => {},
    fitWidthPx: 960,
    isCloudPageGenEnabled: async () => true,
    generatePageCloud: vi.fn(),
    generateFromHtml: vi.fn(),
    chooseDeckStyle: vi.fn(),
    planDeckOutline: vi.fn(async () => ({
      ok: true,
      outline: {
        pages: [
          { type: 'cover', layout: 1, title: 'Python' },
          { type: 'content', layout: 2, title: '变量' },
        ],
      },
    })),
    gorden: {
      choose: async () => template,
      layouts: async () => [cover, body],
      write,
      create,
      append,
      finish,
    },
  }
  const generate = (signal?: AbortSignal) =>
    createSlidesSkill(access).executeTool(
      { id: 'gorden', name: 'generate_deck', input: { topic: 'Python', approx_pages: 2 } },
      signal,
    )
  return { access, write, create, append, finish, generate }
}

describe('Gorden PPT', () => {
  it('shares the available lines between paragraphs of one shape', () => {
    const page = {
      ...body,
      text_slots: [0, 1].map((paragraph) => ({
        ...body.text_slots[0]!,
        address: { shape_id: 10, paragraph },
        chars_per_line: 12,
        max_chars: 56,
        max_lines: 4,
      })),
    }
    expect(slotCapacities(page)).toEqual([24, 24])
    page.text_slots[1]!.address.shape_id = 11
    expect(slotCapacities(page)).toEqual([48, 48])
  })

  it('enables native autofit only for the edited shape and keeps its style', () => {
    for (const prop of [
      '<a:bodyPr/>',
      '<a:bodyPr><a:noAutofit/></a:bodyPr>',
      '<a:bodyPr><a:spAutoFit/></a:bodyPr>',
      '<a:bodyPr><a:normAutofit/></a:bodyPr>',
    ]) {
      const shape =
        '<p:sp><p:cNvPr id="4"/><p:txBody>' +
        prop +
        '<a:p><a:r><a:rPr sz="2400"/><a:t>Old</a:t></a:r></a:p></p:txBody></p:sp>'
      const other = shape.replace('id="4"', 'id="5"')
      expect(fillPage(shape + other, cover, ['New'])).toBe(
        shape.replace(prop, '<a:bodyPr><a:normAutofit/></a:bodyPr>').replace('Old', 'New') + other,
      )
    }
  })

  it('leaves regular files and source geometry unchanged when fitting a template', async () => {
    const pptx = new PptxGenJS()
    const s = pptx.addSlide()
    s.addText('项目进度', { x: 1, y: 1, w: 4, h: 1 })
    s.addText('100%', { x: 3, y: 1, w: 2, h: 1 })
    const op = await openPptx((await pptx.write({ outputType: 'uint8array' })) as Uint8Array)
    const slide = op.deck.slides[0]!
    expect(displaySlide(op, slide)).toBe(slide)
    const before = JSON.stringify(slide)
    const fitted = fitTemplateElements(slide.elements)
    expect(fitted[0]).toMatchObject({
      text: { autofit: 'shrink', insets: { r: expect.any(Number) } },
    })
    expect(fitted[0]!.transform).toBe(slide.elements[0]!.transform)
    expect(JSON.stringify(slide)).toBe(before)
  })
  it('ranks course designs, respects named templates and distinguishes permitted use', () => {
    const other = { slug: 'minimal-business-summary', name: '简洁', count: 1 }
    expect(rankedTemplates([other, template], 'Python 课件')[0]).toBe(template)
    expect(rankedTemplates([other, template], 'Python 课件用简洁')[0]).toBe(other)
    expect(originalRequested('做一份原创设计')).toBe(true)
    expect(originalRequested('需要商用')).toBe(true)
    expect(originalRequested('非商用课件，non-commercial use')).toBe(false)
    expect(layoutFor([cover], { type: 'content' }, 0, 1)).toBe(cover)
    expect(() => layoutFor([cover], { type: 'content' }, 1, 3)).toThrow()
  })

  it('shows page one before asking for page two and saves the same draft', async () => {
    const { access, write, create, append, finish, generate } = setup()
    write
      .mockResolvedValueOnce('{"texts":["这一行标题已经过长"]}')
      .mockResolvedValueOnce('{"texts":["Python"]}')
    expect((await generate()).mutated).toBe(true)
    expect(write).toHaveBeenCalledTimes(3)
    expect(create).toHaveBeenCalledWith(template.slug, 'Python', { slide: 1, texts: ['Python'] })
    expect(create.mock.invocationCallOrder[0]).toBeLessThan(write.mock.invocationCallOrder[2]!)
    expect(append).toHaveBeenCalledWith('draft.pptx', 1, { slide: 2, texts: ['变量'] })
    expect(finish).toHaveBeenCalledWith('draft.pptx')
    expect(append.mock.invocationCallOrder[0]).toBeLessThan(finish.mock.invocationCallOrder[0]!)
    expect(access.generatePageCloud).not.toHaveBeenCalled()
    expect(access.generateFromHtml).not.toHaveBeenCalled()
    expect(access.chooseDeckStyle).not.toHaveBeenCalled()
  })

  it('keeps the original when copy is incomplete', async () => {
    const { write, create, generate } = setup()
    write.mockResolvedValue('{"texts":[]}')
    expect((await generate()).mutated).toBe(false)
    expect(write).toHaveBeenCalledTimes(2)
    expect(create).not.toHaveBeenCalled()
  })

  it('cancellation after page one keeps the first page and saves the partial draft', async () => {
    const { write, create, append, finish, generate } = setup()
    const controller = new AbortController()
    write.mockResolvedValueOnce('{"texts":["Python"]}').mockImplementationOnce(async () => {
      controller.abort()
      throw new Error('stopped')
    })
    const result = await generate(controller.signal)
    expect(result.mutated).toBe(true)
    expect(result.output).toContain('1 page(s)')
    expect(create).toHaveBeenCalledOnce()
    expect(append).not.toHaveBeenCalled()
    expect(finish).toHaveBeenCalledWith('draft.pptx')
  })

  it('keeps prior pages if the next response is invalid', async () => {
    const { write, append, finish, generate } = setup()
    write.mockResolvedValueOnce('{"texts":["Python"]}').mockResolvedValue('{"texts":[]}')
    const result = await generate()
    expect(result.mutated).toBe(true)
    expect(result.output).toContain('1/2')
    expect(append).not.toHaveBeenCalled()
    expect(finish).toHaveBeenCalledOnce()
  })

  it('stops before applying incomplete page one', async () => {
    const { write, create, generate } = setup()
    const controller = new AbortController()
    write.mockImplementationOnce(async () => {
      controller.abort()
      return '{"texts":["Python"]}'
    })
    expect((await generate(controller.signal)).mutated).toBe(false)
    expect(write).toHaveBeenCalledTimes(1)
    expect(create).not.toHaveBeenCalled()
  })

  it('changes only the addressed run inside a group and escapes XML', () => {
    const xml =
      '<p:grpSp><p:sp><p:cNvPr id="4"/><a:p><a:r><a:t>01</a:t></a:r><a:r><a:t>Sample</a:t></a:r></a:p></p:sp></p:grpSp>'
    const page = {
      ...cover,
      text_slots: [{ ...cover.text_slots[0]!, address: { shape_id: 4, paragraph: 0, run: 1 } }],
    }
    expect(fillPage(xml, page, ['A & B'])).toBe(xml.replace('Sample', 'A &amp; B'))
    expect(() => fillPage(xml, page, [])).toThrow()
  })

  it('reopens a user template in requested order with repeatable pages and no sample notes', async () => {
    const pptx = new PptxGenJS()
    const first = pptx.addSlide()
    first.addText('sample title', { x: 1, y: 1, w: 6, h: 1, fontSize: 32 })
    first.addNotes('sample notes')
    pptx.addSlide().addText('sample body', { x: 1, y: 1, w: 6, h: 1 })
    pptx.addSlide().addTable([[{ text: 'example data' }]])
    const bytes = (await pptx.write({ outputType: 'uint8array' })) as Uint8Array
    const slug = 'custom:qa'
    expect((await availablePages(slug, bytes)).map((p) => p.slide_number)).toEqual([1, 2])
    const source = await prepareGordenSource(slug, bytes)
    const draft = await openPptx(await buildGorden(slug, bytes, [{ slide: 1, texts: ['Python'] }]))
    const firstSlide = draft.deck.slides[0]
    source.append(draft, { slide: 2, texts: ['变量'] })
    expect(draft.deck.slides[0]).toBe(firstSlide)
    expect(draft.deck.slides).toHaveLength(2)
    source.append(draft, { slide: 2, texts: ['类型'] })
    const output = await savePptx(draft)
    const { deck, archive } = await openPptx(output)
    expect(deck.slides).toHaveLength(3)
    for (const [i, title] of ['Python', '变量', '类型'].entries()) {
      expect(deck.slides[i]!.originalXml).toContain('>' + title + '<')
      expect(deck.slides[i]!.originalXml).not.toContain('sample')
    }
    expect(deck.slides[0]!.originalXml).toContain('sz="3200"')
    expect([...archive.entries.keys()].some((p) => p.startsWith('ppt/notesSlides/'))).toBe(false)
    expect((await openPptx(bytes)).deck.slides[0]!.originalXml).toContain('sample title')
  })
})
