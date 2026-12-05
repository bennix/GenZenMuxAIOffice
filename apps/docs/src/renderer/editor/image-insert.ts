import type { Editor, JSONContent } from '@tiptap/core'
import { NodeSelection } from '@tiptap/pm/state'

export function insertImageNodes(editor: Editor, nodes: JSONContent[], at?: number) {
  if (editor.isDestroyed || !editor.isEditable || !nodes.length) return false
  const selection = editor.state.selection
  // An image selection is an object-editing target. Insert Picture adds a sibling.
  const target = at ?? (selection instanceof NodeSelection ? selection.to : {from:selection.from,to:selection.to})
  return editor.chain().focus().insertContentAt(target,nodes).run()
}
