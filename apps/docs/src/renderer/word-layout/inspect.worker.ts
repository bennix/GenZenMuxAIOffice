import { init, Renderer, loadFontsFor } from '@f-office/core'
import wasmUrl from '@f-office/core/wasm?url'
import { fetchFamily } from './fonts'

self.onmessage = async ({ data }: MessageEvent<{ bytes: Uint8Array; page: number }>) => {
  try {
    await init(wasmUrl)
    const renderer = new Renderer()
    try {
      await loadFontsFor(renderer, data.bytes, fetchFamily)
      const doc = renderer.openDocx(data.bytes, { target: 'word-win' })
      try {
        const sizes = doc.pageSizes()
        if (data.page > sizes.length) throw new Error('文稿共 ' + sizes.length + ' 页')
        const signatures: string[] = []
        let pageText = ''
        for (const [index, size] of sizes.entries()) {
          const runs = doc.textRuns(index)
          const layout = runs.map(({ text, left, top, width, height }) => [text, left, top, width, height])
          const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([size, layout])))
          signatures.push(Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join(''))
          if (index + 1 === data.page) pageText = runs.map(run => run.text).join(' ').slice(0, 12000)
        }
        self.postMessage({ signatures, pageText, sizePt: sizes[data.page - 1], pageCount: sizes.length })
      } finally { doc.free() }
    } finally { renderer.free() }
  } catch (error) { self.postMessage({ error: String(error) }) }
}
