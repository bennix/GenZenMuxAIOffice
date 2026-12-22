import { useEffect, useState } from 'react'
import type { GordenTemplate } from '../../shared/gorden'
import { useI18n } from '../i18n/locale'
import { originalRequested, rankedTemplates } from './gorden'

export function GordenPicker({
  topic,
  onChange,
  onOpen,
}: {
  topic: string
  onChange: (choice: GordenTemplate | null) => void
  onOpen: (choice: GordenTemplate) => Promise<void>
}) {
  const { lang } = useI18n()
  const zh = lang === 'zh' || lang === 'zh-TW'
  const api = window.slidesApi.gorden!
  const [list, setList] = useState<GordenTemplate[]>([])
  const [choice, setChoice] = useState<GordenTemplate | null | undefined>()
  const [batch, setBatch] = useState(0)
  const [images, setImages] = useState<Record<string, string>>({})
  const [error, setError] = useState('')
  const [opening, setOpening] = useState(false)
  useEffect(() => {
    let live = true
    api
      .list()
      .then((items) => {
        if (live) setList(items)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [api])
  const ranked = rankedTemplates(list, topic)
  const shown =
    choice && !choice.slug.startsWith('custom:') && !ranked.slice(batch, batch + 3).includes(choice)
      ? [choice, ...ranked.filter((t) => t !== choice).slice(0, 2)]
      : ranked.slice(batch, batch + 3)
  const selected = choice === undefined ? shown[0] : choice
  const custom = selected?.slug.startsWith('custom:')
  const original = !selected || (!custom && originalRequested(topic))
  const previewIds = shown.map((item) => item.slug).join(',')
  useEffect(() => {
    if (!previewIds) return
    for (const slug of previewIds.split(',')) {
      if (!images[slug])
        api
          .preview(slug)
          .then((url) => setImages((prev) => ({ ...prev, [slug]: url })))
          .catch(() => {})
    }
  }, [api, previewIds])
  useEffect(() => {
    if (list.length) onChange(original ? null : selected)
  }, [list, original, selected, onChange])
  if (!list.length) return null
  const current = selected && !original ? selected : null
  return (
    <section className="gorden-picker" aria-label="Gorden PPT">
      <div className="beautify-heading">
        <strong>{zh ? '演示设计' : 'Deck design'}</strong>
        <select
          aria-label={zh ? '生成方式' : 'Design mode'}
          value={original ? 'original' : custom ? 'custom' : 'gorden'}
          onChange={async (event) => {
            const mode = event.target.value
            setError('')
            if (mode !== 'custom') {
              setChoice(mode === 'original' ? null : undefined)
              return
            }
            try {
              const item = await api.pick()
              if (item) setChoice(item)
            } catch (e) {
              setError(String(e))
            }
          }}
        >
          <option value="gorden">Gorden PPT{zh ? '（默认）' : ' (default)'}</option>
          <option value="custom">{zh ? '我的 PPTX 模板…' : 'My PPTX template…'}</option>
          <option value="original">{zh ? '原创设计' : 'Original design'}</option>
        </select>
      </div>
      {current && !custom && (
        <>
          <div className="gorden-options">
            {shown.map((item) => (
              <button
                key={item.slug}
                type="button"
                className="beautify-option"
                aria-pressed={item.slug === current.slug}
                title={item.name}
                onClick={() => setChoice(item)}
              >
                {images[item.slug] && <img alt="" src={images[item.slug]} />}
                <span>{item.name}</span>
              </button>
            ))}
          </div>
          <div className="beautify-heading">
            <span>
              {current.name} · {current.count} {zh ? '页' : 'slides'}
            </span>
            <button
              className="gorden-next"
              type="button"
              onClick={() => {
                const next = batch + 3 >= list.length ? 0 : batch + 3
                setBatch(next)
                setChoice(ranked[next])
              }}
            >
              {zh ? '换一批' : 'More designs'}
            </button>
          </div>
          <small>
            {zh
              ? '内置模板仅供个人学习、研究和非商业教学讨论。'
              : 'For personal study, research and non-commercial educational discussion only.'}
          </small>
        </>
      )}
      {custom && (
        <p>
          {current?.name} · {current?.count} {zh ? '页' : 'slides'}
        </p>
      )}
      {current && (
        <button
          className="gorden-copy"
          type="button"
          disabled={opening}
          onClick={async () => {
            setOpening(true)
            try {
              await onOpen(current)
            } catch (e) {
              setError(String(e))
            } finally {
              setOpening(false)
            }
          }}
        >
          {zh ? '打开模板副本，手动编辑' : 'Edit a copy of the template'}
        </button>
      )}
      {error && <small role="alert">{error}</small>}
    </section>
  )
}
