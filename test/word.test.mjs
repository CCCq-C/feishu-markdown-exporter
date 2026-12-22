import assert from "node:assert/strict";
import JSZip from "jszip";
import test from "node:test";
import { renderWord } from "../src/word.js";

const textBlock = (type, text, attributes = {}) => ({
  type,
  zone_state: { content: { ops: [{ insert: text, attributes }] } },
  children: [],
});

test("renders a readable document into a valid Word package", async () => {
  const blob = await renderWord({
    title: "Word export",
    root: {
      type: "page",
      children: [
        textBlock("heading1", "Getting started"),
        textBlock("text", "Use Markdown", { bold: true }),
        { type: "table", snapshot: { rows: [["Name", "Value"], ["Answer", "42"]] }, children: [] },
      ],
    },
  });

  assert.equal(blob.type, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  assert.ok(blob.size > 500);

  const zip = await JSZip.loadAsync(await blob.arrayBuffer(), { checkCRC32: true });
  const xml = await zip.file("word/document.xml").async("text");
  assert.ok(zip.file("[Content_Types].xml"));
  assert.ok(zip.file("_rels/.rels"));
  assert.match(xml, /Getting started/);
  assert.match(xml, /Use Markdown/);
  assert.match(xml, /Answer/);
});

test("embeds a readable PNG image into the Word package", async () => {
  const blob = await renderWord({
    title: "Image export",
    root: {
      type: "page",
      children: [{ id: "cover", type: "image", snapshot: { image: { name: "cover.png" } }, children: [] }],
    },
  }, [{
    id: "cover",
    fileName: "cover.png",
    mimeType: "image/png",
    base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLx4QAAAABJRU5ErkJggg==",
  }]);

  const zip = await JSZip.loadAsync(await blob.arrayBuffer(), { checkCRC32: true });
  assert.equal(zip.file(/^word\/media\/.*\.png$/).length, 1);
});
