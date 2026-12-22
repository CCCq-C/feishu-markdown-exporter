import { allowed, blockId, childrenOf, createAssetIds, inlinePiece, isContainer, isNativeUrl, isStream, knownText, linkOf, mediaOf, mediaUrls, plain, reference } from "./model.js";

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const baseUrl = () => globalThis.location?.href;
const MAX_CHUNK = 768 * 1024;
export const MAX_MODEL_BYTES = 16 * 1024 * 1024;

export function checkedModel(model) {
  const json = JSON.stringify(model);
  // One UTF-16 code unit needs at most three UTF-8 bytes. Skip the extra
  // allocation for small trees but still count multibyte text near the limit.
  if (json.length > MAX_MODEL_BYTES || (json.length * 3 > MAX_MODEL_BYTES && new Blob([json]).size > MAX_MODEL_BYTES)) {
    throw new Error("文档数据超过 16 MiB 传输上限，请拆分文档后重试。");
  }
  return model;
}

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
  if (type === "ordered") {
    const seq = snap.seq;
    return { type, seq: Number.isFinite(seq) || (typeof seq === "string" && seq.length <= 64) ? seq : "" };
  }
  if (type === "todo") return { type, done: Boolean(snap.done) };
  if (type === "code") return { type, language: plain(snap.language) };
  return { type };
}

export function normalizeBlock(block, index = new Map(), pending = new Set()) {
  const assetId = createAssetIds();
  const ancestors = new Set();
  const root = visit(block, "root");
  // An ID-based DOM query cannot distinguish two different attachments
  // sharing a block ID. Only their own snapshots/managers are safe to use.
  const first = new Map();
  for (const entry of index.values()) {
    const id = blockId(entry.block);
    if (!id) continue;
    if (first.has(id)) {
      first.get(id).ambiguous = true;
      entry.ambiguous = true;
    } else first.set(id, entry);
  }
  for (const { block, normalized, ambiguous } of index.values()) {
    if (!ambiguous) continue;
    const blocked = normalized.snapshot[normalized.type].blocked;
    normalized.snapshot = snapshotFor(block, normalized.type, blockId(block), null);
    normalized.snapshot[normalized.type].blocked ||= blocked;
  }
  return root;

  function visit(block, path, restricted = false) {
    if (!block || ancestors.has(block)) return null;
    ancestors.add(block);
    const originalId = blockId(block);
    const blocked = restricted || !allowed(block) || !allowed(block.snapshot);
    const id = originalId || path;
    let type = plain(block.type) || plain(block.snapshot?.type) || "unknown";
    if (type === "fallback") type = plain(block.snapshot?.type) || type;
    const element = knownText(type) || isContainer(type) ? null : elementFor(block.id);
    if (["unknown", "fallback", "embed", "media"].includes(type) && (element?.matches?.("video") || element?.querySelector("video"))) type = "video";
    if (["unknown", "fallback", "embed"].includes(type) && element?.querySelector("iframe")) type = "iframe";
    const normalized = {
      id, type,
      zone_state: { all_text: plain(block.zoneState?.allText), content: { ops: simplifyOps(block.zoneState?.content?.ops, id) } },
      snapshot: snapshotFor(block, type, id, element),
      children: [],
    };
    // Matched containers are transient views. Check readiness on this same
    // traversal rather than comparing identities from two separate merges.
    const children = childrenOf(block);
    if (pending.has(block) || isPending(block, children)) {
      pending.add(block);
      normalized.pending = true;
    }
    if (mediaOf(normalized)) {
      const data = normalized.snapshot[type];
      data.blocked ||= blocked;
      normalized.id = assetId(mediaOf(block) ? block : normalized, path, data.blocked);
      normalized.assetId = normalized.id;
      if (normalized.id !== originalId) normalized.originalId = originalId;
      if (!index.has(normalized.id)) index.set(normalized.id, { block, normalized });
    }
    normalized.children = children.map((child, i) => visit(child, path + "-" + i, blocked)).filter(Boolean);
    ancestors.delete(block);
    return normalized;
  }
}

export function getRoot(page = window) {
  const root = page?.PageMain?.blockManager?.rootBlockModel;
  if (!root) throw new Error("未找到飞书文档模型，请确认当前页面已加载且有阅读权限。");
  return root;
}

function isPending(block, children) {
  const snap = block.snapshot;
  const media = mediaOf(block);
  return [block.type, snap?.type, snap?.text?.type, snap?.content?.type, block.zoneState?.content?.type].includes("pending") ||
    block.isAllDataReady === false ||
    (block.type === "synced_reference" && !block.isAllDataReady && !children.length) ||
    (media && ["image", "video", "media"].includes(block.type) && !media.token && !media.url && !domSource(elementFor(block.id), block.type));
}

function pendingBlocks(root) {
  const pending = [];
  const seen = new Set();
  function visit(block) {
    if (!block || seen.has(block)) return;
    seen.add(block);
    const children = childrenOf(block);
    if (isPending(block, children)) pending.push(block);
    children.forEach(visit);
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
      if (round >= 4 && pending.every((block) => ["image", "video", "media"].includes(block.type) && block.snapshot?.type !== "pending")) break;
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
      const status = Number(result?.status ?? result?.response?.status ?? result?.code);
      if (!allowed(result) || status === 403 || status === 401 || /\b40[13]\b/.test(result?.message || "")) return reject(new Error("403_forbidden"));
      resolve(plain(result?.downloadUrl || result?.download_url || result?.src || result?.url || result));
    };
    try {
      if (typeof manager.getDownloadUrl === "function" && item.kind !== "image") {
        Promise.resolve(manager.getDownloadUrl(item.token)).then(finish, finish);
        return;
      }
      const request = manager.fetch({ token: item.token, isHD: true, fuzzy: false }, {}, finish);
      if (request?.then) request.then((result) => { if (result) finish(result); }, finish);
      else if (typeof request === "string" || request?.src || request?.url || request?.status || !allowed(request)) finish(request);
    } catch (error) {
      finish(error);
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
    if (error.status === 403 || error.status === 401) fail("403_forbidden");
    if (error instanceof TypeError || error.name === "TypeError" || error.name === "NetworkError" || /network|failed to fetch/i.test(error.message)) fail("cors_blocked");
    throw error;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

// Try each distinct, page-provided source once. Never invent a download
// endpoint from a token or retry a denial against a different source.
async function resolveResource({ block, normalized, ambiguous }, item, limit) {
  const managerFirst = item.kind === "image" || !isNativeUrl(item.url);
  const manager = () => managerSource(block, item);
  const sources = [
    ...(managerFirst ? [manager] : []), item.url,
    ...mediaUrls({ type: normalized.type, snapshot: block.snapshot }),
    () => ambiguous ? "" : domSource(elementFor(block.id), normalized.type),
    ...(!managerFirst ? [manager] : []),
  ];
  const tried = new Set();
  let failure;
  let external;
  let oversized = item.size > limit || limit <= 0;
  for (const source of sources) {
    let value;
    try {
      value = typeof source === "function" ? await source() : source;
    } catch (error) {
      if (error.message === "403_forbidden") return { reason: error.message };
      failure ??= { reason: error.message || "expired_or_empty" };
      continue;
    }
    if (!value) continue;
    const url = isNativeUrl(value, baseUrl()) ? value : linkOf(value, baseUrl());
    if (!isNativeUrl(url, baseUrl())) {
      if (/^https?:/i.test(url)) external ||= { reason: "external_embed", url };
      continue;
    }
    if (tried.has(url)) continue;
    tried.add(url);
    if (isStream(url, item.mime)) return { reason: "stream_only", url };
    const direct = /^https?:/i.test(url);
    if (oversized) {
      if (direct) return { reason: "too_large", url, mime: failure?.mime };
      failure = { reason: "too_large", url: null };
      continue;
    }
    try {
      return { blob: await readResource(url, limit, item.kind), url: linkOf(url) };
    } catch (error) {
      const reason = error.message;
      if (reason === "stream_only") return { reason, url: linkOf(url) };
      if (reason === "too_large") {
        if (direct) return { reason, url, mime: error.mime };
        oversized = true;
        failure = { reason, url: null, mime: error.mime };
        continue;
      }
      if (!/^(http_404|http_410|http_5\d\d|expired_or_empty|invalid_image|timeout|cors_blocked)$/.test(reason)) return { reason };
      failure = { reason: !direct && item.kind === "video" && reason === "cors_blocked" ? "stream_only" : reason };
    }
  }
  return external || failure || { reason: "expired_or_empty" };
}

// Hold one bounded Blob in the page. executeScript results must be JSON-safe.
export function createSession() {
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
      const pending = new Set();
      return checkedModel({
        title: plain(root.zoneState?.allText || document.title || "untitled").trim(),
        root: normalizeBlock(root, index, pending), pendingCount: pending.size, pageUrl: baseUrl(),
      });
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
      const result = await resolveResource(entry, item, limit);
      if (!result.blob) return result;
      held = result.blob;
      expiry = setTimeout(release, 90000);
      return { size: held.size, mime: held.type, url: result.url };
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
