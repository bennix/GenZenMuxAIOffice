// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { init, Renderer } from '@f-office/core'
import baseline from './pagination-corpus/baseline-word.json'

it('draws the Chinese grid fixture with the bundled Word-compatible faces', async () => {
  await init()
  const renderer = new Renderer()
  try {
    for (const family of ['CelebornCF', 'NotoSerifSCCF']) {
      const font = new URL('../src/renderer/word-layout/compatifont/' + family + '-Regular.ttf', import.meta.url)
      renderer.addFont(await readFile(font))
    }
    const fixture = new URL('./pagination-corpus/docx/02-chinese-long-docgrid.docx', import.meta.url)
    const doc = renderer.openDocx(await readFile(fixture), { target: 'word-win' })
    try {
      expect(doc.pageCount()).toBe(baseline['02-chinese-long-docgrid'].pages)
      expect(doc.textRuns(0).map(run => run.text).join('')).toContain('中文长篇文档测试')
      const page = doc.renderPage(0, 72)
      try {
        // Missing glyphs previously yielded plausible text runs but a white page.
        expect(page.pixels.some((value, i) => i % 4 === 0 && value < 128)).toBe(true)
      } finally { page.free() }
    } finally { doc.free() }
  } finally { renderer.free() }
})
