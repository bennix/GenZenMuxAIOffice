import type { Editor } from '@tiptap/core'
import type { AgentSkill } from '@genoffice/agent-core'
import { AGENT_SYSTEM_PROMPT, buildDocContext, type AiTrack, type NumIds } from './protocol'
import { AGENT_TOOLS, executeTool, markDocSeen } from './tools'

/**
 * The docx capability as an AgentSkill: document skeleton context, the five
 * document tools, and the local executor. Future apps register their own
 * skills (Excel / PPT) against the same agent loop.
 */
export function createDocsSkill(
  getEditor: () => Editor,
  getNumIds: () => NumIds,
  getTrack?: () => AiTrack | undefined,
  layoutSnapshot?: () => Promise<Uint8Array | null>,
): AgentSkill {
  let previous: string[] | undefined
  const layoutTool = {
    name: 'inspect_word_layout',
    description: 'Inspect a 1-based page of the current Word layout. For pagination-sensitive edits, call before and after editing in the same run. Compares page dimensions, text, and text positions; image-only changes are not compared. Returns up to 12000 characters of page text.',
    inputSchema: { type: 'object' as const, properties: { page: { type: 'integer', minimum: 1 } }, required: ['page'] },
  }
  return {
    id: 'docx',
    systemPrompt: AGENT_SYSTEM_PROMPT + (layoutSnapshot ?
      '\nFor page-specific questions consult inspect_word_layout. For layout-sensitive edits, inspect the current version before and after editing, then report observed changes. Page numbers refer to the local Word-compatible renderer; native Microsoft Word pagination may differ.' : ''),
    tools: layoutSnapshot ? [...AGENT_TOOLS, layoutTool] : AGENT_TOOLS,
    buildContext: () => {
      const editor = getEditor()
      markDocSeen(editor) // the context the model receives is the freshness baseline for index-addressed writes
      return buildDocContext(editor)
    },
    executeTool: async (call, signal) => {
      if (call.name !== layoutTool.name || !layoutSnapshot) {
        return executeTool(getEditor(), call, getNumIds(), getTrack?.(), signal)
      }
      const summary = '检查 Word 分页'
      try {
        const page = call.input.page
        if (typeof page !== 'number' || !Number.isInteger(page) || page < 1) throw new Error('请指定从 1 开始的页码')
        const bytes = await layoutSnapshot()
        if (!bytes) throw new Error('当前文稿不可用')
        const { inspectWordLayout } = await import('../word-layout/inspect')
        const { signatures, ...info } = await inspectWordLayout(bytes, page, signal)
        const changedPages = previous ? Array.from({length: Math.max(previous.length, signatures.length)},
          (_, i) => i).filter(i => signatures[i] !== previous![i]).map(i => i + 1) : null
        previous = signatures
        return { output: JSON.stringify({page, ...info, changedPages}), summary, mutated: false }
      } catch (error) {
        signal?.throwIfAborted()
        return { output: String(error), summary, mutated: false, isError: true }
      }
    },
  }
}
