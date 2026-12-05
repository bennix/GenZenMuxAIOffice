/** Position audience copy and artwork on the same 1280 × 720 canvas used by the editable compiler. */
export function ipadPlanSlide(plan: Record<string, unknown>, image: string, style: string): string {
  const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  const dark = /dark|深色|暗色|霓虹/i.test(style)
  const foreground = dark ? '#f5f7ff' : '#182340'
  const background = dark ? '#121a2b' : '#ffffff'
  const accent = dark ? '#72e6eb' : '#2563eb'
  const copy = String(plan.display_copy ?? '').trim()
  const cover = plan.type === 'cover'
  const text = (role: string, value: string, x: number, y: number, w: number, size: number) =>
    `<div data-pptx-kind="text" data-pptx-role="${role}" style="position:absolute;left:${x}px;top:${y}px;width:${w}px;font-size:${size}px;font-weight:${role === 'title' ? 700 : 400};line-height:1.22;white-space:pre-wrap">${escape(value)}</div>`
  const lines = copy.split(/\n+/).filter(Boolean)
  const columns = !image && /column|comparison|cards/.test(String(plan.layout)) && lines.length >= 2 && lines.length <= 3
  const body = columns
    ? lines.map((line, i) => text('body', line, 64 + i * (1152 / lines.length), 242, 1152 / lines.length - 32, 32)).join('')
    : text('body', copy, 64, cover ? 275 : 205, image ? 550 : 1136, 32)
  const art = image ? `<img data-pptx-kind="image" src="${escape(image)}" style="position:absolute;left:668px;top:188px;width:548px;height:444px;object-fit:contain">` : ''
  return `<html><body style="margin:0;width:1280px;height:720px;font-family:sans-serif;color:${foreground};background:${background}"><div data-pptx-kind="shape" style="position:absolute;left:64px;top:42px;width:96px;height:7px;background:${accent}"></div>${text('title', String(plan.title ?? ''), 64, 70, 1152, cover ? 58 : 50)}${body}${art}</body></html>`
}
