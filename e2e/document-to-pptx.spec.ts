import { test, expect } from '@playwright/test'
import { mkdtemp, writeFile, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { buildDocx } from '../packages/docx-engine/tests/helpers/build-docx'
import { launchShell, waitForPageWithUrl, closeAndSaveVideo } from './helpers'

for (const kind of ['docs', 'markdown'] as const) {
  test(`${kind} exports a reviewed AI outline to an editable PPTX and opens Slides`, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'zenoffice-deck-'))
    const file = join(dir, kind === 'docs' ? 'source.docx' : 'source.md')
    await writeFile(
      file,
      kind === 'docs'
        ? await buildDocx({
            bodyXml:
              '<w:p><w:r><w:t>发布演示测试</w:t></w:r></w:p><w:p><w:r><w:t>团队完成两项任务，下一步继续验证。</w:t></w:r></w:p>',
          })
        : '# 发布演示测试\n\n团队完成两项任务，下一步继续验证。',
    )
    const launched = await launchShell({
      onboardingSeen: true,
      lang: 'zh',
      recordVideo: false,
      videoDir: 'document-to-pptx',
      openFile: file,
    })
    try {
      const page = await waitForPageWithUrl(launched.app, `${kind}/out`)
      await launched.app.evaluate(({ ipcMain }) => {
        const settings = () => ({ providers: { zenmux: { apiKey: 'test-only', model: 'test' } } })
        const stream = (event: Electron.IpcMainInvokeEvent, request: { requestId: string }) => {
          const text = JSON.stringify([
            { title: '发布演示测试', layout: 'cover', badge: 'TEST', bullets: ['团队进展'] },
            { title: '下一步', layout: 'cards', bullets: ['完成验证', '继续改进'] },
          ])
          event.sender.send('ai:stream-chunk', {
            requestId: request.requestId,
            type: 'delta',
            text,
          })
          event.sender.send('ai:stream-chunk', { requestId: request.requestId, type: 'done' })
        }
        ipcMain.removeHandler('ai:get-settings')
        ipcMain.handle('ai:get-settings', settings)
        ipcMain.removeHandler('ai:stream')
        ipcMain.handle('ai:stream', stream)
      })
      await page.getByRole('button', { name: /转 PPT$/ }).click()
      await expect(page.getByText('文档一键转 PPT（引导式 AI 生成）')).toBeVisible()
      await page.getByRole('button', { name: 'AI 生成大纲 →', exact: true }).click()
      await expect(page.getByText('已生成 2 页大纲', { exact: false })).toBeVisible()
      await page.getByRole('button', { name: '生成并打开 PPTX →', exact: true }).click()
      await waitForPageWithUrl(launched.app, 'slides/out')
      const outputDir = kind === 'markdown' ? dir : join(launched.userDataDir, 'drafts')
      const names = await readdir(outputDir)
      const output = names.find((name) => name.endsWith('.pptx'))
      expect(output).toBeTruthy()
      const zip = await JSZip.loadAsync(await readFile(join(outputDir, output!)))
      const slides = Object.keys(zip.files).filter((name) =>
        /^ppt\/slides\/slide\d+\.xml$/.test(name),
      )
      expect(slides).toHaveLength(2)
      const xml = await zip.file(slides[1]!)!.async('string')
      expect(xml).toContain('完成验证')
      expect(xml).toContain('<p:sp>')
      expect(xml).toContain('anchor="ctr"')
    } finally {
      await closeAndSaveVideo(launched, 'document-to-pptx')
      await rm(dir, { recursive: true, force: true })
    }
  })
}
