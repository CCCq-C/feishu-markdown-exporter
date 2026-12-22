import { blockId, blockReference, childrenOf, createAssetIds, isContainer, isNativeUrl, isStream, knownText, linkOf, mediaOf, wordImageType } from "./model.js";

export const LIMITS = { file: 50 * 1024 * 1024, total: 150 * 1024 * 1024 };

const extensions = {
  "image/jpeg": "jpg", "image/png": "png", "image/bmp": "bmp", "image/webp": "webp",
  "image/gif": "gif", "image/svg+xml": "svg", "image/avif": "avif", "image/heic": "heic",
  "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov", "video/x-matroska": "mkv",
  "audio/mpeg": "mp3", "audio/mp4": "m4a", "audio/wav": "wav", "audio/ogg": "ogg",
  "application/pdf": "pdf", "application/zip": "zip", "application/msword": "doc",
  "application/vnd.ms-excel": "xls", "application/vnd.ms-powerpoint": "ppt",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "text/csv": "csv", "text/plain": "txt",
};

export function sanitizeFilename(input) {
  let result = String(input || "").toWellFormed().normalize("NFC").replace(/[\\/:*?"<>|\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "_")
    .replace(/\.{2,}/g, "_").replace(/^[. ]+|[. ]+$/g, "").trim();
  if (/^(con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(result)) result = "_" + result;
  // Leave space for a suffix and extension, even on filesystems with a 255-byte limit.
  return Array.from(result).slice(0, 55).join("").replace(/[. ]+$/, "") || "untitled";
}

export function uniqueFilename(item, names) {
  const name = item.name || item.kind;
  const suffix = /\.[a-z0-9]{1,12}$/i.exec(name)?.[0];
  const urlSuffix = /\.[a-z0-9]{1,10}$/i.exec(item.url?.split(/[?#]/)[0])?.[0];
  const ext = suffix || (Object.hasOwn(extensions, item.mime) ? "." + extensions[item.mime] : urlSuffix || ".bin");
  const stem = sanitizeFilename(suffix ? name.slice(0, -suffix.length) : name);
  let candidate = stem + ext;
  let n = 1;
  while (names.has(candidate.toLowerCase())) candidate = stem + "-" + n++ + ext;
  names.add(candidate.toLowerCase());
  return candidate;
}

export const reasons = {
  "403_forbidden": "无下载权限", cors_blocked: "跨域或网络请求失败", expired_or_empty: "地址失效或内容为空",
  timeout: "请求超时", too_large: "资源超出打包限额", external_embed: "外部资源，仅保留链接",
  stream_only: "流媒体，仅保留链接", unsupported_block: "未支持的块", missing_link: "未找到目标链接，返回原文查看",
  invalid_image: "图片格式无效", unsupported_image: "Word 不支持该图片格式", bypass_download: "超出打包限额，已单独下载",
  download_interrupted: "下载中断", download_failed: "下载失败", word_link: "Word 中保留链接",
  download_stalled: "下载连续 2 分钟无进展，已取消", download_paused: "下载暂停超过 2 分钟，已取消",
  download_cancelled: "下载已取消", download_unavailable: "无法确认下载状态，已取消",
  download_start_timeout: "下载启动超过 30 秒，请检查浏览器下载列表，迟到的任务会尝试取消",
  cancel_timeout: "取消下载超时，请检查浏览器下载列表",
  empty_download: "下载文件为空或无法确认大小", invalid_download: "下载返回错误页面或非媒体内容",
  pending_block: "内容未加载完成，请刷新原文重试", http_404: "资源未找到或已失效（404）",
};

export function reasonLabel(reason) {
  return Object.hasOwn(reasons, reason) ? reasons[reason] : /^http_\d+$/.test(reason) ? reason : "资源读取失败";
}

export function describeAsset(item) {
  const label = item.kind === "video" ? "视频" : item.kind === "image" ? "图片" : "附件";
  const title = label + " · " + item.name;
  const note = item.reason ? reasonLabel(item.reason) + (item.status === "bypass" ? " " + item.filename : "") : "";
  const url = item.status === "failed" ? item.documentLink : item.source || item.url;
  return { title, note, url: linkOf(url) };
}

export function assetFor(block, assets) {
  const item = mediaOf(block);
  if (!item) return null;
  return assets.get(assets.keysByBlock?.get(block) ?? item.id) || { ...item, reason: item.source ? "" : "expired_or_empty" };
}

function documentLink(pageUrl, block) {
  if (!isNativeUrl(pageUrl)) return "";
  const page = new URL(pageUrl);
  if (!/^\/(wiki|docx)\//.test(page.pathname)) return "";
  page.search = "";
  page.hash = block.originalId ?? blockId(block);
  return page.href;
}

function collect(model, keysByBlock) {
  const { root, pageUrl } = model;
  const assetId = createAssetIds();
  const queue = new Map();
  const notices = [];
  let pendingCount = root?.pending ? 1 : 0;
  function visit(block, path) {
    const item = mediaOf(block);
    const ref = blockReference(block);
    const children = childrenOf(block);
    const type = block.type;
    for (const op of block.zone_state?.content?.ops || []) {
      if (op.attributes?.missingTarget) notices.push({ name: op.insert || "@文档", reason: "missing_link", status: op.attributes.link ? "link" : "failed" });
    }
    if (block.pending) pendingCount++;
    if (item) {
      // The page already assigned the lookup key with its permission context.
      // Only raw models without a page index need a local key.
      const id = block.assetId ?? assetId(block, path);
      keysByBlock.set(block, id);
      if (!queue.has(id)) queue.set(id, { ...item, id, indexed: Boolean(block.assetId), documentLink: documentLink(pageUrl, block) });
    } else if (ref) {
      let reason;
      if (ref.fallback || !ref.url) reason = "missing_link";
      else if (isStream(ref.url) || type === "stream_only") reason = "stream_only";
      else if (["iframe", "embed", "external_link"].includes(type)) reason = "external_embed";
      if (reason) notices.push({ name: ref.title || ref.label, reason, status: ref.url ? "link" : "failed" });
    } else if (!block.pending && !knownText(type) && (!isContainer(type) || (!children.length && type === "synced_reference"))) {
      notices.push({ name: type || "未知块", reason: "unsupported_block", status: "failed" });
    }
    children.forEach((child, i) => visit(child, path + "-" + i));
  }
  childrenOf(root).forEach((child, i) => visit(child, "root-" + i));
  if (Number.isSafeInteger(model.pendingCount) && model.pendingCount > 0) pendingCount = model.pendingCount;
  if (pendingCount) notices.unshift({ name: "未加载完成的内容块 " + pendingCount + " 个", reason: "pending_block", status: "failed", count: pendingCount });
  return { queue: Array.from(queue.values()), notices, pendingCount };
}

function failure(item, reason) {
  const linkOnly = ["external_embed", "stream_only", "word_link", "unsupported_image"].includes(reason);
  return { ...item, status: linkOnly && item.source ? "link" : "failed", reason };
}

export function detectMime(bytes, mime) {
  if (bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71) return "image/png";
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  const head = String.fromCharCode(...bytes.subarray(0, 12));
  if (head.startsWith("GIF8")) return "image/gif";
  if (head.startsWith("BM")) return "image/bmp";
  if (head.startsWith("RIFF") && head.endsWith("WEBP")) return "image/webp";
  if (head.startsWith("%PDF-")) return "application/pdf";
  if (head.substring(4, 8) === "ftyp" && !mime?.startsWith("audio/")) return "video/mp4";
  return mime;
}

export async function prepareAssets(model, { format = "markdown", open, read, bypass, progress = () => {}, limits = LIMITS }) {
  const assets = new Map();
  // Direct model callers may supply blank or colliding IDs. Bind each node
  // without mutating the input or exposing its original URL as a lookup key.
  assets.keysByBlock = new WeakMap();
  const { queue, notices, pendingCount } = collect(model, assets.keysByBlock);
  const names = new Set();
  let total = 0;
  async function processOne(item) {
    if (item.blocked) return failure(item, "403_forbidden");
    if (isStream(item.url, item.mime) || isStream(item.name)) return failure(item, "stream_only");
    if (!item.indexed && item.url && !isNativeUrl(item.url, model.pageUrl) && !item.token) return failure(item, "external_embed");
    if (format === "word" && item.kind !== "image") return failure(item, "word_link");
    const limit = Math.min(limits.file, limits.total - total);
    const oversized = item.size > limit || !limit;
    const meta = await open(item.id, limit);
    if (!meta) return failure(item, "expired_or_empty");
    if (meta.reason && meta.reason !== "too_large") {
      if (meta.reason === "stream_only" || meta.reason === "external_embed") item.source = linkOf(meta.url) || item.documentLink;
      return failure(item, meta.reason);
    }
    if (meta.reason === "too_large" || meta.size > limit || oversized) {
      const url = Object.hasOwn(meta, "url") ? meta.url : item.url;
      if (format !== "markdown" || item.kind === "image" || !isNativeUrl(url) || isStream(url)) return failure(item, "too_large");
      const filename = uniqueFilename({ ...item, url, mime: meta.mime || item.mime }, names);
      const actual = await bypass(url, filename);
      return { ...item, source: url === item.url ? item.source : item.documentLink || url,
        reason: "bypass_download", status: "bypass", filename: actual || filename };
    }
    if (!Number.isSafeInteger(meta.size) || meta.size <= 0) return failure(item, "expired_or_empty");
    const bytes = await read(item.id, meta.size);
    if (!(bytes instanceof Uint8Array) || bytes.length !== meta.size) return failure(item, "expired_or_empty");
    const detected = detectMime(bytes, meta.mime && meta.mime !== "application/octet-stream" ? meta.mime : item.mime);
    const extension = /\.(png|jpe?g|gif|bmp)$/i.exec(item.name)?.[1];
    const mime = (!detected || detected === "application/octet-stream") && extension ? "image/" + extension.toLowerCase() : detected;
    if (format === "word" && !wordImageType(mime)) {
      // The first URL may be expired. Only the winning source is known to work.
      if (Object.hasOwn(meta, "url")) item.source = linkOf(meta.url) || item.documentLink;
      return failure(item, "unsupported_image");
    }
    total += bytes.length;
    return { ...item, mime, bytes, status: "packed", filename: uniqueFilename({ ...item, mime }, names) };
  }
  for (const item of queue) {
    progress("处理资源 " + (assets.size + 1) + "/" + queue.length);
    let result;
    try {
      result = await processOne(item);
    } catch (error) {
      result = failure(item, error?.message || "download_failed");
    }
    assets.set(item.id, result);
    if (result.reason) notices.push({ name: result.name, reason: result.reason, status: result.status, filename: result.filename });
  }
  const counts = { image: 0, video: 0, file: 0, bypass: 0, link: 0, failed: 0 };
  for (const item of assets.values()) if (item.status === "packed") counts[item.kind]++;
  for (const { status, count = 1 } of notices) counts[status] += count;
  return { assets, notices, counts, pendingCount };
}
