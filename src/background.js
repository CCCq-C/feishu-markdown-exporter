import { isNativeUrl } from "./model.js";

export function isSupportedDocumentUrl(url) {
  return isNativeUrl(url) && /^https:\/\/[^/]+\/(?:wiki|docx)\/[^/?#]+/i.test(url);
}

// Serialize the check together with creation, job admission and disposal.
let lifecycle = Promise.resolve();
function serialized(operation) {
  const next = lifecycle.then(operation);
  lifecycle = next.catch(() => {});
  return next;
}

async function context() {
  const [document] = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
  return document;
}

async function start(format) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !isSupportedDocumentUrl(tab.url)) throw new Error("请先打开可阅读的飞书或 Lark Wiki / Docx 文档。");
  if (!await context()) {
    await chrome.offscreen.createDocument({
      url: "offscreen.html", reasons: ["BLOBS"],
      justification: "在本机生成 Markdown ZIP 或 Word 文件，在下载结束后释放 Blob URL。",
    });
  }
  return chrome.runtime.sendMessage({ target: "offscreen", type: "run", format, tabId: tab.id, pageUrl: tab.url });
}

const status = () => chrome.runtime.sendMessage({ target: "offscreen", type: "status" });

async function dispose(generation, documentId) {
  const current = await context();
  if (!current || current.documentId !== documentId || !Number.isSafeInteger(generation)) return false;
  // Query the owner: a suspended service worker may have lost all local state.
  const state = await status();
  if (state?.running !== false || state.generation !== generation) return false;
  await chrome.offscreen.closeDocument();
  return true;
}

async function page({ tabId, documentId, pageUrl, action, args }) {
  const target = { tabId };
  if (documentId) target.documentIds = [documentId];
  if (action === "inject") {
    const [injection] = await chrome.scripting.executeScript({ target, world: "MAIN", files: ["build/extractor.js"] });
    if (!injection?.documentId) throw new Error("无法读取当前文档，请刷新重试。");
    return injection.documentId;
  }
  if (!documentId || !["extract", "open", "chunk", "close"].includes(action)) throw new Error("文档已失效。");
  const [result] = await chrome.scripting.executeScript({
    target, world: "MAIN", args: [pageUrl, action, args],
    func: async (expected, operation, params) => {
      const url = new URL(expected);
      if (location.origin !== url.origin || location.pathname !== url.pathname) return { error: "文档已切换，请重新导出。" };
      try {
        const value = await globalThis.__feishuMarkdownExtractor[operation](...params);
        return { value: value ?? null };
      } catch (error) {
        return { error: error.message || "文档读取失败。" };
      }
    },
  });
  if (!result?.result || result.result.error) throw new Error(result?.result?.error || "文档读取失败。");
  return result.result.value;
}

async function handle(message, sender) {
  const runtime = chrome.runtime;
  if (sender.id !== runtime.id) throw new Error("非法来源。");
  if (sender.url === runtime.getURL("popup.html")) {
    if (message.type === "start") return serialized(() => start(message.format === "word" ? "word" : "markdown"));
    if (message.type === "status") return serialized(async () => await context() ? status() : null);
  }
  if (sender.url !== runtime.getURL("offscreen.html")) throw new Error("非法来源。");
  switch (message.type) {
    case "page": return page(message);
    case "download": {
      const { url, filename } = message;
      if (!url.startsWith("blob:" + runtime.getURL("")) && !isNativeUrl(url)) throw new Error("非法资源地址。");
      if (!filename || /[\\/:*?"<>|\u0000-\u001f]|\.\./.test(filename)) throw new Error("非法文件名。");
      return chrome.downloads.download({ url, filename, saveAs: false, conflictAction: "uniquify" });
    }
    case "search": {
      const [item] = await chrome.downloads.search({ id: message.id });
      if (!item || item.byExtensionId && item.byExtensionId !== runtime.id) return null;
      const { state, error, mime, paused, bytesReceived, totalBytes, fileSize } = item;
      return { state, error, mime, paused, bytesReceived, totalBytes, fileSize, filename: item.filename?.split(/[\\/]/).pop() };
    }
    case "cancel":
      if (!Number.isInteger(message.id)) throw new Error("无效下载编号。");
      await chrome.downloads.cancel(message.id);
      return true;
    case "dispose":
      return serialized(() => dispose(message.generation, sender.documentId));
    default: throw new Error("未知操作。");
  }
}

if (typeof chrome !== "undefined") {
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message.target !== "worker") return;
    handle(message, sender).then((value) => respond({ value }), (error) => respond({ error: error.message }));
    return true;
  });
}
