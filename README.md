# 飞书文档导出助手 · Feishu Markdown Exporter

在 Chrome 里打开飞书或 Lark 文档，点一下就能把正文、同步块、图片、原生视频、云盘附件和链接卡片一起导出，保存为 **Markdown 离线包（.zip）** 或 **Word 文档（.docx）**。

[下载 Chrome 安装包](https://github.com/CCCq-C/feishu-markdown-exporter/releases/download/v0.2.0/feishu-markdown-exporter-chrome.zip) · [查看 v0.2.0 发布说明](https://github.com/CCCq-C/feishu-markdown-exporter/releases/tag/v0.2.0) · [MIT 许可证](./LICENSE)

**存到 Obsidian 或 Typora，选 Markdown。** 飞书图片的临时链接可能会过期。扩展把成功下载的资源放进 `assets/`，正文改用本地相对路径。把解压后的整个文件夹搬到另一台电脑，断网也能看图、打开包内视频和附件。

**发给同事继续编辑，选 Word。** 常见图片直接嵌入文档，视频、音频和附件保留可点击的链接。打开在线内容仍需要网络和相应权限。

## 3 步开始使用

需要 **Chrome 120 或更高版本**。安装扩展无需 Node.js，也不用打开终端。

1. **下载安装包。** 从 [Releases](https://github.com/CCCq-C/feishu-markdown-exporter/releases) 下载 `feishu-markdown-exporter-chrome.zip`，完整解压到一个准备长期保留的目录。已经克隆仓库的用户可以用仓库自带的 `extension/`。
2. **加载扩展。** 在 Chrome 地址栏输入 `chrome://extensions`，开启右上角的「开发者模式」，点击「加载已解压的扩展程序」。选中里面的 **`extension` 文件夹**，打开它应能看到 `manifest.json`。
3. **导出当前文档。** 登录飞书或 Lark，打开你有权阅读和导出的文档。点击扩展图标，选择「Markdown + 资源 (.zip)」或「Word (.docx)」，点击「导出当前文档」。保留原标签页，等弹窗显示「已保存」。

> **导出的 ZIP 也要完整解压。** 在 Obsidian 里，把整个目录放进知识库。在 Typora 里，打开目录中的 `.md`。只移动正文会让图片和附件找不到原来的位置。

## v0.2.0 能导出什么

| 文档里的内容 | Markdown 离线包 | Word 文档 |
| --- | --- | --- |
| 正文、标题、列表、表格和同步块 | 转成 Markdown，合并同步块里已加载的正文 | 保留段落、常用样式、列表和表格 |
| 图片 | 下载到 `assets/`，改用本地图片路径 | 内嵌 PNG、JPEG、GIF、BMP，其他格式如 WebP、SVG 尽量保留链接或文字提示 |
| 飞书原生视频、音频和云盘附件 | 可下载且未超限的文件一起打包，点击正文链接即可打开 | 保留文件名和在线链接 |
| 行内链接、@文档、链接卡片 | 保留标题、可用的描述和链接 | 可点击跳转 |
| 嵌入子文档、电子表格、多维表格、画板和脑图 | 尽量保留类型、标题和链接 | 同左 |
| B 站、YouTube 等外站视频和 HLS、DASH 流媒体 | 保留可用的原链接，不下载视频流 | 同左 |

### 解压后会看到什么

选择 Markdown 后，扩展会生成一个 ZIP，里面有 `<文档标题>.md` 和 `assets/` 文件夹。例如，导出《产品培训》后，打开 `产品培训.md`，点击正文里的视频链接，就能打开同一目录下的 `./assets/演示视频.mp4`。

```text
产品培训/
├── 产品培训.md
├── assets/
│   ├── 操作截图.png
│   ├── 演示视频.mp4
│   └── 讲义.pdf
└── _export-report.md    （仅在有需要说明的项目时出现）
```

**全部成功时只有正文和 `assets/`。** 如果有文件单独下载、仅保留链接、下载失败，或遇到未加载、暂不支持的内容块，打开 `_export-report.md` 就能逐项查看原因。弹窗也会显示打包或内嵌数量、单独下载数、仅留链接数和失败数。

ZIP 中的二进制文件使用 `STORE` 模式原样写入，减少重复压缩图片和视频的开销。Markdown 正文和报告使用 `DEFLATE` 压缩。

## 常见问题

### 大视频为什么出现在 Chrome 下载列表里？

Markdown 包内每个资源最多 **50 MiB**，所有二进制资源合计最多 **150 MiB**。加入下一个文件会超限时，有可用飞书或 Lark HTTP(S) 直链的视频、音频和附件由 Chrome 单独下载。

单独下载的文件在 ZIP 外。正文和报告会提示文件名，转发或备份时记得把它们一起带上。超限图片、没有可用直链的文件会提示原因，尽量提供返回原文的链接。

### 为什么有些链接打开后还要登录？

只有 ZIP 中的本地资源能离线打开。扩展只导出当前页，文中的其他飞书文档、知识库页面和外部网页仍是链接，不会递归下载。支持 `*.feishu.cn` 和 `*.larkoffice.com` 下的 HTTPS `/wiki/`、`/docx/` 页面，暂不支持旧版 `/doc/`。

### 提示缺图、附件失败或同步块没加载完，怎么办？

先刷新原文，确认内容已显示、账号有下载权限，再重新导出。权限受限、临时地址失效、跨域限制或网络超时都可能导致个别文件无法保存。扩展会继续处理其余内容，并尽量链接回原文位置。单独下载的空文件或明显的错误响应会记为失败。

正文或同步块等待约 **18 秒** 仍未加载完成时，扩展会保留已读到的内容，并提示未就绪块数。文档结构数据超过 **16 MiB** 时会停止导出，请拆分文档后重试。这个限制不含媒体文件。

### 关掉弹窗会中断吗？下载卡住怎么办？

可以关闭弹窗，请保持文档标签页打开。导出中或结束后 **3 分钟内**，重新点击扩展图标即可查看状态。

如果 Chrome 在 **30 秒** 内没有返回下载编号，扩展会结束等待，收到迟到的编号后尝试取消。已启动的下载连续 **2 分钟** 没有进展（包括暂停）也会触发取消。若启动或取消超时，在 `chrome://downloads` 核对实际结果，再决定是否重试。

## 隐私、权限与使用范围

文档解析、资源整理和文件生成都在本机浏览器完成。浏览器使用你当前的登录会话请求已授权的飞书或 Lark 资源。扩展不读取或保存 Cookie 值，不上传文档到第三方服务器，不加载远程脚本，也没有全站访问权限。

[扩展清单](./manifest.json) 只声明四项权限。

| 权限 | 用途 |
| --- | --- |
| `activeTab` | 你主动点击扩展后，临时访问当前标签页 |
| `scripting` | 在当前页运行随扩展打包的提取脚本，读取文档块 |
| `downloads` | 保存 ZIP、Word 和超限附件，检查下载进度及最终状态 |
| `offscreen` | 在本地离屏页面生成文件，关闭弹窗后继续处理下载，并在结束后清理临时资源 |

**请只导出你有权访问和保存的文档。** 扩展不会绕过访问权限、下载限制或数字版权保护。分享前请确认接收者有权查看文档和附件。

## 本地开发、测试与打包

准备 Node.js 20 或更高版本和 npm。v0.2.0 使用 Node.js 24 验证。普通用户可跳过本节。

```bash
git clone https://github.com/CCCq-C/feishu-markdown-exporter.git
cd feishu-markdown-exporter
npm install
npm test
npm run build
npm run package
```

- `npm test` 运行 `node --test`。v0.2.0 的 **60 项测试**包括同步块合并、权限、媒体下载与回退等单元测试，也覆盖 ZIP 和 Word 文件结构，以及模拟的 Chrome 消息和下载流程。
- `npm run build` 用 esbuild 将扩展脚本构建到 `build/`。`npm run package` 会重新构建、刷新 `extension/` 并用 JSZip 生成两个安装包，无需系统安装 `zip` 或 `unzip`。
- `dist/feishu-markdown-exporter-chrome.zip` 给普通用户安装，内部有 `extension/` 目录。
- `dist/feishu-markdown-exporter-web-store.zip` 供开发者提交 Chrome Web Store，`manifest.json` 位于包根目录。提交前请如实填写单一用途、权限理由和用户数据声明。

<details>
<summary>依赖安装遇到问题？展开查看环境自检与镜像设置</summary>

运行 `npm run doctor -- --json`。返回 `ready` 可直接测试，`repairable` 表示项目依赖缺失，运行 `npm run setup` 后再次自检。`manual` 表示需要先检查 Node.js 或 npm。使用自动化助手时，更改系统环境或全局配置前应先征得同意。

`npm run setup` 默认使用 `https://registry.npmmirror.com`，只在项目内安装依赖，不改全局 npm 配置。也可通过 `NPM_REGISTRY` 或命令参数临时指定镜像。

```bash
npm run setup -- --registry=https://registry.npmjs.org
```

已安装 nvm 的 macOS / Linux 用户可通过以下命令切换 Node.js 版本。

```bash
export NVM_NODEJS_ORG_MIRROR=https://npmmirror.com/mirrors/node
nvm install 24
nvm use 24
```

</details>

**手动验收**时，在 Chrome 中重新加载 `extension/`，分别用有权访问的公开和私有文档导出两种格式。断网检查解压后的图片、视频和附件，联网检查卡片和 Word 链接。测试同名文件、取消下载和超限文件时，对照下载列表、报告和弹窗计数。

## 开源协议

本项目采用 [MIT 许可证](./LICENSE)。代码见 [GitHub](https://github.com/CCCq-C/feishu-markdown-exporter) 和 [Gitee 镜像](https://gitee.com/Chance-Ccc/feishu-markdown-exporter)，本版安装包以 GitHub Releases 为准。

---

## 深入学习与交流

如果想要深入学习、研究或者交流，可以扫描下方二维码添加我。

<img src="./contact-qr.png" alt="微信二维码" width="269" height="269">
