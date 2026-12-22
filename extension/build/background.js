(() => {
  // src/model.js
  function isNativeUrl(value, pageUrl) {
    try {
      const url = new URL(value);
      if (url.protocol === "blob:") return Boolean(pageUrl) && url.origin === new URL(pageUrl).origin;
      return ["https:", "http:"].includes(url.protocol) && !url.port && !url.username && !url.password && /^(?:[a-z0-9-]+\.)+(?:feishu\.cn|larkoffice\.com)$/i.test(url.hostname);
    } catch {
      return false;
    }
  }

  // src/background.js
  function isSupportedDocumentUrl(url) {
    return isNativeUrl(url) && /^https:\/\/[^/]+\/(?:wiki|docx)\/[^/?#]+/i.test(url);
  }
  var lifecycle = Promise.resolve();
  function serialized(operation) {
    const next = lifecycle.then(operation);
    lifecycle = next.catch(() => {
    });
    return next;
  }
  async function context() {
    const [document] = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
    return document;
  }
  async function start(format) {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || !isSupportedDocumentUrl(tab.url)) throw new Error("\u8BF7\u5148\u6253\u5F00\u53EF\u9605\u8BFB\u7684\u98DE\u4E66\u6216 Lark Wiki / Docx \u6587\u6863\u3002");
    if (!await context()) {
      await chrome.offscreen.createDocument({
        url: "offscreen.html",
        reasons: ["BLOBS"],
        justification: "\u5728\u672C\u673A\u751F\u6210 Markdown ZIP \u6216 Word \u6587\u4EF6\uFF0C\u5728\u4E0B\u8F7D\u7ED3\u675F\u540E\u91CA\u653E Blob URL\u3002"
      });
    }
    return chrome.runtime.sendMessage({ target: "offscreen", type: "run", format, tabId: tab.id, pageUrl: tab.url });
  }
  var status = () => chrome.runtime.sendMessage({ target: "offscreen", type: "status" });
  async function dispose(generation, documentId) {
    const current = await context();
    if (!current || current.documentId !== documentId || !Number.isSafeInteger(generation)) return false;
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
      if (!injection?.documentId) throw new Error("\u65E0\u6CD5\u8BFB\u53D6\u5F53\u524D\u6587\u6863\uFF0C\u8BF7\u5237\u65B0\u91CD\u8BD5\u3002");
      return injection.documentId;
    }
    if (!documentId || !["extract", "open", "chunk", "close"].includes(action)) throw new Error("\u6587\u6863\u5DF2\u5931\u6548\u3002");
    const [result] = await chrome.scripting.executeScript({
      target,
      world: "MAIN",
      args: [pageUrl, action, args],
      func: async (expected, operation, params) => {
        const url = new URL(expected);
        if (location.origin !== url.origin || location.pathname !== url.pathname) return { error: "\u6587\u6863\u5DF2\u5207\u6362\uFF0C\u8BF7\u91CD\u65B0\u5BFC\u51FA\u3002" };
        try {
          const value = await globalThis.__feishuMarkdownExtractor[operation](...params);
          return { value: value ?? null };
        } catch (error) {
          return { error: error.message || "\u6587\u6863\u8BFB\u53D6\u5931\u8D25\u3002" };
        }
      }
    });
    if (!result?.result || result.result.error) throw new Error(result?.result?.error || "\u6587\u6863\u8BFB\u53D6\u5931\u8D25\u3002");
    return result.result.value;
  }
  async function handle(message, sender) {
    const runtime = chrome.runtime;
    if (sender.id !== runtime.id) throw new Error("\u975E\u6CD5\u6765\u6E90\u3002");
    if (sender.url === runtime.getURL("popup.html")) {
      if (message.type === "start") return serialized(() => start(message.format === "word" ? "word" : "markdown"));
      if (message.type === "status") return serialized(async () => await context() ? status() : null);
    }
    if (sender.url !== runtime.getURL("offscreen.html")) throw new Error("\u975E\u6CD5\u6765\u6E90\u3002");
    switch (message.type) {
      case "page":
        return page(message);
      case "download": {
        const { url, filename } = message;
        if (!url.startsWith("blob:" + runtime.getURL("")) && !isNativeUrl(url)) throw new Error("\u975E\u6CD5\u8D44\u6E90\u5730\u5740\u3002");
        if (!filename || /[\\/:*?"<>|\u0000-\u001f]|\.\./.test(filename)) throw new Error("\u975E\u6CD5\u6587\u4EF6\u540D\u3002");
        return chrome.downloads.download({ url, filename, saveAs: false, conflictAction: "uniquify" });
      }
      case "search": {
        const [item] = await chrome.downloads.search({ id: message.id });
        if (!item || item.byExtensionId && item.byExtensionId !== runtime.id) return null;
        const { state, error, mime, paused, bytesReceived, totalBytes, fileSize } = item;
        return { state, error, mime, paused, bytesReceived, totalBytes, fileSize, filename: item.filename?.split(/[\\/]/).pop() };
      }
      case "cancel":
        if (!Number.isInteger(message.id)) throw new Error("\u65E0\u6548\u4E0B\u8F7D\u7F16\u53F7\u3002");
        await chrome.downloads.cancel(message.id);
        return true;
      case "dispose":
        return serialized(() => dispose(message.generation, sender.documentId));
      default:
        throw new Error("\u672A\u77E5\u64CD\u4F5C\u3002");
    }
  }
  if (typeof chrome !== "undefined") {
    chrome.runtime.onMessage.addListener((message, sender, respond) => {
      if (message.target !== "worker") return;
      handle(message, sender).then((value) => respond({ value }), (error) => respond({ error: error.message }));
      return true;
    });
  }
})();
