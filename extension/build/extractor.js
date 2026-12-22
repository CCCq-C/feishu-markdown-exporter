(() => {
  // src/model.js
  function blockId(block) {
    const id = block?.id;
    return typeof id === "string" || Number.isFinite(id) ? String(id).trim() : "";
  }
  var allowed = (obj) => !obj?.disableDownload && !obj?.disable_download && ![obj?.canDownload, obj?.can_download, obj?.downloadable, obj?.permissions?.download, obj?.permission?.can_download].includes(false);
  function identity(block, blocked) {
    const id = blockId(block);
    if (!id) return block;
    const item = mediaOf(block);
    return item ? JSON.stringify([
      id,
      item.kind,
      item.name,
      item.token,
      item.url,
      item.source,
      item.mime,
      item.size,
      blocked ?? item.blocked,
      mediaUrls(block)
    ]) : JSON.stringify([id]);
  }
  function childSources(block) {
    return [block?.children, block?.synced_children, block?.innerBlockManager?.rootBlockModel?.children].filter((items) => Array.isArray(items) && items.length);
  }
  function hasContent(block) {
    const zone = block.zoneState || block.zone_state;
    return zone?.allText || zone?.all_text || zone?.content?.ops?.length || mediaOf(block) || blockReference(block);
  }
  function mergeBlocks(group, ancestors) {
    if (group.length === 1) return group[0];
    const primary = group.find(hasContent) || group[0];
    const sources = group.flatMap(childSources);
    if (!sources.length) return primary;
    const fields = /* @__PURE__ */ Object.create(null);
    for (const node of [...group, primary]) Object.assign(fields, Object.getOwnPropertyDescriptors(node));
    delete fields.synced_children;
    delete fields.innerBlockManager;
    const parents = /* @__PURE__ */ new Set([...ancestors, ...group]);
    fields.children = { enumerable: true, value: mergeSources(sources, parents) };
    if (group.some((node) => !allowed(node) || !allowed(node.snapshot))) {
      fields.canDownload = { enumerable: true, value: false };
    }
    if (group.some((node) => node.isAllDataReady === false)) fields.isAllDataReady = { enumerable: true, value: false };
    return Object.create(Object.getPrototypeOf(primary), fields);
  }
  function childrenOf(block) {
    const sources = childSources(block);
    if (sources.length < 2) return sources[0]?.filter(Boolean) || [];
    return mergeSources(sources, /* @__PURE__ */ new Set([block]));
  }
  function mergeSources(sources, ancestors) {
    const groups = [];
    const positions = /* @__PURE__ */ new Map();
    for (const source of sources) {
      const counts = /* @__PURE__ */ new Map();
      for (const child of source) {
        if (!child || ancestors.has(child)) continue;
        const key = identity(child);
        const occurrence = counts.get(key) || 0;
        counts.set(key, occurrence + 1);
        if (!positions.has(key)) positions.set(key, []);
        const matches = positions.get(key);
        if (!matches[occurrence]) {
          matches[occurrence] = [];
          groups.push(matches[occurrence]);
        }
        const group = matches[occurrence];
        if (!group.includes(child)) group.push(child);
      }
    }
    return groups.map((group) => mergeBlocks(group, ancestors));
  }
  function createAssetIds() {
    const available = /* @__PURE__ */ new Map(), restricted = /* @__PURE__ */ new Map();
    const used = /* @__PURE__ */ new Set();
    return (block, path, blocked = mediaOf(block)?.blocked) => {
      const byIdentity = blocked ? restricted : available;
      const key = identity(block, blocked);
      if (byIdentity.has(key)) return byIdentity.get(key);
      const base = blockId(block) || path;
      let id = base;
      for (let n = 1; used.has(id); n++) id = base + "@" + path + "-" + n;
      byIdentity.set(key, id);
      used.add(id);
      return id;
    };
  }
  function linkOf(value, base, depth = 0) {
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
      const url = new URL(input, base || void 0);
      if (url.username || url.password || !["https:", "http:", "mailto:"].includes(url.protocol)) return "";
      return /^https?:\/\/[^/?#\s]+$/i.test(input) ? url.href.replace(/\/$/, "") : url.href;
    } catch {
      return "";
    }
  }
  function isNativeUrl(value, pageUrl) {
    try {
      const url = new URL(value);
      if (url.protocol === "blob:") return Boolean(pageUrl) && url.origin === new URL(pageUrl).origin;
      return ["https:", "http:"].includes(url.protocol) && !url.port && !url.username && !url.password && /^(?:[a-z0-9-]+\.)+(?:feishu\.cn|larkoffice\.com)$/i.test(url.hostname);
    } catch {
      return false;
    }
  }
  function isStream(url, mime = "") {
    return /\.(?:m3u8|mpd)(?:$|[?#])/i.test(url) || /mpegurl|dash\+xml/i.test(mime);
  }
  function plain(value) {
    return typeof value === "string" ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "") : "";
  }
  var labels = {
    mention_doc: "@\u6587\u6863",
    mention: "@\u63D0\u53CA",
    link_preview: "\u94FE\u63A5\u9884\u89C8",
    bookmark: "\u4E66\u7B7E",
    url_card: "\u94FE\u63A5\u5361\u7247",
    link_card: "\u94FE\u63A5\u5361\u7247",
    doc: "\u6587\u6863",
    document: "\u6587\u6863",
    docx: "\u6587\u6863",
    sub_doc: "\u5B50\u6587\u6863",
    sub_document: "\u5B50\u6587\u6863",
    embed_doc: "\u5D4C\u5165\u6587\u6863",
    embedded_doc: "\u5D4C\u5165\u6587\u6863",
    wiki: "\u77E5\u8BC6\u5E93",
    sheet: "\u7535\u5B50\u8868\u683C",
    spreadsheet: "\u7535\u5B50\u8868\u683C",
    bitable: "\u591A\u7EF4\u8868\u683C",
    base: "\u591A\u7EF4\u8868\u683C",
    whiteboard: "\u753B\u677F",
    board: "\u753B\u677F",
    mindmap: "\u601D\u7EF4\u5BFC\u56FE",
    mind_map: "\u601D\u7EF4\u5BFC\u56FE",
    diagram: "\u6D41\u7A0B\u56FE",
    iframe: "\u5916\u90E8\u5D4C\u5165",
    embed: "\u5D4C\u5165",
    external_link: "\u5916\u90E8\u94FE\u63A5",
    stream_only: "\u6D41\u5A92\u4F53"
  };
  function reference(type, snapshot, base, fallback = "") {
    if (!Object.hasOwn(labels, type)) return null;
    const value = snapshot?.[type] ?? snapshot?.mention_doc ?? snapshot?.mention ?? snapshot?.card ?? snapshot?.embed ?? snapshot;
    const data = value?.component ?? value?.document ?? value?.doc ?? value;
    const title = plain(data?.title) || plain(data?.name) || plain(data?.text) || plain(snapshot?.title) || plain(fallback);
    const description = plain(data?.description) || plain(data?.desc) || plain(snapshot?.description);
    let url = linkOf(data, base) || linkOf(value, base) || linkOf(snapshot, base);
    const token = data?.token || data?.doc_token || data?.obj_token;
    const kind = String(data?.obj_type || data?.doc_type || data?.type || type).toLowerCase();
    const route = { bitable: "base", spreadsheet: "sheets", sheet: "sheets", document: "docx" }[kind] || kind;
    if (!url && base && /^(wiki|docx?|base|sheets)$/.test(route) && typeof token === "string" && /^[a-z0-9]+$/i.test(token)) {
      url = linkOf("/" + route + "/" + token, base);
    }
    return { label: labels[type], title, description, url };
  }
  function richValue(value) {
    if (typeof value === "string" && value.trimStart().startsWith("{")) {
      try {
        return JSON.parse(value);
      } catch {
        return value;
      }
    }
    return value;
  }
  function inlinePiece(op, base) {
    const attributes = op?.attributes ?? {};
    const insert = op?.insert;
    const obj = typeof insert === "object" && insert ? insert : {};
    const mention = attributes.mention_doc || attributes.mention || obj.mention_doc || obj.mention || (["mention_doc", "mention"].includes(obj.type) ? obj : null);
    const ref = mention && reference("mention_doc", richValue(mention), base);
    const text = plain(insert).replace(/\uFFFC/g, "") || plain(obj.text);
    const link = linkOf(richValue(attributes.link), base) || linkOf(ref?.url) || linkOf(obj, base);
    const name = ref?.title || text || (mention ? "\u6587\u6863" : "");
    return { text: mention ? "@" + name.replace(/^@/, "") : name || link, link, attributes };
  }
  function blockReference(block) {
    return block.snapshot?.reference || reference(block.type, block.snapshot, null, block.zone_state?.all_text);
  }
  function mediaUrls(block) {
    const snap = block.snapshot || {};
    const type = !block.type || block.type === "fallback" ? snap.type : block.type;
    const data = snap[type] || snap.media || snap.file || snap.video || snap;
    return [data.download_url, data.downloadUrl, data.url, data.src, data.play_url, data.origin_url].map((value) => plain(value) || linkOf(value)).filter(Boolean);
  }
  function mediaOf(block) {
    const type = !block?.type || block.type === "fallback" ? block?.snapshot?.type : block.type;
    if (!["image", "file", "video", "audio", "media"].includes(type)) return null;
    const snap = block.snapshot || {};
    const data = snap[type] || snap.media || snap.file || snap.video || snap;
    let name = plain(data.name) || plain(data.file_name) || plain(data.filename) || plain(data.fileName) || plain(data.title);
    const extension = plain(data.extension || data.ext).replace(/^\./, "");
    if (name && !/\.[a-z0-9]{1,12}$/i.test(name) && /^[a-z0-9]{1,12}$/i.test(extension)) name += "." + extension;
    const mime = plain(data.mimeType || data.mime_type || data.mime || data.content_type).split(";")[0].trim().toLowerCase();
    const video = type === "video" || mime.startsWith("video/") || /\.(?:mp4|mov|webm|avi|mkv|m4v|flv|m3u8|mpd)$/i.test(name);
    const kind = type === "image" ? "image" : video || type === "media" && !mime.startsWith("audio/") ? "video" : "file";
    const id = blockId(block);
    const urls = mediaUrls(block);
    const url = urls.find((candidate) => isNativeUrl(candidate) && !isStream(candidate)) || urls[0] || "";
    return {
      id,
      kind,
      name: name || (kind === "image" ? "\u56FE\u7247" : kind === "video" ? "\u89C6\u9891" : "\u9644\u4EF6"),
      mime,
      size: Math.max(0, Number(data.size ?? data.file_size ?? data.fileSize) || 0),
      token: plain(data.token || data.file_token || data.fileToken),
      url,
      source: linkOf(data.source) || linkOf(data.link) || linkOf(data.url) || linkOf(url),
      blocked: data.blocked === true || !allowed(block) || !allowed(snap) || !allowed(data)
    };
  }
  function isContainer(type) {
    return ["page", "column", "grid", "grid_column", "callout", "synced_reference", "synced_source", "quote_container", "container"].includes(type);
  }
  function knownText(type) {
    return /^(?:heading[1-9]|text|paragraph|bullet|unordered|ordered|todo|quote|code|table|divider)$/.test(type);
  }

  // src/extractor.js
  var pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  var baseUrl = () => globalThis.location?.href;
  var MAX_CHUNK = 768 * 1024;
  var MAX_MODEL_BYTES = 16 * 1024 * 1024;
  function checkedModel(model) {
    const json = JSON.stringify(model);
    if (json.length > MAX_MODEL_BYTES || json.length * 3 > MAX_MODEL_BYTES && new Blob([json]).size > MAX_MODEL_BYTES) {
      throw new Error("\u6587\u6863\u6570\u636E\u8D85\u8FC7 16 MiB \u4F20\u8F93\u4E0A\u9650\uFF0C\u8BF7\u62C6\u5206\u6587\u6863\u540E\u91CD\u8BD5\u3002");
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
        token: media.token,
        name: media.name,
        url,
        source,
        mime: media.mime,
        size: media.size,
        blocked: media.blocked || !allowed(block) || !allowed(snap) || !allowed(snap[type]) || Boolean(element?.querySelector('video[controlslist~="nodownload"],audio[controlslist~="nodownload"]'))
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
      return { type, seq: Number.isFinite(seq) || typeof seq === "string" && seq.length <= 64 ? seq : "" };
    }
    if (type === "todo") return { type, done: Boolean(snap.done) };
    if (type === "code") return { type, language: plain(snap.language) };
    return { type };
  }
  function normalizeBlock(block, index = /* @__PURE__ */ new Map(), pending = /* @__PURE__ */ new Set()) {
    const assetId = createAssetIds();
    const ancestors = /* @__PURE__ */ new Set();
    const root = visit(block, "root");
    const first = /* @__PURE__ */ new Map();
    for (const entry of index.values()) {
      const id = blockId(entry.block);
      if (!id) continue;
      if (first.has(id)) {
        first.get(id).ambiguous = true;
        entry.ambiguous = true;
      } else first.set(id, entry);
    }
    for (const { block: block2, normalized, ambiguous } of index.values()) {
      if (!ambiguous) continue;
      const blocked = normalized.snapshot[normalized.type].blocked;
      normalized.snapshot = snapshotFor(block2, normalized.type, blockId(block2), null);
      normalized.snapshot[normalized.type].blocked ||= blocked;
    }
    return root;
    function visit(block2, path, restricted = false) {
      if (!block2 || ancestors.has(block2)) return null;
      ancestors.add(block2);
      const originalId = blockId(block2);
      const blocked = restricted || !allowed(block2) || !allowed(block2.snapshot);
      const id = originalId || path;
      let type = plain(block2.type) || plain(block2.snapshot?.type) || "unknown";
      if (type === "fallback") type = plain(block2.snapshot?.type) || type;
      const element = knownText(type) || isContainer(type) ? null : elementFor(block2.id);
      if (["unknown", "fallback", "embed", "media"].includes(type) && (element?.matches?.("video") || element?.querySelector("video"))) type = "video";
      if (["unknown", "fallback", "embed"].includes(type) && element?.querySelector("iframe")) type = "iframe";
      const normalized = {
        id,
        type,
        zone_state: { all_text: plain(block2.zoneState?.allText), content: { ops: simplifyOps(block2.zoneState?.content?.ops, id) } },
        snapshot: snapshotFor(block2, type, id, element),
        children: []
      };
      const children = childrenOf(block2);
      if (pending.has(block2) || isPending(block2, children)) {
        pending.add(block2);
        normalized.pending = true;
      }
      if (mediaOf(normalized)) {
        const data = normalized.snapshot[type];
        data.blocked ||= blocked;
        normalized.id = assetId(mediaOf(block2) ? block2 : normalized, path, data.blocked);
        normalized.assetId = normalized.id;
        if (normalized.id !== originalId) normalized.originalId = originalId;
        if (!index.has(normalized.id)) index.set(normalized.id, { block: block2, normalized });
      }
      normalized.children = children.map((child, i) => visit(child, path + "-" + i, blocked)).filter(Boolean);
      ancestors.delete(block2);
      return normalized;
    }
  }
  function getRoot(page = window) {
    const root = page?.PageMain?.blockManager?.rootBlockModel;
    if (!root) throw new Error("\u672A\u627E\u5230\u98DE\u4E66\u6587\u6863\u6A21\u578B\uFF0C\u8BF7\u786E\u8BA4\u5F53\u524D\u9875\u9762\u5DF2\u52A0\u8F7D\u4E14\u6709\u9605\u8BFB\u6743\u9650\u3002");
    return root;
  }
  function isPending(block, children) {
    const snap = block.snapshot;
    const media = mediaOf(block);
    return [block.type, snap?.type, snap?.text?.type, snap?.content?.type, block.zoneState?.content?.type].includes("pending") || block.isAllDataReady === false || block.type === "synced_reference" && !block.isAllDataReady && !children.length || media && ["image", "video", "media"].includes(block.type) && !media.token && !media.url && !domSource(elementFor(block.id), block.type);
  }
  function pendingBlocks(root) {
    const pending = [];
    const seen = /* @__PURE__ */ new Set();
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
  var isReady = (root) => !pendingBlocks(root).length;
  async function loadBlocks() {
    const container = document.querySelector("#mainBox .bear-web-x-container");
    const start = container?.scrollTop;
    try {
      for (let round = 0; round < 60; round++) {
        const pending = pendingBlocks(getRoot());
        if (!pending.length) break;
        const element = elementFor(pending[round % pending.length].id);
        if (element) element.scrollIntoView({ block: "center", behavior: "instant" });
        else if (container) container.scrollTo({ top: container.scrollHeight * (round % 5 + 1) / 5, behavior: "instant" });
        await pause(300);
        if (round >= 4 && pending.every((block) => ["image", "video", "media"].includes(block.type) && block.snapshot?.type !== "pending")) break;
      }
    } finally {
      if (container && start !== void 0) container.scrollTop = start;
    }
  }
  function managerSource(block, item) {
    const manager = item.kind === "image" ? block.imageManager : block.fileManager || block.videoManager || block.mediaManager;
    if (!item.token || !manager || typeof manager.fetch !== "function" && typeof manager.getDownloadUrl !== "function") return Promise.resolve("");
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => item.url ? resolve("") : reject(new Error("timeout")), 6e3);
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
        if (request?.then) request.then((result) => {
          if (result) finish(result);
        }, finish);
        else if (typeof request === "string" || request?.src || request?.url || request?.status || !allowed(request)) finish(request);
      } catch (error) {
        finish(error);
      }
    });
  }
  function fail(reason) {
    throw new Error(reason);
  }
  async function readResource(url, limit, kind) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45e3);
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
      for (; ; ) {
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
  async function resolveResource({ block, normalized, ambiguous }, item, limit) {
    const managerFirst = item.kind === "image" || !isNativeUrl(item.url);
    const manager = () => managerSource(block, item);
    const sources = [
      ...managerFirst ? [manager] : [],
      item.url,
      ...mediaUrls({ type: normalized.type, snapshot: block.snapshot }),
      () => ambiguous ? "" : domSource(elementFor(block.id), normalized.type),
      ...!managerFirst ? [manager] : []
    ];
    const tried = /* @__PURE__ */ new Set();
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
  function createSession() {
    const index = /* @__PURE__ */ new Map();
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
        if (!allowed(root) || !allowed(root.snapshot)) fail("\u5F53\u524D\u6587\u6863\u7981\u6B62\u4E0B\u8F7D\u3002");
        index.clear();
        const pending = /* @__PURE__ */ new Set();
        return checkedModel({
          title: plain(root.zoneState?.allText || document.title || "untitled").trim(),
          root: normalizeBlock(root, index, pending),
          pendingCount: pending.size,
          pageUrl: baseUrl()
        });
      },
      async open(id, limit) {
        release();
        const entry = index.get(id);
        if (!entry) return { reason: "expired_or_empty" };
        const { block, normalized } = entry;
        const item = mediaOf(normalized);
        const root = getRoot();
        if (item.blocked || !allowed(root) || !allowed(root.snapshot) || !allowed(block) || !allowed(block.snapshot) || !allowed(block.snapshot?.[normalized.type])) return { reason: "403_forbidden" };
        const result = await resolveResource(entry, item, limit);
        if (!result.blob) return result;
        held = result.blob;
        expiry = setTimeout(release, 9e4);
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
      }
    };
  }
  if (typeof window !== "undefined") globalThis.__feishuMarkdownExtractor = createSession();
})();
