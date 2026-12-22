# Feishu Markdown Exporter

一个在 Chrome 120 或更高版本本地运行的扩展。它将当前账号已获授权的飞书或 Lark Wiki / Docx 页面导出为 Markdown 离线包（`.zip`）或 Word 文档（`.docx`）。

> 这不是权限绕过工具：扩展只读取当前已打开、当前账号可阅读的页面，不能导出无权访问的内容。

代码镜像：[GitHub](https://github.com/CCCq-C/feishu-markdown-exporter) · [Gitee](https://gitee.com/Chance-Ccc/feishu-markdown-exporter)

## 功能

- **Markdown** 下载一个 ZIP，内含 `标题.md` 和 `assets/`。完整解压后打开 Markdown，移动时保留整个目录。仅当存在单独下载、降级或失败时附加 `_export-report.md`。
- **Word** 保留样式、列表、表格和链接，嵌入常见图片。视频、音频和其他附件以可点链接呈现。
- 两种格式都处理同步块、@文档、链接卡片和嵌入文档。只导出当前页，不递归抓取链接目标。

## 使用方式

### 普通用户：直接导入 Chrome，不用终端

下载并解压这个项目的压缩包后，里面已经有可以直接加载的 `extension` 文件夹。不需要安装 Node.js，也不需要运行 `npm run setup`。

1. 在 Chrome 地址栏打开 `chrome://extensions`，开启右上角的“开发者模式”。
2. 点击“加载已解压的扩展程序”。
3. 在刚解压出来的项目文件夹中，选择 `extension` 文件夹。
4. 打开当前账号可阅读的 `*.feishu.cn/wiki|docx` 或 `*.larkoffice.com/wiki|docx` 页面，点击扩展图标，选择导出格式，再点击“导出当前文档”。
5. 保持文档页面打开，等待“已保存”。关闭弹窗不会主动停止导出，可在任务进行中或结束后 3 分钟内重新打开查看状态。

若 Chrome 在 30 秒内未返回下载编号，扩展会结束本次等待，在收到迟到的编号后尝试取消下载。已启动的下载连续 2 分钟没有进展（含暂停）时，扩展也会尝试取消。若启动或取消超时，请在 Chrome 下载列表核对实际状态。单独下载的空文件或明显的错误响应会记为失败。

正文或同步块等待约 18 秒仍未就绪时，导出会保留已加载部分，并提示缺失块的数量。文档结构数据超过 16 MiB 时会停止导出并提示拆分文档，此限制不含媒体文件。

不要选择 ZIP 压缩包本身，也不要选择项目最外层文件夹，必须选择里面的 `extension` 文件夹。

### 环境自检与自动补依赖（推荐 AI 先执行）

在构建、测试或打包前，先运行：

```bash
npm run doctor -- --json
```

AI 应按返回的 `status` 执行：

1. `ready`：直接运行 `npm test`、`npm run build` 或 `npm run package`。
2. `repairable`：只缺本项目的 npm 依赖，运行 `npm run setup` 自动补齐，然后再次运行 `npm run doctor -- --json`。
3. `manual`：存在 Node.js 或 npm 等前置条件问题。AI 应展示每项检查中的 `nextCommand`，取得用户同意后再执行；不能擅自修改系统、全局 npm 配置或安装浏览器软件。

`npm run setup` 默认使用中国 npm 镜像 `https://registry.npmmirror.com`，仅对当前项目执行 `npm install`，不会写入全局 npm 配置：

```bash
npm run setup

# 临时换用其他镜像，不修改全局设置
npm run setup -- --registry=https://registry.npmjs.org
# 或
NPM_REGISTRY=https://registry.npmmirror.com npm run setup
```

若自检提示 Node.js 低于 20，已安装 nvm 的 macOS/Linux 用户可使用 Node 中国镜像安装：

```bash
export NVM_NODEJS_ORG_MIRROR=https://npmmirror.com/mirrors/node
nvm install 20
nvm use 20
```

安装包生成与测试均用项目内的 JSZip，无需系统 `zip` 或 `unzip`。

### 使用发布包

```bash
npm run package
```

命令会更新仓库内的 `extension` 用户版文件夹，并生成两个 ZIP：

- `dist/feishu-markdown-exporter-chrome.zip`：给普通用户下载。解压后，在 Chrome 中选择里面的 `extension` 文件夹即可加载。
- `dist/feishu-markdown-exporter-web-store.zip`：仅用于上传 Chrome Web Store。

## 支持范围与限制

| 范围 | 当前支持 | 说明 |
| --- | --- | --- |
| 页面 | Wiki、Docx | 不支持旧版 `/doc/` 页面。 |
| 访问 | 已可阅读内容 | 必须先在当前标签页正常打开并读取到页面内容。 |
| Markdown 资源 | 图片、原生视频、音频、附件 | 仅打包当前页提供且允许下载的原始资源。单项上限 50 MiB，二进制总计上限 150 MiB。 |
| 超限处理 | 单独下载或保留链接 | 有可用飞书 HTTP(S) 直链的超限视频和附件交给 Chrome 单独保存。解压包不包含这些文件。超限图片保留来源。 |
| 外站、直播和无下载地址的媒体 | 仅保留链接 | 不解析第三方播放器、HLS 或 DASH。目标地址不可用时尽量链接到当前文档位置。 |
| Word 图片 | 常见格式支持 | PNG、JPEG、GIF、BMP 嵌入；其他格式会以提示文字保留。 |
| 复杂内容 | 尽力转换 | 画板、脑图和多维表格等保留标题与链接。未识别的块和读取失败的资源在导出结果中提示。 |

## 隐私与权限

- `activeTab`：仅在用户主动点击扩展后，临时访问当前标签页。
- `scripting`：在当前页面注入固定的本地提取器，读取已渲染的文档块。
- `downloads`：保存 ZIP、Word 及超限大文件，检查下载是否完成或中断。
- `offscreen`：在本地离屏文档生成 ZIP 或 Word 的 Blob URL，下载结束后释放。后台休眠时，离屏文档可继续管理导出。

扩展不声明广泛网站权限，不读取或存储 Cookie 值。浏览器按当前会话请求已授权的飞书资源。扩展不上传文档，不加载远程脚本。若网站未提供可下载地址、权限受限或临时链接失效，文件可能只能在原页面查看。

## 开发与验收

```bash
npm run doctor -- --json
npm run setup
npm test
npm run build
npm run package
```

自动测试覆盖共享块树、资源降级、ZIP 与 Word 结构、扩展清单及模拟的浏览器消息流程。发布前应在 Chrome 中重新加载 `extension/`，用获授权的公开和私有页面分别导出两种格式。断网打开解压出的 Markdown，核对图片、视频、附件与报告，联网检查卡片和 Word 链接。测试同名文件、取消下载和超限旁路时，核对实际保存的文件名及弹窗计数。

## 发布说明

上传 Chrome Web Store 前，请在后台如实填写单一用途、四项权限的必要性和用户数据声明，并遵守飞书文档权限及适用法律。

---

## 深入学习与交流

如果想要深入学习、研究或者交流，可以扫描下方二维码添加我。

<img src="./contact-qr.png" alt="微信二维码" width="269" height="269">
