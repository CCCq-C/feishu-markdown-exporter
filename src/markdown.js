import { assetFor, describeAsset } from "./assets.js";
import { blockReference, childrenOf, inlinePiece, isContainer, isStream, linkOf } from "./model.js";

export function escapeMarkdown(text) {
  return String(text).replaceAll("\\", "\\\\").replace(/[\[\]*_`<>]/g, "\\$&");
}

function destination(url) {
  return url.replace(/[()\s<>\\]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
}

function link(text, url) {
  const safe = linkOf(url);
  return safe ? "[" + text + "](" + destination(safe) + ")" : text;
}

function renderInline(ops) {
  return ops.map((op) => {
    const { text, attributes, link: url } = inlinePiece(op);
    let value = escapeMarkdown(text);
    if (attributes.bold) value = "**" + value + "**";
    if (attributes.italic) value = "*" + value + "*";
    if (attributes.strikethrough) value = "~~" + value + "~~";
    if (attributes.underline) value = "<u>" + value + "</u>";
    return link(value, url);
  }).join("");
}

function renderAsset(item) {
  const { title, url, note } = describeAsset(item);
  if (item.status === "packed" && item.filename && item.bytes?.length) {
    const path = "./assets/" + destination(encodeURIComponent(item.filename));
    const label = item.kind === "file" ? "📎 " + item.filename : item.kind === "video" ? title : item.name;
    return (item.kind === "image" ? "!" : "") + "[" + escapeMarkdown(label) + "](" + path + ")";
  }
  if (item.kind === "image" && !note && url) return "!" + link(escapeMarkdown(item.name), url);
  return link(escapeMarkdown(title), url) + (note ? "（" + escapeMarkdown(note) + "）" : "");
}

function renderBlock(block, assets) {
  const { type, snapshot } = block;
  const ops = block.zone_state?.content?.ops || [];
  const text = renderInline(ops) || escapeMarkdown(block.zone_state?.all_text || "");
  const heading = /^heading([1-9])$/.exec(type);
  const item = assetFor(block, assets);
  if (item) return renderAsset(item);
  const ref = blockReference(block);
  if (ref) {
    const label = ref.label + (ref.title ? " · " + ref.title : "");
    const note = ref.fallback ? "（原文位置）" : isStream(ref.url) || type === "stream_only" ? "（流媒体，仅保留链接）" :
      ["iframe", "embed", "external_link"].includes(type) ? "（仅保留链接）" : "";
    return link(escapeMarkdown(label), ref.url) + note + (ref.description ? " — " + escapeMarkdown(ref.description) : "");
  }
  if (heading) return "#".repeat(Number(heading[1])) + " " + text;
  if (type === "text" || type === "paragraph") return text;
  if (type === "bullet" || type === "unordered") return text && "- " + text;
  if (type === "ordered") return text && (snapshot?.seq || ops[0]?.attributes?.sequence || 1) + ". " + text;
  if (type === "todo") return text && (snapshot?.done ? "- [x] " : "- [ ] ") + text;
  if (type === "quote") return text && text.split("\n").map((line) => "> " + line).join("\n");
  if (type === "divider") return "---";
  if (type === "code") {
    const raw = ops.map((op) => String(op.insert ?? "")).join("") || block.zone_state?.all_text || "";
    const fence = "`".repeat(Math.max(3, ...(raw.match(/`+/g) || []).map((run) => run.length + 1)));
    return fence + (snapshot?.language || "") + "\n" + raw + "\n" + fence;
  }
  if (type === "table") return renderTable(snapshot?.rows) || text;
  if (text || childrenOf(block).length) return text;
  if (type === "synced_reference") return "（同步块未加载）";
  return isContainer(type) ? "" : "（未支持的内容：" + escapeMarkdown(type || "未知") + "）";
}

export function renderMarkdown(model, assets = new Map()) {
  const parts = [];
  function visit(block) {
    if (block.pending) parts.push("（此处内容未加载完成，请查看原文）");
    const result = renderBlock(block, assets);
    if (result) parts.push(result);
    childrenOf(block).forEach(visit);
  }
  if (model.root?.pending) parts.push("（文档未加载完成，请查看原文）");
  childrenOf(model.root).forEach(visit);
  return parts.length ? parts.join("\n\n") + "\n" : "";
}

function renderTable(rows) {
  if (!Array.isArray(rows)) return "";
  const normalized = rows.map((row) => Array.isArray(row) ? row.map((cell) =>
    escapeMarkdown(cell ?? "").replaceAll("|", "\\|").replaceAll("\n", "<br>")) : []);
  const header = normalized[0];
  if (!header?.length) return "";
  return [header, header.map(() => "---"), ...normalized.slice(1)].map((row) => "| " + row.join(" | ") + " |").join("\n");
}
