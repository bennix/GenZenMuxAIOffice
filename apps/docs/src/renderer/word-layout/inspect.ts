interface Inspection {
  signatures: string[]
  pageText: string
  sizePt: { width: number; height: number }
  pageCount: number
}

export function inspectWordLayout(bytes: Uint8Array, page: number, signal?: AbortSignal): Promise<Inspection> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    const worker = new Worker(new URL('./inspect.worker.ts', import.meta.url), { type: 'module' })
    const close = () => {
      signal?.removeEventListener('abort', abort)
      worker.terminate()
    }
    const abort = () => { close(); reject(new DOMException('已停止', 'AbortError')) }
    signal?.addEventListener('abort', abort, { once: true })
    worker.onerror = event => { close(); reject(new Error(event.message)) }
    worker.onmessage = ({ data }) => {
      close()
      if (data.error) reject(new Error(data.error))
      else resolve(data)
    }
    // The original archive belongs to the editor and must remain available for save.
    worker.postMessage({ bytes, page })
  })
}
