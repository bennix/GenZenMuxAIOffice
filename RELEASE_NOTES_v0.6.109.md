## ZenOffice v0.6.109

- Word、Markdown 新增“转 PPT”入口：选择视觉样式、用途、页数及大字号，基于当前文稿生成 AI 大纲，审阅修改后生成可编辑 PPTX 并自动在 Slides 打开。
- 改善 PPT 导出字号下限，编号圆点和标签文字支持水平、垂直居中。
- AI 网络可达性探测兼容 400/403 响应，应用启动时统一安装自适应网络。
- 保留 Word 公式图片与上下文提问、旧公式编辑和前版 PDF 兼容修复。

验证：AI Provider、PPTX 引擎、UI、Docs、Markdown、Slides 共 2091 项单元测试通过；全工作区类型检查通过。Word 与 Markdown 的端到端测试验证大纲审阅、真实 PPTX 导出、可编辑文字及自动打开 Slides，不调用真实 AI。

检查说明：Slides 测试使用关闭 Node 实验性 Web Storage 的方式运行，避免与 jsdom 冲突。修改文件静态检查中保留 Shell 既有未使用导入错误与 Markdown Hook 依赖警告，本次新增文件 lint 通过。

发布验证：Windows、DEB/AppImage、RPM 的独立构建与包校验通过。Apple Silicon 和 Intel 应用及 DMG 均获 Apple 公证 Accepted，签名、票据及 Gatekeeper 检查通过；已挂载 ARM DMG 验证内部应用，打包应用已启动验证。自动更新清单包含两个架构 ZIP 和最终公证 DMG 的 SHA-512。Windows 安装包未签署 Authenticode。

公证提交：Apple Silicon 应用 `e095cfea-5f06-411d-b4da-aab3383562be`、Intel 应用 `2be32123-7fba-4fae-9409-51787c8920c2`、Apple Silicon DMG `54cc781c-c322-4bdf-93fb-4630fe9bc2eb`、Intel DMG `8e2fb428-1b0c-4cb9-b7d3-ac3afa5e7fe5` 均为 Accepted。
