export interface GordenTemplate {
  slug: string
  name: string
  count: number
}

export interface GordenPage {
  slide_number: number
  role: string
  layout: string
  text_slots: {
    role: string
    address: { shape_id: number; paragraph: number; run?: number }
    editable: boolean
    max_chars?: number
    chars_per_line?: number
    max_lines?: number
    wrap?: boolean
    language?: string
    position?: string
    current_text: string
  }[]
}

export interface GordenFill {
  slide: number
  texts: string[]
}

export interface GordenApi {
  list(): Promise<GordenTemplate[]>
  preview(slug: string): Promise<string>
  pick(): Promise<GordenTemplate | null>
  layouts(slug: string): Promise<GordenPage[]>
  append(
    draft: string,
    index: number,
    fill: GordenFill,
  ): Promise<import('@genoffice/pptx-render').RenderSlide>
  finish(draft: string): Promise<void>
  create(
    slug: string,
    width: number,
    title: string,
    fills?: GordenFill[],
  ): Promise<import('./ipc').OpenResult>
}
