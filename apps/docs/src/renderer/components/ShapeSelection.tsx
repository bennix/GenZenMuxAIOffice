import { createPortal } from 'react-dom'
import { useEffect, useState } from 'react'
import type { Editor } from '@tiptap/core'
import { NodeSelection } from '@tiptap/pm/state'
import {
  applyImageWrap,
  buildShapeParagraphXml,
  type Block,
  type TextboxDisplay,
} from '@genoffice/docx-engine'
import { pmDocToSavePlan } from '../editor/convert'

/** Split an editable Word drawing group in one undoable transaction. */
export function ungroupShapes(editor: Editor, blocks: Block[]) {
  const { state, view } = editor
  const selection = state.selection
  if (!(selection instanceof NodeSelection) || !selection.node.attrs.shapeGroup) return
  const attrs = selection.node.attrs
  const xml: string =
    attrs.genXml ?? blocks.find((block) => block.docxIndex === attrs.docxIndex)?.originalXml ?? ''
  const group = /<wpg:wgp\b([^>]*)>([\s\S]*?)<\/wpg:wgp>/.exec(xml)
  const members = group?.[2]?.match(/<wps:wsp\b[\s\S]*?<\/wps:wsp>/g)
  const boxes = attrs.textboxes as TextboxDisplay[]
  if (!group || !members?.length || members.length !== boxes.length) return
  const frame = (view.nodeDOM(selection.from) as HTMLElement)?.querySelector('.doc-shape-frame')
  const anchor = view.nodeDOM(selection.from) as HTMLElement
  if (!frame || !anchor) return
  const zoom = parseFloat(getComputedStyle(view.dom.closest('.doc-zoom') ?? view.dom).zoom) || 1
  const rect = frame.getBoundingClientRect(),
    origin = anchor.getBoundingClientRect()
  const sx =
    rect.width /
    zoom /
    Math.max(1, ...boxes.map((b) => (b.offsetXEmu ?? 0) / 9525 + (b.widthPx ?? 1)))
  const sy =
    rect.height /
    zoom /
    Math.max(1, ...boxes.map((b) => (b.offsetYEmu ?? 0) / 9525 + (b.heightPx ?? 1)))
  const declarations = group[1]!.match(/xmlns:[\w.-]+="[^"]*"/g) ?? []
  const nodes = members.map((member, i) => {
    const box = boxes[i]!
    const w = Math.max(1, (box.widthPx ?? 1) * sx),
      h = Math.max(1, (box.heightPx ?? 1) * sy)
    const offset = {
      x: Math.round(((rect.left - origin.left) / zoom) * 9525 + (box.offsetXEmu ?? 0) * sx),
      y: Math.round(((rect.top - origin.top) / zoom) * 9525 + (box.offsetYEmu ?? 0) * sy),
    }
    // Floating members share the original paragraph origin without reflow between them.
    const wrap = attrs.imageWrap === 'behind' ? 'behind' : 'front'
    const shape = member
      .replace(/<wps:wsp\b[^>]*>/, (tag) => {
        const missing = declarations.filter((d) => !tag.includes(d.split('=')[0] + '='))
        return tag.slice(0, -1) + ' ' + missing.join(' ') + '>'
      })
      .replace(/<a:off\b[^>]*\/>/, '<a:off x="0" y="0"/>')
      .replace(
        /<a:ext\b[^>]*\/>/,
        `<a:ext cx="${Math.round(w * 9525)}" cy="${Math.round(h * 9525)}"/>`,
      )
    const fragment = xml
      .replace(group[0], () => shape)
      .replace(
        'uri="http://schemas.microsoft.com/office/word/2010/wordprocessingGroup"',
        'uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"',
      )
      .replace(
        /<wp:extent\b[^>]*\/>/,
        `<wp:extent cx="${Math.round(w * 9525)}" cy="${Math.round(h * 9525)}"/>`,
      )
      .replace(
        /(<wp:docPr\b[^>]*\bid=")\d+"/,
        (_, prefix) => prefix + String(crypto.getRandomValues(new Uint32Array(1))[0] || 1) + '"',
      )
    return selection.node.type.create({
      blockType: 'passthrough',
      label: '形状 · ' + (box.prst ?? '矩形'),
      genXml: applyImageWrap(fragment, wrap, offset),
      imageWrap: wrap,
      shapeWrapEdited: true,
      imageOffsetXEmu: offset.x,
      imageOffsetYEmu: offset.y,
      textboxes: [
        {
          ...box,
          widthPx: w,
          heightPx: h,
          minHeightPx: h,
          floating: false,
          offsetXEmu: 0,
          offsetYEmu: 0,
        },
      ],
    })
  })
  const tr = state.tr.replaceWith(selection.from, selection.to, nodes)
  view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, selection.from)))
}

export function ShapeSelection({ editor, blocks }: { editor: Editor; blocks: Block[] }) {
  const [open, show] = useState(false)
  const [selected, select] = useState<number[]>([])
  const [error, setError] = useState('')
  useEffect(() => {
    if (!open) return
    const reset = () => {
      select([])
      show(false)
    }
    document.body.classList.add('ipad-selecting-shapes')
    let press: { id: number; pos: number; x: number; y: number } | undefined
    const down = (event: PointerEvent) => {
      press = undefined
      if (!event.isPrimary || event.button !== 0) return
      const hit =
        event.target instanceof Element
          ? event.target.closest('.doc-textbox,.doc-shape-frame')
          : null
      const wrapper = hit?.closest('.doc-protected')
      if (!wrapper || !editor.view.dom.contains(wrapper)) return
      const at = editor.view.posAtDOM(wrapper, 0)
      const pos = [at, at - 1].find((p) => p >= 0 && editor.view.nodeDOM(p) === wrapper)
      if (pos == null) return
      event.preventDefault()
      event.stopImmediatePropagation()
      press = { id: event.pointerId, pos, x: event.clientX, y: event.clientY }
    }
    const cancelPress = () => {
      press = undefined
    }
    const up = (event: PointerEvent) => {
      if (!press || press.id !== event.pointerId) return
      const { x, y, pos } = press
      cancelPress()
      if (Math.hypot(event.clientX - x, event.clientY - y) > 8) return
      event.preventDefault()
      event.stopImmediatePropagation()
      setError('')
      select((values) =>
        values.includes(pos) ? values.filter((p) => p !== pos) : [...values, pos],
      )
    }
    editor.on('update', reset)
    document.addEventListener('pointerdown', down, true)
    document.addEventListener('pointerup', up, true)
    document.addEventListener('pointercancel', cancelPress, true)
    document.addEventListener('scroll', cancelPress, true)
    return () => {
      editor.off('update', reset)
      document.body.classList.remove('ipad-selecting-shapes')
      document.removeEventListener('pointerdown', down, true)
      document.removeEventListener('pointerup', up, true)
      document.removeEventListener('pointercancel', cancelPress, true)
      document.removeEventListener('scroll', cancelPress, true)
    }
  }, [open, editor])
  useEffect(() => {
    if (!open) return
    const elements = selected
      .map((pos) => editor.view.nodeDOM(pos))
      .filter((el): el is HTMLElement => el instanceof HTMLElement)
    elements.forEach((el) => el.classList.add('ipad-shape-picked'))
    return () => elements.forEach((el) => el.classList.remove('ipad-shape-picked'))
  }, [open, selected, editor])
  const choices: { pos: number; label: string }[] = []
  if (open)
    editor.state.doc.descendants((node, pos) => {
      if (node.attrs.textboxes?.length) choices.push({ pos, label: node.attrs.label || '形状' })
    })
  function apply() {
    const positions = [...selected].sort((a, b) => a - b)
    const first = positions[0]
    if (first == null) return
    const { state, view } = editor
    if (positions.length === 1) {
      view.dispatch(state.tr.setSelection(NodeSelection.create(state.doc, first)).scrollIntoView())
      show(false)
      return
    }
    const shapes = positions.map((pos) => {
      const node = state.doc.nodeAt(pos)
      const wrapper = view.nodeDOM(pos) as HTMLElement | null
      const box = wrapper?.querySelector<HTMLElement>('.doc-textbox')
      if (!box || node?.attrs.textboxes?.length !== 1) return null
      const saved = pmDocToSavePlan({ type: 'doc', content: [node.toJSON()] }, blocks).saveBlocks[0]
      const xml =
        saved?.kind === 'xml'
          ? saved.xml
          : saved?.kind === 'original'
            ? blocks.find((b) => b.docxIndex === saved.docxIndex)?.originalXml
            : ''
      const drawings = xml?.match(/<wps:wsp\b[\s\S]*?<\/wps:wsp>/g)
      if (
        drawings?.length !== 1 ||
        !drawings[0]?.includes('<a:xfrm') ||
        (xml?.match(/<w:drawing\b/g) ?? []).length !== 1 ||
        xml?.includes('<w:sectPr')
      )
        return null
      return { node, rect: box.getBoundingClientRect(), xml: drawings[0], pos }
    })
    if (shapes.some((s) => !s)) {
      setError('请选择两个或更多独立的 DrawingML 形状。')
      return
    }
    const items = shapes.filter((s) => s !== null)
    const zoom =
      parseFloat(getComputedStyle(editor.view.dom.closest('.doc-zoom') ?? editor.view.dom).zoom) ||
      1
    const emu = (px: number) => Math.round((px * 9525) / zoom)
    const x = Math.min(...items.map((s) => s.rect.left)),
      y = Math.min(...items.map((s) => s.rect.top))
    const cx = Math.max(1, emu(Math.max(...items.map((s) => s.rect.right)) - x)),
      cy = Math.max(1, emu(Math.max(...items.map((s) => s.rect.bottom)) - y))
    const boxes: TextboxDisplay[] = []
    const children = items
      .map((s) => {
        const ox = emu(s.rect.left - x),
          oy = emu(s.rect.top - y)
        const w = emu(s.rect.width),
          h = emu(s.rect.height)
        boxes.push({
          ...s.node.attrs.textboxes[0],
          floating: true,
          offsetXEmu: ox,
          offsetYEmu: oy,
          widthPx: w / 9525,
          heightPx: h / 9525,
        })
        return s.xml
          .replace(/<a:off\b[^>]*\/>/, `<a:off x="${ox}" y="${oy}"/>`)
          .replace(/<a:ext\b[^>]*\/>/, `<a:ext cx="${w}" cy="${h}"/>`)
      })
      .join('')
    const uri = 'http://schemas.microsoft.com/office/word/2010/wordprocessingGroup'
    const group = `<wpg:wgp xmlns:wpg="${uri}" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wpg:cNvGrpSpPr/><wpg:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/><a:chOff x="0" y="0"/><a:chExt cx="${cx}" cy="${cy}"/></a:xfrm></wpg:grpSpPr>${children}</wpg:wgp>`
    const template = buildShapeParagraphXml({
      prst: 'rect',
      widthEmu: cx,
      heightEmu: cy,
      id: Math.floor(Math.random() * 900000) + 100000,
    })
    const drawing = template
      .match(/<w:drawing>[\s\S]*?<\/w:drawing>/)![0]
      .replace(/uri="[^"]*wordprocessingShape"/, `uri="${uri}"`)
      .replace(/<wps:wsp\b[\s\S]*?<\/wps:wsp>/, group)
    const anchor = (view.nodeDOM(first) as HTMLElement).getBoundingClientRect()
    const offset = { x: emu(x - anchor.left), y: emu(y - anchor.top) }
    const xml = applyImageWrap(`<w:p><w:r>${drawing}</w:r></w:p>`, 'front', offset)
    const grouped = state.schema.nodes.docProtected!.create({
      blockType: 'passthrough',
      label: '组合形状',
      genXml: xml,
      shapeGroup: true,
      textboxes: boxes,
      imageWidthPx: cx / 9525,
      imageHeightPx: cy / 9525,
      imageWrap: 'front',
      imageOffsetXEmu: offset.x,
      imageOffsetYEmu: offset.y,
    })
    const tr = state.tr
    for (const s of items.slice().reverse()) tr.delete(s.pos, s.pos + s.node.nodeSize)
    tr.insert(first, grouped)
    view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, first)))
    show(false)
  }
  return (
    <>
      <button
        className="ribbon-tab"
        onClick={() => {
          select([])
          setError('')
          show(true)
        }}
      >
        多选形状
      </button>
      {open &&
        createPortal(
          <dialog open className="ipad-shape-selection" aria-label="多选形状">
            <strong aria-live="polite">已选 {selected.length} 个形状</strong>
            <p>点按形状可选中，再点一次取消。也可在下方勾选。</p>
            <div className="ipad-shape-options">
              {choices.map((c, i) => (
                <label key={c.pos}>
                  <input
                    type="checkbox"
                    checked={selected.includes(c.pos)}
                    onChange={(e) =>
                      select(
                        e.target.checked
                          ? [...selected, c.pos]
                          : selected.filter((p) => p !== c.pos),
                      )
                    }
                  />
                  {i + 1} · {c.label}
                </label>
              ))}
            </div>
            {error && <p>{error}</p>}
            <div className="ipad-shape-actions">
              <button
                disabled={!selected.length}
                onClick={() => {
                  select([])
                  setError('')
                }}
              >
                清空选择
              </button>
              <button
                onClick={() => {
                  select([])
                  show(false)
                }}
              >
                退出多选
              </button>
              <button disabled={!selected.length} onClick={apply}>
                {selected.length > 1 ? '组合所选形状' : '选中形状'}
              </button>
            </div>
          </dialog>,
          document.body,
        )}
    </>
  )
}
