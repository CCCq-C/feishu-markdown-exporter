// Both the page extractor and the renderers use the same order and identity rules.
export function childrenOf(block) {
  const regular = block?.children;
  const synced = block?.synced_children ?? block?.innerBlockManager?.rootBlockModel?.children;
  const children = Array.isArray(regular) ? regular.filter(Boolean) : [];
  if (!Array.isArray(synced) || !synced.length) return children;
  // Suppress overlap only across sources. A repeated occurrence still needs its own rendered link.
  const regularIds = new Set(children.map((child) => child.id ?? child));
  return children.concat(synced.filter((child) => child && !regularIds.has(child.id ?? child)));
}

export function linkOf(value, base, depth = 0) {
  if (!value || depth > 4) return "";
  if (typeof value === "object") {
    for (const key of ["url", "link", "href", "source_url", "src", "target_url", "doc_url", "origin_url", "link_url"]) {
      const url = linkOf(value[key], base, depth + 1);
      if (url) return url;
    }
    return "";
  }
  if (typeof value !== "string") return "";
  const input = value.trim();
  if (!/^(?:https?:\/\/|mailto:|\/|#)/i.test(input)) return "";
  try {
    const url = new URL(input, base || undefined);
    if (url.username || url.password || !["https:", "http:", "mailto:"].includes(url.protocol)) return "";
    return /^https?:\/\/[^/?#\s]+$/i.test(input) ? url.href.replace(/\/$/, "") : url.href;
  } catch {
    return "";
  }
}

export function isNativeUrl(value, pageUrl) {
  try {
    const url = new URL(value);
    if (url.protocol === "blob:") return Boolean(pageUrl) && url.origin === new URL(pageUrl).origin;
    return ["https:", "http:"].includes(url.protocol) && !url.port && !url.username && !url.password &&
      /^(?:[a-z0-9-]+\.)+(?:feishu\.cn|larkoffice\.com)$/i.test(url.hostname);
  } catch {
    return false;
  }
}

export function isStream(url, mime = "") {
  return /\.(?:m3u8|mpd)(?:$|[?#])/i.test(url) || /mpegurl|dash\+xml/i.test(mime);
}

export function plain(value) {
  return typeof value === "string" ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "") : "";
}

const labels = {
  mention_doc: "@文档", mention: "@提及", link_preview: "链接预览", bookmark: "书签",
  url_card: "链接卡片", link_card: "链接卡片", doc: "文档", document: "文档", docx: "文档",
  sub_doc: "子文档", sub_document: "子文档", embed_doc: "嵌入文档", embedded_doc: "嵌入文档", wiki: "知识库",
  sheet: "电子表格", spreadsheet: "电子表格", bitable: "多维表格", base: "多维表格",
  whiteboard: "画板", board: "画板", mindmap: "思维导图", mind_map: "思维导图",
  diagram: "流程图", iframe: "外部嵌入", embed: "嵌入", external_link: "外部链接", stream_only: "流媒体",
};

export function reference(type, snapshot, base, fallback = "") {
  if (!Object.hasOwn(labels, type)) return null;
  const value = snapshot?.[type] ?? snapshot?.mention_doc ?? snapshot?.mention ?? snapshot?.card ?? snapshot?.embed ?? snapshot;
  const data = value?.component ?? value?.document ?? value?.doc ?? value;
  const title = plain(data?.title) || plain(data?.name) || plain(data?.text) || plain(snapshot?.title) || plain(fallback);
  const description = plain(data?.description) || plain(data?.desc) || plain(snapshot?.description);
  let url = linkOf(data, base) || linkOf(value, base) || linkOf(snapshot, base);
  const token = data?.token || data?.doc_token || data?.obj_token;
  const kind = String(data?.obj_type || data?.doc_type || data?.type || type).toLowerCase();
  const route = ({ bitable: "base", spreadsheet: "sheets", sheet: "sheets", document: "docx" })[kind] || kind;
  if (!url && base && /^(wiki|docx?|base|sheets)$/.test(route) && typeof token === "string" && /^[a-z0-9]+$/i.test(token)) {
    url = linkOf("/" + route + "/" + token, base);
  }
  return { label: labels[type], title, description, url };
}

function richValue(value) {
  if (typeof value === "string" && value.trimStart().startsWith("{")) {
    try { return JSON.parse(value); } catch { return value; }
  }
  return value;
}

export function inlinePiece(op, base) {
  const attributes = op?.attributes ?? {};
  const insert = op?.insert;
  const obj = typeof insert === "object" && insert ? insert : {};
  const mention = attributes.mention_doc || attributes.mention || obj.mention_doc || obj.mention ||
    (["mention_doc", "mention"].includes(obj.type) ? obj : null);
  const ref = mention && reference("mention_doc", richValue(mention), base);
  const text = plain(insert).replace(/\uFFFC/g, "") || plain(obj.text);
  const link = linkOf(richValue(attributes.link), base) || linkOf(ref?.url) || linkOf(obj, base);
  const name = ref?.title || text || (mention ? "文档" : "");
  return { text: mention ? "@" + name.replace(/^@/, "") : name || link, link, attributes };
}

export function blockReference(block) {
  return block.snapshot?.reference || reference(block.type, block.snapshot, null, block.zone_state?.all_text);
}

export function mediaOf(block) {
  const type = block?.type;
  if (!["image", "file", "video", "audio", "media"].includes(type)) return null;
  const snap = block.snapshot || {};
  const data = snap[type] || snap.media || snap.file || snap.video || snap;
  let name = plain(data.name) || plain(data.file_name) || plain(data.filename) || plain(data.fileName) || plain(data.title);
  const extension = plain(data.extension || data.ext).replace(/^\./, "");
  if (name && !/\.[a-z0-9]{1,12}$/i.test(name) && /^[a-z0-9]{1,12}$/i.test(extension)) name += "." + extension;
  const mime = plain(data.mimeType || data.mime_type || data.mime || data.content_type).split(";")[0].trim().toLowerCase();
  const video = type === "video" || mime.startsWith("video/") || /\.(?:mp4|mov|webm|avi|mkv|m4v|flv|m3u8|mpd)$/i.test(name);
  const kind = type === "image" ? "image" : video || (type === "media" && !mime.startsWith("audio/")) ? "video" : "file";
  const id = String(block.id ?? data.token ?? "");
  const url = plain(data.download_url) || plain(data.downloadUrl) || plain(data.url) || plain(data.src) ||
    plain(data.play_url) || plain(data.origin_url) || linkOf(data.url);
  return {
    id, kind, name: name || (kind === "image" ? "图片" : kind === "video" ? "视频" : "附件"),
    mime, size: Math.max(0, Number(data.size ?? data.file_size ?? data.fileSize) || 0),
    token: plain(data.token || data.file_token || data.fileToken), url,
    source: linkOf(data.source) || linkOf(data.link) || linkOf(data.url) || linkOf(url),
    blocked: data.blocked === true || data.can_download === false || data.downloadable === false || snap.can_download === false,
  };
}

export function isContainer(type) {
  return ["page", "column", "grid", "grid_column", "callout", "synced_reference", "synced_source", "quote_container", "container"].includes(type);
}

export function knownText(type) {
  return /^(?:heading[1-9]|text|paragraph|bullet|unordered|ordered|todo|quote|code|table|divider)$/.test(type);
}

export function wordImageType(mime) {
  return ({ "image/jpeg": "jpg", "image/jpg": "jpg", "image/png": "png", "image/gif": "gif", "image/bmp": "bmp" })[mime] || "";
}
