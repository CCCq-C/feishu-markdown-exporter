import {
  Document,
  ExternalHyperlink,
  HeadingLevel,
  ImageRun,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  UnderlineType,
  WidthType,
} from "docx";
import { assetFor, describeAsset } from "./assets.js";
import { blockReference, childrenOf, inlinePiece, isContainer, isStream, linkOf, wordImageType } from "./model.js";

const WORD_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const headingLevels = [
  HeadingLevel.HEADING_1,
  HeadingLevel.HEADING_2,
  HeadingLevel.HEADING_3,
  HeadingLevel.HEADING_4,
  HeadingLevel.HEADING_5,
  HeadingLevel.HEADING_6,
];

export async function renderWord(documentModel, imageAssets = []) {
  const assetsById = imageAssets instanceof Map ? imageAssets :
    new Map(imageAssets.filter((asset) => asset?.id && asset?.base64).map((asset) => [String(asset.id), asset]));
  const children = renderBlocks(childrenOf(documentModel?.root), assetsById);
  if (documentModel?.root?.pending) children.unshift(new Paragraph("（文档未加载完成，请查看原文）"));
  if (!children.length) throw new Error("没有可导出的正文，请确认文档已加载。");
  const document = new Document({
    creator: "Feishu Markdown Exporter",
    title: String(documentModel?.title ?? "Untitled"),
    sections: [{ children }],
  });
  const blob = await Packer.toBlob(document);
  return new Blob([blob], { type: WORD_MIME });
}

function renderBlocks(blocks, assetsById) {
  return blocks.flatMap((block) => {
    const paragraphs = renderBlock(block, assetsById);
    if (block.pending) paragraphs.unshift(new Paragraph("（此处内容未加载完成，请查看原文）"));
    return paragraphs;
  });
}

function renderBlock(block, assetsById) {
  const type = String(block?.type ?? "");
  const runs = renderInline(block?.zone_state?.content?.ops ?? []);
  const children = renderBlocks(childrenOf(block), assetsById);
  const item = assetFor(block, assetsById);
  if (item) {
    const image = renderImage(item);
    if (image) return [image, ...children];
    const { title, note, url } = describeAsset(item);
    return [linkedParagraph(title, url, note), ...children];
  }
  const ref = blockReference(block);
  if (ref) {
    const title = ref.label + (ref.title ? " · " + ref.title : "");
    const note = ref.fallback ? "原文位置" : isStream(ref.url) || type === "stream_only" ? "流媒体，仅保留链接" :
      ["iframe", "embed", "external_link"].includes(type) ? "仅保留链接" : "";
    return [linkedParagraph(title, ref.url, [note, ref.description].filter(Boolean).join(" · ")), ...children];
  }
  if (!runs.length && block.zone_state?.all_text) runs.push(new TextRun(block.zone_state.all_text));
  const heading = /^heading([1-9])$/.exec(type);

  if (heading) return [new Paragraph({ heading: headingLevels[Math.min(Number(heading[1]), 6) - 1], children: runs }), ...children];
  if (type === "text" || type === "paragraph") return [new Paragraph({ children: runs }), ...children];
  if (type === "bullet" || type === "unordered") return [new Paragraph({ bullet: { level: 0 }, children: runs }), ...children];
  if (type === "ordered") {
    const sequence = block?.snapshot?.seq ?? firstSequence(block) ?? 1;
    return [new Paragraph({ children: [new TextRun(`${sequence}. `), ...runs] }), ...children];
  }
  if (type === "todo") {
    const marker = block?.snapshot?.done ? "☒ " : "☐ ";
    return [new Paragraph({ children: [new TextRun(marker), ...runs] }), ...children];
  }
  if (type === "quote") return [new Paragraph({ indent: { left: 480 }, border: { left: { color: "9CA3AF", size: 12, space: 8, style: "single" } }, children: runs }), ...children];
  if (type === "code") return [new Paragraph({ shading: { fill: "F3F4F6" }, children: [new TextRun({ text: textFromRuns(block?.zone_state?.content?.ops ?? []) || block.zone_state?.all_text || "", font: "Menlo" })] }), ...children];
  if (type === "table") return [...renderTable(block?.snapshot?.rows), ...children];
  if (type === "divider") return [new Paragraph("————————"), ...children];
  if (runs.length) return [new Paragraph({ children: runs }), ...children];
  if (!children.length && type === "synced_reference") return [new Paragraph("（同步块未加载）")];
  if (!children.length && !isContainer(type)) return [new Paragraph("（未支持的内容：" + type + "）")];
  return children;
}

function renderInline(ops) {
  return ops.flatMap((op) => {
    const { text, link, attributes } = inlinePiece(op);
    const run = new TextRun({
      text,
      bold: Boolean(attributes.bold),
      italics: Boolean(attributes.italic),
      strike: Boolean(attributes.strikethrough),
      underline: attributes.underline ? { type: UnderlineType.SINGLE } : undefined,
    });
    return link ? [new ExternalHyperlink({ link, children: [run] })] : [run];
  });
}

function renderTable(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  const normalized = rows.filter((row) => Array.isArray(row) && row.length);
  if (!normalized.length) return [];
  return [new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: normalized.map((row, rowIndex) => new TableRow({
      children: row.map((cell) => new TableCell({
        shading: rowIndex === 0 ? { fill: "E5E7EB" } : undefined,
        children: [new Paragraph({ children: [new TextRun({ text: String(cell ?? ""), bold: rowIndex === 0 })] })],
      })),
    })),
  })];
}

function renderImage(asset) {
  if (asset.kind && asset.kind !== "image") return null;
  const type = wordImageType(asset.mime || asset.mimeType);
  if (!type || (!asset.bytes?.length && !asset.base64)) return null;
  try {
    const name = asset.filename || asset.fileName || asset.name;
    return new Paragraph({
      children: [new ImageRun({
        data: asset.bytes || base64ToBytes(asset.base64),
        type,
        transformation: { width: 600, height: 400 },
        altText: { title: name, description: name, name },
      })],
    });
  } catch {
    return null;
  }
}

function linkedParagraph(title, url, note) {
  const link = linkOf(url);
  const children = [link ? new ExternalHyperlink({
    link, children: [new TextRun({ text: title, color: "0563C1", underline: { type: UnderlineType.SINGLE } })],
  }) : new TextRun(title)];
  if (note) children.push(new TextRun("（" + note + "）"));
  return new Paragraph({ children });
}

function firstSequence(block) {
  return block?.zone_state?.content?.ops?.[0]?.attributes?.sequence;
}

function textFromRuns(ops) {
  return ops.map((op) => String(op?.insert ?? "")).join("");
}

function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}
