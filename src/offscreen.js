import { prepareAssets, reasonLabel, reasons, sanitizeFilename } from "./assets.js";
import { buildArchive } from "./archive.js";
import { renderWord } from "./word.js";
import { downloadFile, hasPendingDownloads, readChunks, saveBlob, waitForDownloads } from "./download.js";

let state;
let expiry;
let generation = 0;
async function rpc(type, params) {
  const result = await chrome.runtime.sendMessage({ target: "worker", type, ...params });
  if (!result || result.error) throw new Error(result?.error || "扩展连接已断开。");
  return result.value;
}

async function run({ tabId, pageUrl, format }) {
  const progress = (text) => { state.text = text; };
  const observe = (name) => ({ paused, bytesReceived = 0, totalBytes }) => {
    const percent = totalBytes > 0 ? Math.min(100, Math.floor(bytesReceived / totalBytes * 100)) + "%" :
      (bytesReceived / 1048576).toFixed(1) + " MiB";
    progress((paused ? "下载已暂停，连续 2 分钟无进展将取消" : "正在保存") + " · " + name + " · " + percent);
  };
  const word = format === "word";
  const documentId = await rpc("page", { tabId, pageUrl, action: "inject" });
  const page = (action, ...args) => rpc("page", { tabId, documentId, pageUrl, action, args });
  let model, prepared;
  try {
    model = await page("extract");
    prepared = await prepareAssets(model, {
      format, progress,
      open: (id, limit) => page("open", id, limit),
      read: (_, size) => readChunks(size, (offset) => page("chunk", offset)),
      bypass: (url, filename) => {
        progress("正在单独下载 " + filename);
        return downloadFile(url, filename, rpc, undefined, observe(filename));
      },
    });
  } finally {
    await page("close").catch(() => {});
  }
  progress(word ? "正在生成 Word…" : "正在生成 ZIP…");
  const blob = word ? await renderWord(model, prepared.assets) : await buildArchive(model, prepared);
  prepared.assets.clear();
  progress("正在等待浏览器保存文件…");
  const name = sanitizeFilename(model.title) + (word ? ".docx" : ".zip");
  const filename = await saveBlob(blob, name, rpc, undefined, observe(name));
  const { image, video, file, bypass, link, failed } = prepared.counts;
  const details = [...new Set(prepared.notices.map(({ reason }) => reasonLabel(reason)))].slice(0, 3);
  const packed = word ? `内嵌图片 ${image}` : `已打包图片 ${image}、视频 ${video}、附件 ${file}`;
  return `已保存 ${filename}\n${packed}，单独下载 ${bypass}，仅留链接 ${link}，失败 ${failed}。` +
    (prepared.pendingCount ? "\n未加载完成的内容块 " + prepared.pendingCount + " 个，请刷新原文重试。" : "") +
    (details.length ? "\n" + details.join("、") + (word ? "" : "。详见 _export-report.md") : "");
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message.target !== "offscreen" || sender.id !== chrome.runtime.id) return;
  if (message.type === "run" && !state?.running) {
    clearTimeout(expiry);
    const job = { generation: ++generation, running: true, text: "正在读取文档，请保持原页面打开…" };
    state = job;
    run(message).then((text) => { job.text = text; }, (error) => {
      const detail = Object.hasOwn(reasons, error.message) ? reasonLabel(error.message) : error.message;
      job.text = "导出失败，" + detail;
    }).finally(() => {
      job.running = false;
      // Keep a short summary available when the user reopens the popup.
      function disposeWhenIdle() {
        if (state !== job) return;
        if (hasPendingDownloads()) {
          waitForDownloads().then(disposeWhenIdle);
          return;
        }
        rpc("dispose", { generation: job.generation }).catch(() => {});
      }
      expiry = setTimeout(disposeWhenIdle, 180000);
    });
  }
  respond(state ?? null);
});
