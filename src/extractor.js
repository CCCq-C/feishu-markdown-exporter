import { childrenOf, inlinePiece, isContainer, isNativeUrl, isStream, knownText, linkOf, mediaOf, plain, reference } from "./model.js";

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const baseUrl = () => globalThis.location?.href;
const MAX_CHUNK = 768 * 1024;
const allowed = (obj) => !obj?.disableDownload && !obj?.disable_download &&
  ![obj?.canDownload, obj?.can_download, obj?.downloadable, obj?.permissions?.download, obj?.permission?.can_download].includes(false);

function simplifyOps(ops, id) {
  return (Array.isArray(ops) ? ops : []).map((op) => {
    const { text, link, attributes } = inlinePiece(op, baseUrl());
    const styles = {};
    for (const key of ["bold", "italic", "strikethrough", "underline", "sequence"]) {
      if (["string", "boolean", "number"].includes(typeof attributes[key])) styles[key] = attributes[key];
    }
    if (link) styles.link = link;
    else if (attributes.mention_doc || op?.insert?.mention_doc || op?.insert?.type === "mention_doc") {
      styles.link = linkOf("#" + encodeURIComponent(id), baseUrl());
      styles.missingTarget = true;
    }
    return { insert: text, attributes: styles };
  });
}

function elementFor(id) {
  if (!id || !globalThis.CSS?.escape) return null;
  const escaped = CSS.escape(String(id));
  return document.querySelector('[data-block-id="' + escaped + '"], [data-record-id="' + escaped + '"], #block-' + escaped);
}

function domSource(element, type) {
  const selector = type === "image" ? "img" : type === "iframe" ? "iframe" : "video,audio,video source,audio source,a[download],[data-download-url]";
  const node = element?.matches?.(selector) ? element : element?.querySelector(selector);
  return node?.dataset?.downloadUrl || node?.currentSrc || node?.src || node?.href || node?.querySelector?.("source")?.src || "";
}

function snapshotFor(block, type, id, element) {
  const snap = block.snapshot || {};
  const media = mediaOf({ type, id, snapshot: snap });
  if (media) {
    const candidate = media.url || domSource(element, type);
    const url = isNativeUrl(candidate, baseUrl()) ? candidate : linkOf(candidate, baseUrl());
    const source = media.source || linkOf(url) || linkOf("#" + encodeURIComponent(id), baseUrl());
    return { type, [type]: {
      token: media.token, name: media.name, url, source, mime: media.mime, size: media.size,
      blocked: media.blocked || !allowed(block) || !allowed(snap) || !allowed(snap[type]) ||
        Boolean(element?.querySelector('video[controlslist~="nodownload"],audio[controlslist~="nodownload"]')),
    } };
  }
  const ref = reference(type, snap, baseUrl(), block.zoneState?.allText);
  if (ref) {
    ref.url ||= linkOf(domSource(element, "iframe"), baseUrl()) || linkOf(element?.querySelector("a[href]")?.href, baseUrl());
    if (!ref.url) {
      ref.url = linkOf("#" + encodeURIComponent(id), baseUrl());
      ref.fallback = true;
    }
    return { type, reference: ref };
  }
  if (type === "table") {
    const rows = Array.isArray(snap.rows) ? snap.rows.map((row) => Array.isArray(row) ? row.map((cell) => plain(cell?.text) || String(cell ?? "")) : []) : [];
    return { type, rows };
  }
  if (type === "ordered") return { type, seq: snap.seq ?? "" };
  if (type === "todo") return { type, done: Boolean(snap.done) };
  if (type === "code") return { type, language: plain(snap.language) };
  return { type };
}

export function normalizeBlock(block, index = new Map(), path = "root", ancestors = new Set()) {
  if (!block || ancestors.has(block)) return null;
  ancestors.add(block);
  const id = String(block.id ?? path);
  let type = block.type || block.snapshot?.type || "unknown";
  if (type === "fallback") type = block.snapshot?.type || type;
  const element = knownText(type) || isContainer(type) ? null : elementFor(block.id);
  if (["unknown", "fallback", "embed", "media"].includes(type) && (element?.matches?.("video") || element?.querySelector("video"))) type = "video";
  if (["unknown", "fallback", "embed"].includes(type) && element?.querySelector("iframe")) type = "iframe";
  const normalized = {
    id, type,
    zone_state: { all_text: plain(block.zoneState?.allText), content: { ops: simplifyOps(block.zoneState?.content?.ops, id) } },
    snapshot: snapshotFor(block, type, id, element),
    children: childrenOf(block).map((child, i) => normalizeBlock(child, index, path + "-" + i, ancestors)).filter(Boolean),
  };
  ancestors.delete(block);
  if (mediaOf(normalized)) index.set(id, { block, normalized });
  return normalized;
}

export function getRoot(page = window) {
  const root = page?.PageMain?.blockManager?.rootBlockModel;
  if (!root) throw new Error("未找到飞书文档模型，请确认当前页面已加载且有阅读权限。");
  return root;
}

function pendingBlocks(root) {
  const pending = [];
  const seen = new Set();
  function visit(block) {
    if (seen.has(block)) return;
    seen.add(block);
    const snap = block.snapshot;
    if (snap?.type === "pending" || block.type === "pending" ||
      (block.type === "synced_reference" && !block.isAllDataReady && !childrenOf(block).length) ||
      (["image", "video", "media"].includes(block.type) && !snap?.[block.type]?.token && !snap?.[block.type]?.url && !domSource(elementFor(block.id), block.type))) {
      pending.push(block);
    }
    childrenOf(block).forEach(visit);
  }
  visit(root);
  return pending;
}

export const isReady = (root) => !pendingBlocks(root).length;

async function loadBlocks() {
  const container = document.querySelector("#mainBox .bear-web-x-container");
  const start = container?.scrollTop;
  try {
    for (let round = 0; round < 60; round++) {
      const pending = pendingBlocks(getRoot());
      if (!pending.length) break;
      const element = elementFor(pending[round % pending.length].id);
      if (element) element.scrollIntoView({ block: "center", behavior: "instant" });
      else if (container) container.scrollTo({ top: container.scrollHeight * ((round % 5) + 1) / 5, behavior: "instant" });
      await pause(300);
      if (round >= 4 && pending.every((block) => ["image", "video", "media"].includes(block.type))) break;
    }
  } finally {
    if (container && start !== undefined) container.scrollTop = start;
  }
}

function managerSource(block, item) {
  const manager = item.kind === "image" ? block.imageManager : block.fileManager || block.videoManager || block.mediaManager;
  if (!item.token || !manager || (typeof manager.fetch !== "function" && typeof manager.getDownloadUrl !== "function")) return Promise.resolve("");
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => item.url ? resolve("") : reject(new Error("timeout")), 6000);
    const finish = (result) => {
      clearTimeout(timer);
      if (!allowed(result) || result?.status === 403) return reject(new Error("403_forbidden"));
      resolve(plain(result?.downloadUrl || result?.download_url || result?.src || result?.url || result));
    };
    try {
      if (typeof manager.getDownloadUrl === "function" && item.kind !== "image") {
        Promise.resolve(manager.getDownloadUrl(item.token)).then(finish, (error) => finish({ status: error?.status }));
        return;
      }
      const request = manager.fetch({ token: item.token, isHD: true, fuzzy: false }, {}, finish);
      if (request?.then) request.then((result) => { if (result) finish(result); }, (error) => finish({ status: error?.status }));
      else if (typeof request === "string" || request?.src || request?.url) finish(request);
    } catch {
      finish(null);
    }
  });
}

function fail(reason) {
  throw new Error(reason);
}

export async function readResource(url, limit, kind) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  try {
    const response = await fetch(url, { credentials: "include", signal: controller.signal, redirect: "error" });
    if (response.status === 403) fail("403_forbidden");
    if (!response.ok || response.status === 206) fail("http_" + response.status);
    const mime = (response.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
    if (isStream(url, mime)) fail("stream_only");
    if (/^(text\/html|application\/xhtml\+xml|application\/json)$/.test(mime)) fail("expired_or_empty");
    if (kind === "image" && mime && !mime.startsWith("image/") && mime !== "application/octet-stream") fail("invalid_image");
    if (Number(response.headers.get("Content-Length")) > limit) throw Object.assign(new Error("too_large"), { mime });
    if (!response.body) fail("expired_or_empty");
    const reader = response.body.getReader();
    const parts = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw Object.assign(new Error("too_large"), { mime });
      parts.push(value);
    }
    if (!size) fail("expired_or_empty");
    return new Blob(parts, { type: mime });
  } catch (error) {
    if (controller.signal.aborted || error.name === "AbortError") fail("timeout");
    if (error instanceof TypeError) fail("cors_blocked");
    throw error;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

// Hold one bounded Blob in the page. executeScript results must be JSON-safe.
function createSession() {
  const index = new Map();
  let held;
  let expiry;
  const release = () => {
    clearTimeout(expiry);
    held = null;
  };
  return {
    async extract() {
      await loadBlocks();
      const root = getRoot();
      if (!allowed(root) || !allowed(root.snapshot)) fail("当前文档禁止下载。");
      index.clear();
      return {
        title: plain(root.zoneState?.allText || document.title || "untitled").trim(),
        root: normalizeBlock(root, index), pageUrl: baseUrl(),
      };
    },
    async open(id, limit) {
      release();
      const entry = index.get(id);
      if (!entry) return { reason: "expired_or_empty" };
      const { block, normalized } = entry;
      const item = mediaOf(normalized);
      const root = getRoot();
      if (item.blocked || !allowed(root) || !allowed(root.snapshot) || !allowed(block) ||
        !allowed(block.snapshot) || !allowed(block.snapshot?.[normalized.type])) return { reason: "403_forbidden" };
      const managed = item.kind !== "image" && isNativeUrl(item.url) ? "" : await managerSource(block, item);
      const candidates = [managed, item.url, domSource(elementFor(block.id), normalized.type)]
        .filter(Boolean).map((value) => isNativeUrl(value, baseUrl()) ? value : linkOf(value, baseUrl()));
      const url = candidates.find((value) => isNativeUrl(value, baseUrl()));
      if (!url) return { reason: candidates.length ? "external_embed" : "expired_or_empty" };
      if (isStream(url, item.mime)) return { reason: "stream_only", url };
      const direct = candidates.find((value) => /^https?:/i.test(value) && isNativeUrl(value) && !isStream(value));
      if (item.size > limit || limit <= 0) return { reason: "too_large", url: direct };
      try {
        held = await readResource(url, limit, item.kind);
        expiry = setTimeout(release, 90000);
        return { size: held.size, mime: held.type };
      } catch (error) {
        const reason = url.startsWith("blob:") && item.kind === "video" && error.message === "cors_blocked" ? "stream_only" : error.message;
        return { reason, mime: error.mime, url: reason === "stream_only" ? linkOf(url) : direct };
      }
    },
    async chunk(offset) {
      if (!held || !Number.isSafeInteger(offset) || offset < 0 || offset >= held.size) fail("expired_or_empty");
      const bytes = new Uint8Array(await held.slice(offset, offset + MAX_CHUNK).arrayBuffer());
      let binary = "";
      for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
      if (offset + bytes.length === held.size) release();
      return btoa(binary);
    },
    close() {
      release();
      index.clear();
      delete globalThis.__feishuMarkdownExtractor;
    },
  };
}

if (typeof window !== "undefined") globalThis.__feishuMarkdownExtractor = createSession();
