import { useEffect, useMemo, useRef, useState } from 'react'
import type { AiSettings, AiStreamChunk, AiStreamRequest } from '@genoffice/ai-provider'
import { streamPromptText } from './stream-prompt'

export interface SlidesExportStylePreset {
  id: string
  zh: string
  en: string
  bg: string
  ink: string
  accent: string
  surface: string
  font: string
}

export const SLIDES_EXPORT_STYLES: readonly SlidesExportStylePreset[] = [
  {
    id: 'business',
    zh: '清晰商务',
    en: 'Clear Business',
    bg: '#F4F7FB',
    ink: '#172B4D',
    accent: '#2459B8',
    surface: '#FFFFFF',
    font: 'Aptos, "PingFang SC", "Microsoft YaHei", sans-serif',
  },
  {
    id: 'editorial',
    zh: '杂志叙事',
    en: 'Editorial Story',
    bg: '#FAF6ED',
    ink: '#34352C',
    accent: '#7A472B',
    surface: '#FFFFFF',
    font: 'Georgia, "Songti SC", SimSun, serif',
  },
  {
    id: 'contrast',
    zh: '深色聚焦',
    en: 'Dark Focus',
    bg: '#142D2B',
    ink: '#F4F8F3',
    accent: '#ACE5C4',
    surface: '#1D3B38',
    font: '"Avenir Next", "PingFang SC", sans-serif',
  },
  {
    id: 'swiss',
    zh: '网格信息',
    en: 'Grid & Evidence',
    bg: '#FFFFFF',
    ink: '#17212B',
    accent: '#B42318',
    surface: '#F8FAFC',
    font: 'Arial, "PingFang SC", sans-serif',
  },
  {
    id: 'blueprint',
    zh: '工程蓝图',
    en: 'Tech Blueprint',
    bg: '#0D2137',
    ink: '#F2F7FC',
    accent: '#76D6EA',
    surface: '#132D4A',
    font: 'Arial, "Microsoft YaHei", sans-serif',
  },
] as const

export interface GuidedSlideItem {
  title: string
  badge?: string
  bullets: string[]
  layout?: 'cover' | 'bullets' | 'cards' | 'summary'
}

export interface GuidedDeckPlan {
  title: string
  subtitle?: string
  style: SlidesExportStylePreset
  largeFont: boolean
  slides: GuidedSlideItem[]
}

export interface SlidesExportStudioProps {
  open: boolean
  sourceTitle: string
  sourceText: string
  aiApi: {
    getAiSettings(): Promise<AiSettings>
    aiStream(request: AiStreamRequest): Promise<void>
    aiStreamCancel(requestId: string): Promise<void> | void
    onAiStream(handler: (chunk: AiStreamChunk) => void): () => void
  }
  onExportPptx: (plan: GuidedDeckPlan) => Promise<{ ok: boolean; path?: string; error?: string }>
  onClose: () => void
}

type ScenarioId = 'report' | 'launch' | 'training' | 'review'
const SCENARIOS: { id: ScenarioId; label: string; hint: string }[] = [
  { id: 'report', label: '汇报演讲', hint: '结论先行、数据与要点清晰分层' },
  { id: 'launch', label: '产品发布', hint: '强视觉焦点、核心价值卡片化展示' },
  { id: 'training', label: '教学培训', hint: '循序渐进、每页聚焦单一知识点' },
  { id: 'review', label: '方案评审', hint: '背景-方案-风险-行动项结构化推进' },
]

function parseSlidesJson(raw: string, fallbackTitle: string): GuidedSlideItem[] {
  const cleaned = raw
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim()
  const start = cleaned.indexOf('[')
  const end = cleaned.lastIndexOf(']')
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(cleaned.slice(start, end + 1)) as unknown
      if (Array.isArray(parsed)) {
        const items: GuidedSlideItem[] = []
        for (const item of parsed) {
          if (!item || typeof item !== 'object') continue
          const rec = item as Record<string, unknown>
          const title = String(rec.title ?? '').trim()
          if (!title) continue
          const bullets = Array.isArray(rec.bullets)
            ? rec.bullets.map((b) => String(b ?? '').trim()).filter(Boolean)
            : []
          const layout =
            rec.layout === 'cover' ||
            rec.layout === 'cards' ||
            rec.layout === 'bullets' ||
            rec.layout === 'summary'
              ? rec.layout
              : undefined
          items.push({
            title,
            ...(typeof rec.badge === 'string' ? { badge: rec.badge.trim() } : {}),
            bullets,
            ...(layout ? { layout } : {}),
          })
        }
        if (items.length > 0) return items
      }
    } catch {
      /* fall through to heuristic outline */
    }
  }
  return [
    {
      title: fallbackTitle || '演示文稿',
      badge: 'COVER',
      bullets: ['基于当前文档自动提炼'],
      layout: 'cover',
    },
  ]
}

export function SlidesExportStudio({
  open,
  sourceTitle,
  sourceText,
  aiApi,
  onExportPptx,
  onClose,
}: SlidesExportStudioProps) {
  const [step, setStep] = useState<1 | 2 | 3>(1)
  const [styleId, setStyleId] = useState<string>('business')
  const [scenario, setScenario] = useState<ScenarioId>('report')
  const [slideCount, setSlideCount] = useState<number>(6)
  const [largeFont, setLargeFont] = useState<boolean>(true)
  const [slides, setSlides] = useState<GuidedSlideItem[]>([])
  const [busy, setBusy] = useState(false)
  const [statusText, setStatusText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [exportedPath, setExportedPath] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  const selectedStyle = useMemo(
    () => SLIDES_EXPORT_STYLES.find((s) => s.id === styleId) ?? SLIDES_EXPORT_STYLES[0]!,
    [styleId],
  )

  useEffect(() => {
    if (!open) {
      abortRef.current?.abort()
      abortRef.current = null
      setBusy(false)
    }
  }, [open])

  if (!open) return null

  const handleGenerateOutline = async () => {
    const trimmed = sourceText.trim()
    if (!trimmed) {
      setError('当前文档内容为空，请先输入内容后再生成 PPT。')
      return
    }
    setError(null)
    setBusy(true)
    setStatusText('正在通过 AI 管线分析文档结构并规划大纲...')
    const ac = new AbortController()
    abortRef.current = ac
    const scenarioMeta = SCENARIOS.find((s) => s.id === scenario) ?? SCENARIOS[0]!
    const excerpt = trimmed.slice(0, 12000)

    const system =
      'You are a presentation architect for GenOffice Slides. ' +
      'Convert the provided document into a concise, projection-readable slide deck outline. ' +
      'Return ONLY a valid JSON array (no markdown fences, no commentary). ' +
      'Each item must have: {"title": string, "badge": string (short 1-2 word tag), "layout": "cover"|"cards"|"bullets"|"summary", "bullets": string[] (2-4 concise points, <= 38 chars each so fonts stay large and never overflow)}. ' +
      'Slide 1 must be layout "cover". Keep language consistent with the source document.'

    const user =
      `Document title: ${sourceTitle || '未命名文档'}\n` +
      `Scenario: ${scenarioMeta.label} (${scenarioMeta.hint})\n` +
      `Target slide count: ${slideCount}\n` +
      `Visual style: ${selectedStyle.zh}\n\n` +
      `Source document:\n${excerpt}`

    try {
      const result = await streamPromptText(
        aiApi,
        { system, user },
        (partial) => {
          setStatusText(`AI 正在规划大纲（已接收 ${partial.length} 字符）...`)
        },
        ac.signal,
      )
      const parsed = parseSlidesJson(result, sourceTitle)
      setSlides(parsed)
      setStep(2)
      setStatusText('')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
      abortRef.current = null
    }
  }

  const handleExport = async () => {
    setError(null)
    setBusy(true)
    setStatusText('正在生成高可读性可编辑 PPTX...')
    try {
      const res = await onExportPptx({
        title: slides[0]?.title || sourceTitle || '演示文稿',
        subtitle: slides[0]?.bullets.join(' · ') ?? '',
        style: selectedStyle,
        largeFont,
        slides,
      })
      if (!res.ok) {
        if (res.error && res.error !== 'cancelled') setError(res.error)
        return
      }
      setExportedPath(res.path ?? null)
      setStep(3)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
      setStatusText('')
    }
  }

  const updateSlide = (idx: number, patch: Partial<GuidedSlideItem>) => {
    setSlides((prev) => prev.map((s, i) => (i === idx ? { ...s, ...patch } : s)))
  }

  const removeSlide = (idx: number) => {
    setSlides((prev) => (prev.length > 1 ? prev.filter((_, i) => i !== idx) : prev))
  }

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        background: 'rgba(15, 23, 42, 0.45)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose()
      }}
    >
      <div
        style={{
          width: 'min(760px, 95vw)',
          maxHeight: '88vh',
          background: 'var(--bg-surface, #ffffff)',
          color: 'var(--text-primary, #0f172a)',
          borderRadius: 14,
          boxShadow: '0 24px 60px rgba(0,0,0,0.22)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          border: '1px solid var(--border-subtle, #e2e8f0)',
        }}
      >
        {/* Header */}
        <div
          style={{
            padding: '16px 20px',
            borderBottom: '1px solid var(--border-subtle, #e2e8f0)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <div>
            <div style={{ fontSize: 16, fontWeight: 600 }}>文档一键转 PPT（引导式 AI 生成）</div>
            <div style={{ fontSize: 12, opacity: 0.7, marginTop: 2 }}>
              步骤 {step} / 3 ·{' '}
              {step === 1 ? '设定风格与演示目标' : step === 2 ? '审阅与微调 AI 大纲' : '生成完成'}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            style={{
              border: 'none',
              background: 'transparent',
              fontSize: 18,
              cursor: 'pointer',
              color: 'inherit',
              padding: '4px 8px',
            }}
          >
            ×
          </button>
        </div>

        {/* Body */}
        <div style={{ padding: 20, overflowY: 'auto', flex: 1 }}>
          {error && (
            <div
              style={{
                marginBottom: 14,
                padding: '10px 12px',
                borderRadius: 8,
                background: '#fef2f2',
                color: '#b91c1c',
                fontSize: 13,
                border: '1px solid #fecaca',
              }}
            >
              {error}
            </div>
          )}

          {step === 1 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
              <div
                style={{
                  padding: '10px 14px',
                  borderRadius: 8,
                  background: 'var(--bg-subtle, #f8fafc)',
                  fontSize: 13,
                }}
              >
                当前文档：<strong>{sourceTitle || '未命名文档'}</strong>（约{' '}
                {sourceText.trim().length} 字）
              </div>

              <div>
                <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>
                  1. 选择视觉主题
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 8 }}>
                  {SLIDES_EXPORT_STYLES.map((s) => {
                    const active = s.id === styleId
                    return (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => setStyleId(s.id)}
                        style={{
                          padding: 10,
                          borderRadius: 10,
                          border: active ? `2px solid ${s.accent}` : '1px solid #cbd5e1',
                          background: s.bg,
                          color: s.ink,
                          cursor: 'pointer',
                          textAlign: 'left',
                        }}
                      >
                        <div
                          style={{
                            width: 24,
                            height: 6,
                            borderRadius: 3,
                            background: s.accent,
                            marginBottom: 8,
                          }}
                        />
                        <div style={{ fontSize: 12, fontWeight: 600 }}>{s.zh}</div>
                      </button>
                    )
                  })}
                </div>
              </div>

              <div>
                <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>
                  2. 选择演示场景
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 8 }}>
                  {SCENARIOS.map((sc) => {
                    const active = sc.id === scenario
                    return (
                      <button
                        key={sc.id}
                        type="button"
                        onClick={() => setScenario(sc.id)}
                        style={{
                          padding: '10px 12px',
                          borderRadius: 8,
                          border: active ? '2px solid #2459B8' : '1px solid #cbd5e1',
                          background: active ? 'rgba(36,89,184,0.06)' : 'transparent',
                          color: 'inherit',
                          cursor: 'pointer',
                          textAlign: 'left',
                        }}
                      >
                        <div style={{ fontSize: 13, fontWeight: 600 }}>{sc.label}</div>
                        <div style={{ fontSize: 11, opacity: 0.72, marginTop: 2 }}>{sc.hint}</div>
                      </button>
                    )
                  })}
                </div>
              </div>

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 16,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: 13, fontWeight: 600 }}>3. 目标页数：</span>
                  {[5, 6, 8, 10].map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setSlideCount(n)}
                      style={{
                        padding: '4px 10px',
                        borderRadius: 6,
                        border: slideCount === n ? '1.5px solid #2459B8' : '1px solid #cbd5e1',
                        background: slideCount === n ? '#2459B8' : 'transparent',
                        color: slideCount === n ? '#fff' : 'inherit',
                        fontSize: 12,
                        cursor: 'pointer',
                      }}
                    >
                      {n} 页
                    </button>
                  ))}
                </div>

                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    fontSize: 13,
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={largeFont}
                    onChange={(e) => setLargeFont(e.target.checked)}
                  />
                  <span>大字投影模式（防止字过小、容器居中对齐）</span>
                </label>
              </div>
            </div>
          )}

          {step === 2 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ fontSize: 13, opacity: 0.75 }}>
                已生成 {slides.length} 页大纲，可直接编辑标题或要点，确认后一键导出并在 Slides
                中打开：
              </div>
              {slides.map((s, idx) => (
                <div
                  key={idx}
                  style={{
                    padding: 12,
                    borderRadius: 10,
                    border: '1px solid var(--border-subtle, #e2e8f0)',
                    background: 'var(--bg-subtle, #f8fafc)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span
                      style={{
                        padding: '2px 8px',
                        borderRadius: 999,
                        background: selectedStyle.accent,
                        color: '#fff',
                        fontSize: 11,
                        fontWeight: 600,
                      }}
                    >
                      P{idx + 1}
                    </span>
                    <input
                      value={s.title}
                      onChange={(e) => updateSlide(idx, { title: e.target.value })}
                      style={{
                        flex: 1,
                        fontSize: 14,
                        fontWeight: 600,
                        padding: '4px 8px',
                        borderRadius: 6,
                        border: '1px solid #cbd5e1',
                        background: '#fff',
                        color: '#0f172a',
                      }}
                    />
                    {slides.length > 1 && (
                      <button
                        type="button"
                        onClick={() => removeSlide(idx)}
                        style={{
                          border: 'none',
                          background: 'transparent',
                          color: '#ef4444',
                          fontSize: 12,
                          cursor: 'pointer',
                        }}
                      >
                        删除
                      </button>
                    )}
                  </div>
                  <textarea
                    value={s.bullets.join('\n')}
                    onChange={(e) =>
                      updateSlide(idx, {
                        bullets: e.target.value
                          .split('\n')
                          .map((l) => l.trim())
                          .filter(Boolean),
                      })
                    }
                    rows={Math.max(2, s.bullets.length)}
                    style={{
                      width: '100%',
                      fontSize: 12,
                      padding: '6px 8px',
                      borderRadius: 6,
                      border: '1px solid #cbd5e1',
                      background: '#fff',
                      color: '#334155',
                      resize: 'vertical',
                    }}
                  />
                </div>
              ))}
            </div>
          )}

          {step === 3 && (
            <div style={{ textAlign: 'center', padding: '28px 12px' }}>
              <div style={{ fontSize: 32, marginBottom: 10 }}>✓</div>
              <div style={{ fontSize: 16, fontWeight: 600, marginBottom: 6 }}>
                PPTX 已生成并打开
              </div>
              {exportedPath && (
                <div style={{ fontSize: 12, opacity: 0.7, wordBreak: 'break-all' }}>
                  {exportedPath}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          style={{
            padding: '12px 20px',
            borderTop: '1px solid var(--border-subtle, #e2e8f0)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <div style={{ fontSize: 12, opacity: 0.75 }}>{statusText}</div>
          <div style={{ display: 'flex', gap: 8 }}>
            {step === 2 && (
              <button
                type="button"
                disabled={busy}
                onClick={() => setStep(1)}
                style={{
                  padding: '7px 14px',
                  borderRadius: 8,
                  border: '1px solid #cbd5e1',
                  background: 'transparent',
                  color: 'inherit',
                  cursor: 'pointer',
                  fontSize: 13,
                }}
              >
                ← 上一步
              </button>
            )}
            {step === 1 && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleGenerateOutline()}
                style={{
                  padding: '7px 16px',
                  borderRadius: 8,
                  border: 'none',
                  background: '#2459B8',
                  color: '#fff',
                  cursor: busy ? 'wait' : 'pointer',
                  fontSize: 13,
                  fontWeight: 600,
                }}
              >
                {busy ? 'AI 规划中...' : 'AI 生成大纲 →'}
              </button>
            )}
            {step === 2 && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleExport()}
                style={{
                  padding: '7px 16px',
                  borderRadius: 8,
                  border: 'none',
                  background: '#2459B8',
                  color: '#fff',
                  cursor: busy ? 'wait' : 'pointer',
                  fontSize: 13,
                  fontWeight: 600,
                }}
              >
                {busy ? '正在生成...' : '生成并打开 PPTX →'}
              </button>
            )}
            {step === 3 && (
              <button
                type="button"
                onClick={onClose}
                style={{
                  padding: '7px 16px',
                  borderRadius: 8,
                  border: 'none',
                  background: '#2459B8',
                  color: '#fff',
                  cursor: 'pointer',
                  fontSize: 13,
                  fontWeight: 600,
                }}
              >
                完成
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
