// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { createDocsSkill } from '../src/renderer/ai/docs-skill'
import { inspectWordLayout } from '../src/renderer/word-layout/inspect'

vi.mock('../src/renderer/word-layout/inspect', () => ({ inspectWordLayout: vi.fn() }))

describe('desktop Word pagination tool', () => {
  const unused = (): never => { throw new Error('Unexpected editor access') }
  const call = { id: 'inspect', name: 'inspect_word_layout', input: { page: 1 } }

  it('compares successive snapshots, including removed pages, without mutating the document', async () => {
    const snapshot = vi.fn(async () => new Uint8Array([1]))
    const skill = createDocsSkill(unused, unused, undefined, snapshot)
    const info = { pageText: '标题', sizePt: { width: 595, height: 842 } }
    vi.mocked(inspectWordLayout)
      .mockResolvedValueOnce({ ...info, pageCount: 3, signatures: ['a','b','c'] })
      .mockResolvedValueOnce({ ...info, pageCount: 2, signatures: ['a','d'] })
    const before = await skill.executeTool(call, new AbortController().signal)
    const after = await skill.executeTool(call, new AbortController().signal)
    expect(JSON.parse(before.output).changedPages).toBeNull()
    expect(JSON.parse(after.output).changedPages).toEqual([2,3])
    expect(after.mutated).toBe(false)
    expect(snapshot).toHaveBeenCalledTimes(2)
    expect(createDocsSkill(unused, unused).tools.some(tool => tool.name === call.name)).toBe(false)
  })
})
