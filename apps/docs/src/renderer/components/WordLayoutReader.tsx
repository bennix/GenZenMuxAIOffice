import { useEffect, useRef, useState } from 'react'
import { FOfficeDocs } from '@f-office/docs'
import wasmUrl from '@f-office/core/wasm?url'

import { fetchFamily } from '../word-layout/fonts'

export default function WordLayoutReader({ snapshot }: { snapshot: () => Promise<Uint8Array | null> }) {
  const host = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState('')
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  useEffect(() => {
    if (!host.current) return
    let active = true
    const report = (message: string) => { if (active) setStatus(message) }
    report('正在排版…')
    const viewer = new FOfficeDocs(host.current, {
      target: 'word-win', zoom: 'fit-page', readOnly: true, wasmUrl: new URL(wasmUrl, location.href).href,
      fontFetcher: fetchFamily,
      onLoad: info => { if (active) { setTotal(info.pageCount); report('') } },
      onPageChange: (index, count) => { if (active) { setPage(index + 1); setTotal(count) } },
      onError: error => report('排版失败：' + error.message),
      onFidelityChange: result => {
        if (!result) return
        report(result.level === 'degraded' ? '部分内容未能完整呈现' :
          result.level === 'approximate' ? '部分字体或版式使用近似效果' : '')
      },
    })
    const pagesChanged = (event: Event) => { if (active) setTotal((event as CustomEvent<{pageCount: number}>).detail.pageCount) }
    viewer.element.addEventListener('pageschange', pagesChanged)
    void snapshot().then(bytes => {
      if (!active) return
      if (!bytes) throw new Error('无法读取当前文稿')
      return viewer.open(bytes)
    }).catch(error => report('排版失败：' + String(error)))
    return () => { active = false; viewer.element.removeEventListener('pageschange', pagesChanged); void viewer.destroy() }
  }, [snapshot])
  return <section className="word-layout-reader" aria-label="Word 保真阅读">
    <div ref={host} className="word-layout-host" />
    {(status || total > 0) && <output role="status">{total > 0 && `${page} / ${total}　`}{status}</output>}
  </section>
}
