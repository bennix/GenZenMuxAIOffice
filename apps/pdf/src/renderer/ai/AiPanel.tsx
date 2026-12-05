import { isIPadApp } from '../ipad-platform'
import { useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent, ReactElement } from 'react'
import { AgentLoop, composeSkills } from '@genoffice/agent-core'
import type { AgentImage } from '@genoffice/agent-core'
import type { AiSettings } from '@genoffice/ai-provider'
import {
  AiComposer,
  AiTypingIndicator,
  ConnectButton,
  copyTextToClipboard,
  Markdown,
} from '@genoffice/ui'
import { removeConnectCommand } from '@genoffice/electron-utils/connect'
import { appendLocalMemoryContext } from '@genoffice/project-store/knowledge-context'
import { aiLangDirective, t as tGlobal, useI18n } from '../i18n/locale'
import sendEnterOn from '../assets/send-enter-on.png'
import sendEnterOff from '../assets/send-enter-off.png'
import sendStop from '../assets/send-stop.png'
import { createPdfSkill } from './pdf-skill'
import { createDocumentResearchSkill } from '@genoffice/ai-provider/research-skill'
import { createFilesSkill } from './files-skill'
import { mergeAttachmentResult } from './attachment-state'
import type { PdfAiRegionContext } from './region-context'
import { createElectronTransport } from './transport'
import type { PdfAiDeps } from './tools'
import type { AttachmentAddResult, AttachmentMeta } from '../../shared/ipc'

const PANEL_WIDTH_KEY = 'pdf-ai-panel-width'
const PANEL_WIDTH_DEFAULT = 360
const PANEL_WIDTH_MIN = 280

function clampPanelWidth(w: number): number {
  return Math.min(Math.max(w, PANEL_WIDTH_MIN), Math.min(720, Math.round(window.innerWidth * 0.6)))
}

function loadPanelWidth(): number {
  const saved = Number(localStorage.getItem(PANEL_WIDTH_KEY))
  return Number.isFinite(saved) && saved > 0 ? clampPanelWidth(saved) : PANEL_WIDTH_DEFAULT
}

function regionPageLabel(context: PdfAiRegionContext): string {
  const pages = context.pageNumbers.length ? context.pageNumbers : [context.pageNumber]
  if (pages.length === 1) return `第 ${pages[0]} 页`
  const consecutive = pages.every((page, index) => index === 0 || page === pages[index - 1]! + 1)
  return consecutive
    ? `第 ${pages[0]}–${pages[pages.length - 1]} 页（${pages.length} 页）`
    : `第 ${pages.join('、')} 页`
}

interface ToolActivity {
  name: string
  summary: string
  isError?: boolean
  output?: string
}

interface ChatEntry {
  role: 'user' | 'assistant'
  text: string
  streaming?: boolean
  isError?: boolean
  /** the run failed and this user message was rolled back out of the model context */
  undelivered?: boolean
  tools?: ToolActivity[]
  attachments?: AttachmentMeta[]
  regionContext?: PdfAiRegionContext
}

type Phase = 'thinking' | 'replying' | 'working'

export function AiPanel({
  api,
  filePath,
  onCollapse,
  preset,
  regionContext,
  regionSelecting,
  onRequestRegionContext,
  onClearRegionContext,
}: {
  api: PdfAiDeps
  /** Absolute path of the open PDF, used as the stable chat-history identity. */
  filePath: string | null
  onCollapse: () => void
  /** Ribbon AI buttons push a one-shot prompt; a new nonce triggers an auto-run */
  preset?: { text: string; nonce: number } | null
  regionContext: PdfAiRegionContext | null
  regionSelecting: boolean
  onRequestRegionContext: () => void
  onClearRegionContext: () => void
}): ReactElement {
  const { lang, t } = useI18n()
  const [chat, setChat] = useState<ChatEntry[]>([])
  const [historicChat, setHistoricChat] = useState<ChatEntry[]>([])
  const [prompt, setPrompt] = useState('')
  const [connectNonce, setConnectNonce] = useState(0)
  const [busy, setBusy] = useState(false)
  const [copiedMessage, setCopiedMessage] = useState<string | null>(null)
  const [phase, setPhase] = useState<Phase>('thinking')
  const [attachments, setAttachments] = useState<AttachmentMeta[]>([])
  const [attachmentPreviews, setAttachmentPreviews] = useState<Record<string, string>>({})
  const [attachNotice, setAttachNotice] = useState('')
  const [dragOver, setDragOver] = useState(false)
  const chatRef = useRef<HTMLDivElement>(null)
  const stickToBottomRef = useRef(true)
  const [panelWidth, setPanelWidth] = useState(loadPanelWidth)
  const [resizing, setResizing] = useState(false)
  const asideRef = useRef<HTMLElement>(null)

  // The .ai-dock wrapper owns the animated width (docs-style 180ms slide);
  // it tracks the resizable panel width through this variable
  useEffect(() => {
    const dock = asideRef.current?.closest('.ai-dock') as HTMLElement | null
    dock?.style.setProperty('--ai-panel-width', `${panelWidth}px`)
  }, [panelWidth])
  const settingsRef = useRef<AiSettings | null>(null)
  const langRef = useRef(lang)
  langRef.current = lang
  const apiRef = useRef(api)
  apiRef.current = api
  const attachmentsRef = useRef(attachments)
  attachmentsRef.current = attachments
  const regionContextRef = useRef(regionContext)
  regionContextRef.current = regionContext
  const availableAttachmentsRef = useRef<AttachmentMeta[]>([])
  const chatIdsRef = useRef<{ projectId: string; chatId: string } | null>(null)
  const pendingPersistRef = useRef<
    Array<{
      role: 'user' | 'assistant'
      text: string
      tools?: ToolActivity[]
      attachments?: AttachmentMeta[]
    }>
  >([])
  const runToolsRef = useRef<ToolActivity[]>([])

  const persistMessage = (
    role: 'user' | 'assistant',
    text: string,
    tools?: ToolActivity[],
    messageAttachments?: AttachmentMeta[],
  ): void => {
    const projectApi = window.projectApi
    if (!projectApi) return
    const ids = chatIdsRef.current
    if (!ids) {
      pendingPersistRef.current.push({ role, text, tools, attachments: messageAttachments })
      return
    }
    void projectApi
      .appendChat({
        projectId: ids.projectId,
        chatId: ids.chatId,
        role,
        text,
        ...(tools?.length ? { tools } : {}),
        ...(messageAttachments?.length
          ? {
              attachments: messageAttachments.map((attachment) => ({
                name: attachment.name,
                path: attachment.path,
                ext: attachment.ext,
                sizeBytes: attachment.sizeBytes,
              })),
            }
          : {}),
      })
      .catch(() => {
        /* Chat persistence must never interrupt document work. */
      })
  }

  const patchLast = (patch: Partial<ChatEntry> | ((last: ChatEntry) => Partial<ChatEntry>)) => {
    setChat((prev) => {
      const next = [...prev]
      const last = next[next.length - 1]
      if (!last || last.role !== 'assistant') return prev
      next[next.length - 1] = { ...last, ...(typeof patch === 'function' ? patch(last) : patch) }
      return next
    })
  }

  // The loop is built once; every mutable value goes through a ref getter
  const loopRef = useRef<AgentLoop | null>(null)
  if (!loopRef.current) {
    const deps: PdfAiDeps = {
      doc: () => apiRef.current.doc(),
      fileName: () => apiRef.current.fileName(),
      pageCount: () => apiRef.current.pageCount(),
      currentPage: () => apiRef.current.currentPage(),
      readOnly: () => apiRef.current.readOnly(),
      outline: () => apiRef.current.outline(),
      searchIndex: () => apiRef.current.searchIndex(),
      isDeleted: (i) => apiRef.current.isDeleted(i),
      gotoPage: (p) => apiRef.current.gotoPage(p),
      addMarkup: (type, idx, rects) => apiRef.current.addMarkup(type, idx, rects),
      editText: (input) => apiRef.current.editText(input),
      editFonts: () => apiRef.current.editFonts(),
      formEdits: () => apiRef.current.formEdits(),
      applyFormEdit: (v) => apiRef.current.applyFormEdit(v),
      rotatePage: (idx, dir) => apiRef.current.rotatePage(idx, dir),
      deletePage: (idx) => apiRef.current.deletePage(idx),
      pageGeom: (idx) => apiRef.current.pageGeom(idx),
      listImages: () => apiRef.current.listImages(),
      isImageClaimed: (ref) => apiRef.current.isImageClaimed(ref),
      insertImage: (idx, png, rect, layer) => apiRef.current.insertImage(idx, png, rect, layer),
      transformImage: (ref, rect, layer, quarterTurns) =>
        apiRef.current.transformImage(ref, rect, layer, quarterTurns),
      replaceImage: (ref, png) => apiRef.current.replaceImage(ref, png),
      deleteImage: (ref) => apiRef.current.deleteImage(ref),
      searchImages: (query, max) => apiRef.current.searchImages(query, max),
      generateImage: (op) => apiRef.current.generateImage(op),
      fetchImage: (url) => apiRef.current.fetchImage(url),
    }
    loopRef.current = new AgentLoop({
      transport: createElectronTransport(() => settingsRef.current!),
      skill: composeSkills('pdf+files', '', [
        createPdfSkill(deps),
        createDocumentResearchSkill(
          {
            readDocument: async () => {
              const index = await apiRef.current.searchIndex()
              if (!index) return ''
              return index
                .map((page, i) => `[Page ${i + 1}]\n${page.text}`)
                .join('\n\n')
                .slice(0, 12000)
            },
            search: async (query) => (await window.pdfApi.webSearch(query, 4)).results,
            send: async (prompt, signal) => {
              if (signal.aborted) throw new DOMException('已停止。', 'AbortError')
              const settings = settingsRef.current
              if (!settings) return { ok: false, error: '请先配置 AI。' }
              return window.pdfApi.aiChat({ settings, ...prompt })
            },
          },
          { writeBack: 'chat' },
        ),
        createFilesSkill(() => availableAttachmentsRef.current),
      ]),
      systemSuffix: () => aiLangDirective(langRef.current),
      events: {
        onText: (text) => {
          setPhase('replying')
          patchLast({ text })
        },
        onToolExecuted: ({ call, execution }) => {
          setPhase('working')
          runToolsRef.current.push({
            name: call.name,
            summary: execution.summary,
            isError: execution.isError,
            output: execution.output?.slice(0, 2000),
          })
          patchLast((last) => ({
            tools: [
              ...(last.tools ?? []),
              {
                name: call.name,
                summary: execution.summary,
                isError: execution.isError,
                output: execution.output?.slice(0, 2000),
              },
            ],
          }))
        },
        onTurnEnd: () => {
          setPhase('thinking')
          patchLast({ streaming: false })
          setChat((prev) => [...prev, { role: 'assistant', text: '', streaming: true }])
        },
        onDone: ({ text, cancelled, turnLimit }) => {
          const final = turnLimit
            ? [text, tGlobal('aiTurnLimit')].filter(Boolean).join('\n\n')
            : text || (cancelled ? tGlobal('aiStopped') : '')
          patchLast((last) => ({
            streaming: false,
            text: final || (last.tools?.length ? last.text : tGlobal('aiNoReply')),
          }))
          if (!cancelled && (final || runToolsRef.current.length > 0)) {
            persistMessage('assistant', final, runToolsRef.current)
          }
          setBusy(false)
        },
        onError: (error) => {
          setChat((prev) => {
            const next = [...prev]
            // the loop rolled this run's user message out of the model context — surface that
            for (let i = next.length - 1; i >= 0; i--) {
              const entry = next[i]!
              if (entry.role === 'user') {
                next[i] = { ...entry, undelivered: true }
                break
              }
            }
            const last = next.at(-1)
            if (last?.role === 'assistant') {
              next[next.length - 1] = { ...last, streaming: false, text: error, isError: true }
            }
            return next
          })
          setBusy(false)
        },
      },
    })
  }

  useEffect(() => {
    const projectApi = window.projectApi
    if (!projectApi || !filePath) return
    let cancelled = false
    const tempChatId = `unsaved-${Date.now()}`
    void projectApi
      .resolveChat({ filePath, tempChatId })
      .then((ids) => {
        if (cancelled) return []
        chatIdsRef.current = ids
        for (const message of pendingPersistRef.current.splice(0)) {
          persistMessage(message.role, message.text, message.tools, message.attachments)
        }
        return projectApi.loadChat({ projectId: ids.projectId, chatId: ids.chatId, limit: 200 })
      })
      .then((messages) => {
        if (cancelled || messages.length === 0) return
        setHistoricChat(
          messages.map((message) => ({
            role: message.role,
            text: message.text,
            tools: message.tools?.map((tool) => ({
              name: tool.name,
              summary: tool.summary,
              isError: tool.isError,
              output: tool.output?.slice(0, 2000),
            })),
            attachments: message.attachments
              ?.filter((attachment) => attachment.path)
              .map((attachment) => ({
                name: attachment.name,
                path: attachment.path ?? '',
                ext: attachment.ext ?? '',
                sizeBytes: attachment.sizeBytes ?? 0,
              })),
          })),
        )
        if (!loopRef.current?.busy) {
          loopRef.current?.restore(
            messages.map((message) => ({ role: message.role, text: message.text })),
          )
        }
      })
      .catch(() => {
        /* History load failures are non-fatal. */
      })
    return () => {
      cancelled = true
    }
    // The parent keys the panel by file path, so every mounted panel owns one document only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filePath])

  useEffect(() => {
    if (stickToBottomRef.current) {
      chatRef.current?.scrollTo({ top: chatRef.current.scrollHeight })
    }
  }, [chat, busy])

  const onChatScroll = (): void => {
    const el = chatRef.current
    if (!el) return
    stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48
  }

  const send = (
    text: string,
    overrides?: {
      attachments?: AttachmentMeta[]
      regionContext?: PdfAiRegionContext | null
    },
  ): void => {
    const instruction = text.trim()
    const loop = loopRef.current
    if (!instruction || !loop || loop.busy) return
    const sentAttachments = overrides?.attachments ?? attachmentsRef.current
    const sentRegion =
      overrides && 'regionContext' in overrides
        ? (overrides.regionContext ?? null)
        : regionContextRef.current
    availableAttachmentsRef.current = sentAttachments
    stickToBottomRef.current = true
    setChat((prev) => [
      ...prev,
      {
        role: 'user',
        text: instruction,
        ...(sentAttachments.length ? { attachments: sentAttachments } : {}),
        ...(sentRegion ? { regionContext: sentRegion } : {}),
      },
      { role: 'assistant', text: '', streaming: true },
    ])
    setPrompt('')
    setAttachments([])
    setAttachNotice('')
    if (sentRegion) onClearRegionContext()
    setBusy(true)
    setPhase('thinking')
    runToolsRef.current = []
    persistMessage('user', instruction, undefined, sentAttachments)
    void (async () => {
      try {
        settingsRef.current = await window.pdfApi.getAiSettings()
        const images: AgentImage[] = []
        if (sentRegion) images.push({ base64: sentRegion.base64, mime: sentRegion.mime })
        for (const attachment of sentAttachments.filter((file) =>
          ['png', 'jpg', 'jpeg', 'gif', 'webp'].includes(file.ext),
        )) {
          const result = await window.pdfApi.readAttachmentImage(attachment.path)
          if (result.ok && result.base64 && result.mime) {
            images.push({ base64: result.base64, mime: result.mime })
          }
        }
        const contextualInstruction = sentRegion
          ? `[The first attached image combines the user-selected PDF regions from pages ${sentRegion.pageNumbers.join(', ')} in document order, from top to bottom. Preserve page continuity and use it as the primary context for this question.]\n${instruction}`
          : instruction
        const ids = chatIdsRef.current
        const memories = ids
          ? await window.projectApi?.searchKnowledge({
              query: instruction,
              projectId: ids.projectId,
              ...(filePath ? { sourceFile: filePath } : {}),
            })
          : []
        await loop.run(appendLocalMemoryContext(contextualInstruction, memories ?? []), images)
      } catch (err) {
        patchLast({
          streaming: false,
          text: err instanceof Error ? err.message : String(err),
          isError: true,
        })
        setBusy(false)
      }
    })()
  }

  const stop = (): void => loopRef.current?.cancel()

  const copyMessage = async (text: string, messageKey: string): Promise<void> => {
    if (!(await copyTextToClipboard(text))) return
    setCopiedMessage(messageKey)
    window.setTimeout(
      () => setCopiedMessage((current) => (current === messageKey ? null : current)),
      1200,
    )
  }

  const mergeAttachments = (result: AttachmentAddResult | null): void => {
    setAttachments((previous) => {
      const merged = mergeAttachmentResult(previous, result)
      setAttachNotice(merged.notice)
      return merged.items
    })
  }

  useEffect(() => {
    for (const file of attachments.filter((item) =>
      ['png', 'jpg', 'jpeg', 'gif', 'webp'].includes(item.ext),
    )) {
      if (attachmentPreviews[file.path]) continue
      void window.pdfApi.readAttachmentImage(file.path).then((result) => {
        if (result.ok && result.base64 && result.mime) {
          setAttachmentPreviews((previous) => ({
            ...previous,
            [file.path]: `data:${result.mime};base64,${result.base64}`,
          }))
        }
      })
    }
  }, [attachments, attachmentPreviews])

  const pasteFiles = async (files: File[]): Promise<void> => {
    for (const file of files) {
      const path = window.pdfApi.getPathForFile(file)
      if (path) {
        mergeAttachments(await window.pdfApi.addAttachmentPaths([path]))
      } else if (file.type.startsWith('image/')) {
        mergeAttachments(
          await window.pdfApi.addPastedImage(
            await file.arrayBuffer(),
            file.type.split('/')[1] || 'png',
          ),
        )
      }
    }
  }

  // One-click AI actions from the ribbon (same pattern as the docs ribbon presets)
  useEffect(() => {
    if (preset) send(preset.text)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once per nonce
  }, [preset?.nonce])

  // Re-clamp the persisted width when the window shrinks (max is 60% of the window)
  useEffect(() => {
    const onResize = (): void => setPanelWidth((w) => clampPanelWidth(w))
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const resizeCleanupRef = useRef<(() => void) | null>(null)
  useEffect(() => () => resizeCleanupRef.current?.(), [])

  /** Drag the right edge to resize: the panel is flush with the window's left edge, so width = clientX */
  const startResize = (e: ReactPointerEvent<HTMLDivElement>): void => {
    e.preventDefault()
    const resizer = e.currentTarget
    setResizing(true)
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    const onMove = (ev: PointerEvent): void => {
      setPanelWidth(clampPanelWidth(ev.clientX))
    }
    let done = false
    const cleanup = (): void => {
      if (done) return
      done = true
      resizeCleanupRef.current = null
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', cleanup)
      window.removeEventListener('pointercancel', cleanup)
      resizer.removeEventListener('lostpointercapture', cleanup)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      setResizing(false)
      setPanelWidth((w) => {
        localStorage.setItem(PANEL_WIDTH_KEY, String(Math.round(w)))
        return w
      })
    }
    resizeCleanupRef.current = cleanup
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', cleanup)
    window.addEventListener('pointercancel', cleanup)
    // lostpointercapture also fires if the resizer is unmounted mid-drag (panel collapse)
    resizer.addEventListener('lostpointercapture', cleanup)
    resizer.setPointerCapture(e.pointerId)
  }

  const typingLabel =
    phase === 'replying' ? t('aiReplying') : phase === 'working' ? t('aiWorking') : t('aiThinking')

  return (
    <aside
      data-ai-attachment-drop="true"
      ref={asideRef}
      className={`copilot${resizing ? ' ai-panel-resizing' : ''}${dragOver ? ' ai-panel-dragover' : ''}`}
      style={{ width: '100%' }}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes('Files')) {
          event.preventDefault()
          setDragOver(true)
        }
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragOver(false)
      }}
      onDrop={(event) => {
        event.preventDefault()
        setDragOver(false)
        const paths = Array.from(event.dataTransfer.files)
          .map((file) => window.pdfApi.getPathForFile(file))
          .filter(Boolean)
        if (paths.length) void window.pdfApi.addAttachmentPaths(paths).then(mergeAttachments)
      }}
    >
      <div
        className="ai-panel-resizer"
        onPointerDown={startResize}
        role="separator"
        aria-orientation="vertical"
        aria-label="ZenMux"
      />
      <header className="ai-panel-header">
        <span className="ai-panel-title">
          <ZenMuxMark size={22} />
          ZenMux
        </span>
        <div className="ai-panel-header-actions">
          {(chat.length > 0 || historicChat.length > 0) && (
            <button
              className="ai-header-btn"
              onClick={() => {
                stop()
                loopRef.current?.reset()
                setBusy(false)
                setChat([])
                setHistoricChat([])
                setAttachments([])
                setAttachNotice('')
                onClearRegionContext()
                if (regionSelecting) onRequestRegionContext()
              }}
              data-tip={t('aiNewChat')}
              aria-label={t('aiNewChat')}
            >
              <IconNewChat />
            </button>
          )}
          <button
            className="ai-header-btn"
            onClick={onCollapse}
            data-tip={t('aiCollapsePanel')}
            aria-label={t('aiCollapsePanel')}
          >
            <IconCollapse />
          </button>
        </div>
      </header>

      <div className="ai-chat" ref={chatRef} onScroll={onChatScroll}>
        {historicChat.length > 0 && (
          <>
            {historicChat.map((entry, index) => (
              <div
                key={`historic-${index}`}
                className={`ai-msg ai-msg-${entry.role} ai-msg-historic`}
              >
                {entry.role === 'user' && entry.attachments && entry.attachments.length > 0 && (
                  <SentAttachments attachments={entry.attachments} previews={attachmentPreviews} />
                )}
                {entry.tools && entry.tools.length > 0 && <ToolChipList tools={entry.tools} />}
                {entry.text &&
                  (entry.role === 'assistant' ? <Markdown text={entry.text} /> : entry.text)}
                {entry.text && (
                  <div className="ai-msg-toolbar">
                    {entry.role === 'assistant' && (
                      <ConnectButton api={window.pdfApi} text={entry.text} language={lang} />
                    )}
                    <button
                      className="ai-msg-tool-btn"
                      onClick={() => void copyMessage(entry.text, `historic-${index}`)}
                      aria-label={
                        entry.role === 'user' ? '复制提示词 / Copy prompt' : '复制回复 / Copy reply'
                      }
                      data-tip={
                        entry.role === 'user' ? '复制提示词 / Copy prompt' : '复制回复 / Copy reply'
                      }
                    >
                      {copiedMessage === `historic-${index}` ? '✓' : '⧉'}
                    </button>
                  </div>
                )}
              </div>
            ))}
            <div className="ai-history-sep">之前的对话 / Earlier messages</div>
          </>
        )}
        {chat.length === 0 && historicChat.length === 0 && (
          <div className="ai-chat-empty">
            <div className="ai-chat-empty-title">{t('aiEmptyTitle')}</div>
            <div className="ai-chat-empty-body">{t('aiEmptyBody')}</div>
            <div className="ai-quick-actions">
              <button className="ai-quick-btn" onClick={() => send(t('aiQuickSummaryPrompt'))}>
                {t('aiQuickSummary')}
              </button>
              <button className="ai-quick-btn" onClick={() => send(t('aiQuickKeyPointsPrompt'))}>
                {t('aiQuickKeyPoints')}
              </button>
            </div>
          </div>
        )}
        {chat.map((entry, i) => {
          if (entry.role === 'user') {
            return (
              <div key={i} className="ai-msg ai-msg-user">
                {entry.attachments && entry.attachments.length > 0 && (
                  <SentAttachments attachments={entry.attachments} previews={attachmentPreviews} />
                )}
                {entry.regionContext && <SentRegionContext context={entry.regionContext} />}
                {entry.text}
                {entry.undelivered && (
                  <div className="ai-msg-undelivered">
                    {t('aiUndelivered')}
                    {!busy && (
                      <button
                        className="ai-retry-btn"
                        onClick={() =>
                          send(entry.text, {
                            attachments: entry.attachments ?? [],
                            regionContext: entry.regionContext ?? null,
                          })
                        }
                      >
                        {t('aiRetry')}
                      </button>
                    )}
                  </div>
                )}
                {entry.text && (
                  <div className="ai-msg-toolbar">
                    <button
                      className="ai-msg-tool-btn"
                      onClick={() => void copyMessage(entry.text, `current-${i}`)}
                      aria-label="复制提示词 / Copy prompt"
                      data-tip="复制提示词 / Copy prompt"
                    >
                      {copiedMessage === `current-${i}` ? '✓' : '⧉'}
                    </button>
                  </div>
                )}
              </div>
            )
          }
          const hasTools = (entry.tools?.length ?? 0) > 0
          if (!entry.text && !hasTools) return null
          const nextEntry = chat[i + 1]
          const turnEnded = nextEntry ? nextEntry.role === 'user' : !busy
          const showConnect = !entry.streaming && turnEnded && !!entry.text && !entry.isError
          return (
            <div
              key={i}
              className={`ai-msg ai-msg-assistant${entry.isError ? ' ai-msg-error' : ''}`}
            >
              {hasTools && <ToolChipList tools={entry.tools!} />}
              {entry.text && <Markdown text={entry.text} />}
              {showConnect && (
                <div className="ai-msg-toolbar">
                  <ConnectButton api={window.pdfApi} text={entry.text} language={lang} />
                  <button
                    className="ai-msg-tool-btn"
                    onClick={() => void copyMessage(entry.text, `current-${i}`)}
                    aria-label="复制回复 / Copy reply"
                    data-tip="复制回复 / Copy reply"
                  >
                    {copiedMessage === `current-${i}` ? '✓' : '⧉'}
                  </button>
                </div>
              )}
            </div>
          )
        })}
        {/* In-progress state: a standalone three-dot row at the end of the stream, kept until done */}
        {busy && <AiTypingIndicator label={typingLabel} />}
      </div>

      <div className="ai-composer">
        {attachNotice && <div className="ai-attach-notice">{attachNotice}</div>}
        <AiComposer
          header={
            attachments.length > 0 || regionContext ? (
              <div className="ai-composer-contexts">
                {regionContext && (
                  <div
                    className="ai-region-context"
                    title={`PDF ${regionPageLabel(regionContext)}`}
                  >
                    <img
                      src={`data:${regionContext.mime};base64,${regionContext.base64}`}
                      alt={`PDF ${regionPageLabel(regionContext)} selected region`}
                    />
                    <span>框选上下文 · {regionPageLabel(regionContext)}</span>
                    <button
                      className="ai-attachment-thumb-remove"
                      onClick={onClearRegionContext}
                      aria-label="清除框选上下文 / Clear selected region"
                    >
                      ×
                    </button>
                  </div>
                )}
                {attachments.length > 0 && (
                  <div className="ai-attachments">
                    {attachments.map((file) => {
                      const preview = attachmentPreviews[file.path]
                      return (
                        <span
                          key={file.path}
                          className={preview ? 'ai-attachment-thumb' : 'ai-attachment-card'}
                          title={file.name}
                        >
                          {preview ? (
                            <img src={preview} alt={file.name} />
                          ) : (
                            <span>{file.name}</span>
                          )}
                          <button
                            className="ai-attachment-thumb-remove"
                            onClick={() =>
                              setAttachments((items) =>
                                items.filter((item) => item.path !== file.path),
                              )
                            }
                            aria-label={`Remove ${file.name}`}
                          >
                            ×
                          </button>
                        </span>
                      )
                    })}
                  </div>
                )}
              </div>
            ) : undefined
          }
          value={prompt}
          busy={busy}
          placeholder={isIPadApp && regionContext ? '想了解框选内容的哪一部分？' : t('aiComposerPlaceholder')}
          hintIdle={isIPadApp ? '输入问题后，轻点发送' : t('aiHintIdle')}
          hintBusy={t('aiHintBusy')}
          sendLabel={t('aiSend')}
          stopLabel={t('aiStop')}
          iconOnly={!isIPadApp}
          sendIconEnabled={<img src={sendEnterOn} alt="" aria-hidden />}
          sendIconDisabled={<img src={sendEnterOff} alt="" aria-hidden />}
          stopIcon={<img src={sendStop} alt="" aria-hidden />}
          language={lang}
          listOpenFiles={() => window.pdfApi.listOpenFiles()}
          onMentionFile={(file) => {
            void window.pdfApi.addAttachmentPaths([file.filePath]).then(mergeAttachments)
          }}
          onChange={(value) => {
            const command = removeConnectCommand(value)
            setPrompt(command.text)
            if (command.matched) setConnectNonce((nonce) => nonce + 1)
          }}
          onSend={() => send(prompt)}
          onStop={stop}
          onPasteFiles={(files) => void pasteFiles(files)}
          footerStart={
            <>
              <ConnectButton
                api={window.pdfApi}
                language={lang}
                text={[...chat].reverse().find((entry) => entry.role === 'assistant')?.text ?? ''}
                triggerNonce={connectNonce}
              />
              <button
                className="ai-attach-btn"
                onClick={() => void window.pdfApi.pickAttachments().then(mergeAttachments)}
                title="添加附件 / Attach files (最多 5 个)"
                aria-label="添加附件 / Attach files"
              >
                📎
              </button>
              <button
                className={`ai-region-select-btn${regionSelecting ? ' is-active' : ''}`}
                onClick={onRequestRegionContext}
                title={isIPadApp ? "轻点后，在 PDF 上拖出要提问的区域" : "跨页框选 PDF 内容作为 AI 上下文 / Select PDF regions across pages for AI"}
                aria-label="跨页框选 PDF 内容作为 AI 上下文 / Select PDF regions across pages for AI"
                aria-pressed={regionSelecting}
              >
                <RegionSelectIcon />
              </button>
            </>
          }
        />
      </div>
    </aside>
  )
}

function RegionSelectIcon(): ReactElement {
  return (
    <svg viewBox="0 0 24 24" width="19" height="19" fill="none" aria-hidden>
      <path
        d="M5 8V5h3M16 5h3v3M19 16v3h-3M8 19H5v-3"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
      />
      <path d="M8 12h8M12 8v8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  )
}

function SentRegionContext({ context }: { context: PdfAiRegionContext }): ReactElement {
  return (
    <div className="ai-sent-region">
      <img
        src={`data:${context.mime};base64,${context.base64}`}
        alt={`PDF ${regionPageLabel(context)} selected region`}
      />
      <span>框选上下文 · {regionPageLabel(context)}</span>
    </div>
  )
}

function SentAttachments({
  attachments,
  previews,
}: {
  attachments: AttachmentMeta[]
  previews: Record<string, string>
}): ReactElement {
  return (
    <div className="ai-sent-attachments">
      {attachments.map((file) =>
        previews[file.path] ? (
          <img key={file.path} src={previews[file.path]} alt={file.name} title={file.name} />
        ) : (
          <span key={file.path} title={file.name}>
            📎 {file.name}
          </span>
        ),
      )}
    </div>
  )
}

/** Tool row list (unified with docs/slides/sheets): dot + summary, expandable details when there's output */
/** Step-row status icons (timeline glyphs: 14px in a 20px slot, 1.6 stroke) */
function StepIcon({ status }: { status: 'running' | 'done' | 'error' }) {
  if (status === 'running') {
    return (
      <svg
        viewBox="0 0 24 24"
        width="14"
        height="14"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <path d="M6.5 3.5h11M6.5 20.5h11M8 3.5v3.2c0 2.6 4 4.2 4 5.3 0 1.1 4 2.7 4 5.3v3.2M16 3.5v3.2c0 2.6-4 4.2-4 5.3 0 1.1-4 2.7-4 5.3v3.2" />
      </svg>
    )
  }
  if (status === 'error') {
    return (
      <svg
        viewBox="0 0 24 24"
        width="14"
        height="14"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <circle cx="12" cy="12" r="9" />
        <path d="m9.2 9.2 5.6 5.6M14.8 9.2l-5.6 5.6" />
      </svg>
    )
  }
  return (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <circle cx="12" cy="12" r="9" />
      <path d="m8.5 12.4 2.4 2.4 4.6-5" />
    </svg>
  )
}

/** Tool activity group: a single quiet summary row
 *  that auto-opens while tools run, auto-collapses into "Worked · N steps" when they finish,
 *  and a manual toggle that always wins. Rows inside are step rows with 1px connectors. */
function ToolChipList({ tools }: { tools: ToolActivity[] }) {
  const { t: tr } = useI18n()
  const [expanded, setExpanded] = useState<Set<number>>(new Set())
  const [userOpen, setUserOpen] = useState<boolean | null>(null)

  const toggle = (j: number) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(j)) next.delete(j)
      else next.add(j)
      return next
    })
  }

  const open = userOpen ?? false
  const label = tr('aiWorkedSteps', { n: tools.length })

  return (
    <div className="ai-work-group">
      <button
        type="button"
        className={`ai-work-group-summary`}
        aria-expanded={open}
        onClick={() => setUserOpen(!open)}
      >
        <span className="ai-work-group-label">{label}</span>
        <span className={`ai-tool-chip-caret${open ? ' open' : ''}`} aria-hidden>
          ›
        </span>
      </button>
      <div className={`ai-work-group-body${open ? ' open' : ''}`}>
        <div className="ai-work-group-body-inner">
          {tools.map((tool, j) => {
            const hasOutput = !!tool.output
            const isOpen = expanded.has(j)
            const stepStatus = tool.isError ? 'error' : 'done'
            return (
              <div key={j} className="ai-step-row">
                <span className={`ai-step-icon ${stepStatus}`} aria-hidden>
                  <StepIcon status={stepStatus} />
                </span>
                <div className="ai-step-content">
                  {hasOutput ? (
                    <button
                      type="button"
                      className="ai-step-title clickable"
                      data-tip={tool.name}
                      aria-expanded={isOpen}
                      onClick={() => toggle(j)}
                    >
                      {tool.summary}
                    </button>
                  ) : (
                    <span className="ai-step-title" data-tip={tool.name}>
                      {tool.summary}
                    </span>
                  )}
                  {hasOutput && isOpen && (
                    <div className="ai-step-detail">
                      <div className="ai-tool-output">
                        <div className="ai-tool-output-pre">{tool.output}</div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

function Svg({ children }: { children: React.ReactNode }): ReactElement {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinecap="round"
      aria-hidden
    >
      {children}
    </svg>
  )
}

function IconNewChat(): ReactElement {
  return (
    <Svg>
      <path
        d="M13.5 7.2v-3A1.7 1.7 0 0 0 11.8 2.5H4.2a1.7 1.7 0 0 0-1.7 1.7v6.1a1.7 1.7 0 0 0 1.7 1.7h1.1v2l2.6-2h1.3"
        strokeLinejoin="round"
      />
      <path d="M12.2 9.4v4M10.2 11.4h4" />
    </Svg>
  )
}

/* Same glyph as the sheets IconCollapse (16×16 viewBox, 1.2/1.3 stroke), rendered at 15px */
function IconCollapse(): ReactElement {
  return (
    <svg
      width={15}
      height={15}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinecap="round"
      aria-hidden
    >
      {/* Mirrored: the AI panel docks on the LEFT, so the divider and arrow point left */}
      <rect x="1.5" y="2.5" width="13" height="11" rx="1" />
      <path d="M5.5 2.5v11" />
      <path d="M12.5 8H8.1M9.8 5.9 7.7 8l2.1 2.1" strokeWidth="1.3" strokeLinejoin="round" />
    </svg>
  )
}

/** ZenMux brand mark (rounded-square sparkle badge), inline so it renders
 * crisply at device resolution instead of going through <img> rasterization */
export function ZenMuxMark({ size = 18 }: { size?: number }): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 130 130.025"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden
    >
      <path
        d="M105.115 0H24.6428C11.0443 0 0 11.0686 0 24.6915V105.334C0 118.981 11.0199 130.025 24.6428 130.025H105.115C118.714 130.025 129.758 118.957 129.758 105.334V24.6915C129.758 11.0443 118.714 0 105.115 0ZM71.5201 35.2735C85.5078 33.1571 86.7729 31.9164 88.865 17.88C88.938 17.4421 89.3028 17.1259 89.7407 17.1259C90.1786 17.1259 90.5435 17.4421 90.6164 17.88C92.7328 31.8921 93.9735 33.1571 107.961 35.2735C108.399 35.3465 108.715 35.7114 108.715 36.1493C108.715 36.5871 108.399 36.952 107.961 37.025C93.9249 39.1414 92.7085 40.4064 90.5677 54.6131C90.5191 54.9537 90.2516 55.197 89.911 55.197C89.5704 55.197 89.3028 54.9537 89.2542 54.6131C87.1134 40.4064 85.5565 39.1658 71.4958 37.025C71.0579 36.952 70.7417 36.5871 70.7417 36.1493C70.7417 35.7114 71.0579 35.3465 71.4958 35.2735H71.5201ZM101.758 78.5261C101.758 78.8181 101.563 79.037 101.271 79.0856C92.3193 80.4236 91.5652 81.2264 90.2029 90.2759C90.1786 90.4948 89.9839 90.6408 89.7893 90.6408C89.5703 90.6408 89.4001 90.4948 89.3758 90.2759C88.0135 81.2507 87.0161 80.4479 78.0883 79.0856C77.7964 79.037 77.6017 78.7937 77.6017 78.5261C77.6017 78.2342 77.7964 78.0153 78.0883 77.9666C86.9918 76.6287 87.7703 75.8259 89.1326 66.898C89.1812 66.6061 89.4244 66.4115 89.692 66.4115C89.9839 66.4115 90.2028 66.6061 90.2515 66.898C91.5894 75.8259 92.3923 76.6043 101.296 77.9666C101.588 78.0153 101.782 78.2585 101.782 78.5261H101.758ZM16.5178 54.8077C16.5178 54.1023 17.0286 53.4941 17.7341 53.3968C40.1388 50.0154 42.1093 47.9963 45.4907 25.5672C45.588 24.8861 46.1961 24.3509 46.9016 24.3509C47.6071 24.3509 48.191 24.8617 48.3126 25.5672C51.694 47.9963 53.6887 50.0154 76.0691 53.3968C76.7503 53.4941 77.2855 54.1023 77.2855 54.8077C77.2855 55.5132 76.7746 56.1214 76.0691 56.2187C53.5914 59.6244 51.6696 61.6192 48.2639 84.3645C48.1909 84.8754 47.7287 85.2889 47.2179 85.2889C46.707 85.2889 46.2448 84.8997 46.1718 84.3645C42.7418 61.6435 40.2604 59.6244 17.7584 56.2187C17.0772 56.1214 16.542 55.5132 16.542 54.8077H16.5178ZM112.097 109.591C112.097 111.416 110.613 112.9 108.813 112.9H21.2614C19.4369 112.9 17.9774 111.416 17.9774 109.591V102.658C17.9774 100.834 19.4612 99.3497 21.2614 99.3497H108.813C110.637 99.3497 112.097 100.834 112.097 102.658V109.591Z"
        fill="currentColor"
      />
    </svg>
  )
}
