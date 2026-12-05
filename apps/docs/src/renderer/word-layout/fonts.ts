// The layout engine needs font bytes, independently of CSS @font-face.
const fontFiles = import.meta.glob<string>(['./compatifont/*.ttf', '../fonts/LiberationMono-*.ttf'], {
  eager: true, query: '?url', import: 'default',
})
const families: Record<string, string> = {
  calibri: 'CelebornCF', aptos: 'CelebornCF', cambria: 'CaladeaCF',
  arial: 'ArimoCF', 'times new roman': 'TinosCF',
  'courier new': 'LiberationMono', simsun: 'NotoSerifSCCF', 宋体: 'NotoSerifSCCF',
  simhei: 'NotoSansSCCF', 黑体: 'NotoSansSCCF', 微软雅黑: 'NotoSansSCCF',
  'microsoft yahei': 'NotoSansSCCF', 'cambria math': 'CaladeaMathCF',
  仿宋: 'NotoSerifSCCF', 楷体: 'NotoSerifSCCF', fangsong: 'NotoSerifSCCF', kaiti: 'NotoSerifSCCF',
}
export async function fetchFamily(name: string) {
  const family = (families[name.toLowerCase()] ?? name).toLowerCase().replace(/\s+/g, '')
  const files = Object.entries(fontFiles).filter(([path]) =>
    path.split('/').pop()?.toLowerCase().startsWith(family + '-'))
  return Promise.all(files.map(async ([, url]) => {
    const response = await fetch(url)
    if (!response.ok) throw new Error('无法加载字体 ' + name)
    return new Uint8Array(await response.arrayBuffer())
  }))
}

