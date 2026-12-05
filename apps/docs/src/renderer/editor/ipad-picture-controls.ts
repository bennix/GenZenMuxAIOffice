import { NodeSelection, Plugin } from '@tiptap/pm/state'

/** Keep touch targets in screen coordinates, outside cropped images and Word's drawing layers. */
export function ipadPictureControls() {
  return new Plugin({
    view(view) {
      const controls = document.createElement('div')
      controls.className = 'ipad-picture-controls'
      const button = (label: string, symbol: string) => {
        const el = document.createElement('button')
        el.type = 'button'
        el.ariaLabel = label
        el.textContent = symbol
        controls.append(el)
        return el
      }
      const move = button('移动图片', '✥')
      const resize = button('等比缩放图片', '↘')
      document.body.append(controls)
      const scroller = view.dom.closest('.editor-scroll')
      function selected() {
        const sel = view.state.selection
        if (!view.editable || !(sel instanceof NodeSelection)) return
        const shape = !!sel.node.attrs.textboxes?.length
        if (shape && sel.node.attrs.textboxes.length > 1 && !sel.node.attrs.shapeGroup) return
        if (!shape && sel.node.attrs.blockType !== 'image') return
        const wrapper = view.nodeDOM(sel.from)
        if (!(wrapper instanceof HTMLElement)) return
        const image = wrapper.querySelector<HTMLElement>(shape ? '.doc-shape-frame, .doc-textbox' : '.doc-img-wrap')
        if (image) return { sel, wrapper, image, shape }
      }
      let previewRect: DOMRect | undefined
      function update() {
        const item = selected()
        move.ariaLabel = item?.shape ? '移动形状' : '移动图片'
        resize.ariaLabel = item?.shape ? '等比缩放形状' : '等比缩放图片'
        const rect = previewRect ?? item?.image.getBoundingClientRect()
        const bounds = scroller?.getBoundingClientRect()
        const left = Math.max(rect?.left ?? 0, bounds?.left ?? 0, 0)
        const top = Math.max(rect?.top ?? 0, bounds?.top ?? 0, 0)
        const right = Math.min(rect?.right ?? 0, bounds?.right ?? innerWidth, innerWidth)
        const bottom = Math.min(rect?.bottom ?? 0, bounds?.bottom ?? innerHeight, innerHeight)
        controls.hidden = !rect || right <= left || bottom <= top
        if (controls.hidden) return
        move.style.left = Math.min(innerWidth - 44, left) + 'px'
        move.style.top = Math.min(innerHeight - 44, top) + 'px'
        resize.style.left = Math.max(0, right - 44) + 'px'
        resize.style.top = Math.max(0, bottom - 44) + 'px'
        if (right - left < 86 && bottom - top < 86)
          resize.style.left = Math.min(innerWidth - 44, left + 44) + 'px'
      }
      let cancel: (() => void) | undefined
      function begin(e: PointerEvent) {
        let item = selected()
        if (e.currentTarget === view.dom && e.isPrimary && view.editable && e.target instanceof Element) {
          const shape = e.target.closest('.doc-textbox,.doc-shape-frame')
          const wrapper = shape?.closest('.doc-protected')
          if (wrapper && !wrapper.classList.contains('doc-content-editing') && item?.wrapper !== wrapper) {
            const at = view.posAtDOM(wrapper,0)
            for (const pos of [at,at-1]) {
              if (pos >= 0 && view.nodeDOM(pos) === wrapper) {
                e.preventDefault()
                view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc,pos)))
                return
              }
            }
          }
        }
        if (!item || !e.isPrimary || e.button !== 0 || cancel) return
        const sizing = e.currentTarget === resize
        const direct = e.currentTarget === view.dom
        if (direct && item.wrapper.classList.contains('doc-content-editing')) return
        if (direct && (!(e.target instanceof Element) || !item.image.contains(e.target) || e.target.closest('.img-resize-handle'))) return
        e.preventDefault()
        e.stopPropagation()
        const image = item.image
        const rect = image.getBoundingClientRect()
        const parent = item.wrapper.getBoundingClientRect()
        const zoom = (rect.width / image.offsetWidth) || 1
        const attrs = item.sel.node.attrs
        const width = Number(item.shape && !attrs.shapeGroup ? attrs.textboxes[0].widthPx : attrs.imageWidthPx) || rect.width / zoom
        const height = Number(item.shape && !attrs.shapeGroup ? attrs.textboxes[0].heightPx : attrs.imageHeightPx) || rect.height / zoom
        const startX = e.clientX, startY = e.clientY
        let dx = 0, dy = 0
        const outline = document.createElement('div')
        outline.className = 'ipad-picture-drag-outline'
        outline.setAttribute('aria-hidden', 'true')
        const liveShape = sizing && item.shape
        const originalScale = image.style.scale
        const originalOrigin = image.style.transformOrigin
        let painted = false
        let frame = 0
        function paint() {
          frame = 0
          painted = true
          if (liveShape) {
            image.style.transformOrigin = 'top left'
            image.style.scale = String(scale())
            previewRect = image.getBoundingClientRect()
            update()
            return
          }
          if (!outline.isConnected) {
            document.body.append(outline)
            image.classList.add('ipad-picture-drag-source')
          }
          const factor = sizing ? scale() : 1
          previewRect = new DOMRect(rect.x + (sizing ? 0 : dx * zoom),
            rect.y + (sizing ? 0 : dy * zoom), rect.width * factor, rect.height * factor)
          Object.assign(outline.style, { left: previewRect.x + 'px', top: previewRect.y + 'px',
            width: previewRect.width + 'px', height: previewRect.height + 'px' })
          update()
        }
        function preview(event: PointerEvent) {
          if (event.pointerId !== e.pointerId) return
          dx = (event.clientX - startX) / zoom
          dy = (event.clientY - startY) / zoom
          if (!frame && (painted || Math.hypot(dx, dy) >= 2)) frame = requestAnimationFrame(paint)
        }
        function scale() {
          return Math.max(24 / width, 1 + (dx * width + dy * height) / (width * width + height * height))
        }
        function cleanup() {
          window.removeEventListener('pointermove', preview)
          window.removeEventListener('pointerup', finish)
          window.removeEventListener('pointercancel', abort)
          cancelAnimationFrame(frame)
          if (liveShape && painted) {
            image.style.scale = originalScale
            image.style.transformOrigin = originalOrigin
          }
          outline.remove()
          image.classList.remove('ipad-picture-drag-source')
          previewRect = undefined
          window.removeEventListener('blur', cleanup)
          cancel = undefined
          update()
        }
        function abort(event: PointerEvent) { if (event.pointerId === e.pointerId) cleanup() }
        function finish(event: PointerEvent) {
          if (event.pointerId !== e.pointerId) return
          preview(event)
          if (Math.hypot(dx, dy) < 2 || selected()?.sel.node !== item!.sel.node) { cleanup(); return }
          const patch = sizing && item!.shape && !attrs.shapeGroup ? {
            textboxes:[{...attrs.textboxes[0],widthPx:Math.round(width*scale()),heightPx:Math.round(height*scale()),minHeightPx:Math.round(height*scale())}]
          } : sizing ? {
            imageWidthPx: Math.round(width * scale()), imageHeightPx: Math.round(height * scale()),
          } : {
            imageWrap: attrs.imageWrap === 'behind' ? 'behind' : 'front',
            imageOffsetXEmu: Math.round(((rect.left - parent.left) / zoom + dx) * 9525),
            imageOffsetYEmu: Math.round(((rect.top - parent.top) / zoom + dy) * 9525),
            imagePosH: null, imagePosV: null,
          }
          if (!sizing && item!.shape) Object.assign(patch,{shapeWrapEdited:true})
          const pos = item!.sel.from
          const tr = view.state.tr.setNodeMarkup(pos, undefined, { ...attrs, ...patch })
          try { view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, pos))) } finally { cleanup() }
        }
        cancel = cleanup
        window.addEventListener('blur', cleanup)
        window.addEventListener('pointermove', preview)
        window.addEventListener('pointerup', finish)
        window.addEventListener('pointercancel', abort)
      }
      function preventImageDrag(event: DragEvent) {
        if (event.target instanceof Element && event.target.closest('[data-doc-protected="image"]')) event.preventDefault()
      }
      view.dom.addEventListener('dragstart', preventImageDrag, true)
      move.onpointerdown = resize.onpointerdown = begin
      view.dom.addEventListener('pointerdown', begin, true)
      document.addEventListener('scroll', update, true)
      window.addEventListener('resize', update)
      update()
      return { update, destroy() {
        cancel?.()
        view.dom.removeEventListener('dragstart', preventImageDrag, true)
        view.dom.removeEventListener('pointerdown', begin, true)
        document.removeEventListener('scroll', update, true)
        window.removeEventListener('resize', update)
        controls.remove()
      } }
    },
  })
}
