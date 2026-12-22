import { prepareAssets, reasonLabel, sanitizeFilename } from "./assets.js";
import { buildArchive } from "./archive.js";
import { renderWord } from "./word.js";
import { downloadFile, readChunks, saveBlob } from "./download.js";

let state;
let expiry;
async function rpc(type, params) {
  const result = await chrome.runtime.sendMessage({ target: "worker", type, ...params });
  if (!result || result.error) throw new Error(result?.error || "扩展连接已断开。");
  return result.value;
}

async function run({ tabId, pageUrl, format }) {
  const progress = (text) => { state.text = text; };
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
        return downloadFile(url, filename, rpc);
      },
    });
  } finally {
    await page("close").catch(() => {});
  }
  progress(word ? "正在生成 Word…" : "正在生成 ZIP…");
  const blob = word ? await renderWord(model, prepared.assets) : await buildArchive(model, prepared);
  prepared.assets.clear();
  progress("正在等待浏览器保存文件…");
  const filename = await saveBlob(blob, sanitizeFilename(model.title) + (word ? ".docx" : ".zip"), rpc);
  const { image, video, file, bypass, link, failed } = prepared.counts;
  const reasons = [...new Set(prepared.notices.map(({ reason }) => reasonLabel(reason)))].slice(0, 3);
  const packed = word ? `内嵌图片 ${image}` : `已打包图片 ${image}、视频 ${video}、附件 ${file}`;
  return `已保存 ${filename}\n${packed}，单独下载 ${bypass}，仅留链接 ${link}，失败 ${failed}。` +
    (reasons.length ? "\n" + reasons.join("、") + (word ? "" : "。详见 _export-report.md") : "");
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message.target !== "offscreen" || sender.id !== chrome.runtime.id) return;
  if (message.type === "run" && !state?.running) {
    clearTimeout(expiry);
    state = { running: true, text: "正在读取文档，请保持原页面打开…" };
    run(message).then((text) => { state = { running: false, text }; }, (error) => {
      const detail = ["download_failed", "download_interrupted", "expired_or_empty"].includes(error.message)
        ? reasonLabel(error.message) : error.message;
      state = { running: false, text: "导出失败，" + detail };
    }).finally(() => {
      // Keep a short summary available when the user reopens the popup.
      expiry = setTimeout(() => rpc("dispose").catch(() => {}), 180000);
    });
  }
  respond(state ?? null);
});
