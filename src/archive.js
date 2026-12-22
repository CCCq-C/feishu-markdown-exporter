import JSZip from "jszip";
import { reasonLabel, sanitizeFilename } from "./assets.js";
import { escapeMarkdown, renderMarkdown } from "./markdown.js";

function report(notices) {
  return "# 导出说明\n\n" + notices.map(({ name, reason, filename }) => {
    const label = escapeMarkdown(String(name).replace(/[\r\n]+/g, " "));
    const detail = filename ? " · " + escapeMarkdown(filename) : "";
    return "- " + label + " — " + reasonLabel(reason) + detail;
  }).join("\n") + "\n";
}

export async function buildArchive(model, { assets, notices }) {
  const markdown = renderMarkdown(model, assets);
  if (!markdown.trim()) throw new Error("没有可导出的正文，请确认文档已加载。");
  const zip = new JSZip();
  const title = sanitizeFilename(model.title);
  const name = title.toLowerCase() === "_export-report" ? title + "-正文" : title;
  const files = zip.folder("assets");
  for (const asset of assets.values()) {
    if (asset.status === "packed") files.file(asset.filename, asset.bytes, { compression: "STORE" });
  }
  zip.file(name + ".md", markdown, { compression: "DEFLATE" });
  if (notices.length) zip.file("_export-report.md", report(notices), { compression: "DEFLATE" });
  // Avoid concatenating all entries into a second full-size Uint8Array.
  return new Promise((resolve, reject) => {
    const parts = [];
    zip.generateInternalStream({ type: "uint8array", streamFiles: true })
      .on("data", (bytes) => parts.push(bytes))
      .on("error", reject)
      .on("end", () => resolve(new Blob(parts, { type: "application/zip" })))
      .resume();
  });
}
