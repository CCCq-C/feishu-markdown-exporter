import assert from "node:assert/strict";
import { setImmediate as flush } from "node:timers/promises";
import test from "node:test";
import { isSupportedDocumentUrl } from "../src/background.js";
import { downloadFile, readChunks, saveBlob } from "../src/download.js";
import { isNativeUrl } from "../src/model.js";

test("only HTTPS Feishu/Lark Wiki and Docx tabs are supported", () => {
  for (const domain of ["acme.feishu.cn", "acme.larkoffice.com"]) {
    for (const type of ["wiki", "docx"]) assert.ok(isSupportedDocumentUrl("https://" + domain + "/" + type + "/token"));
  }
  for (const url of ["http://acme.feishu.cn/wiki/token", "https://test.feishu.cn/doc/legacy",
    "https://other.com/wiki/id", "https://a.feishu.cn.evil.org/wiki/id", "https://a.feishu.cn@evil.org/wiki/id"]) {
    assert.equal(isSupportedDocumentUrl(url), false);
  }
  assert.ok(isNativeUrl("blob:https://a.feishu.cn/123", "https://a.feishu.cn/wiki/token"));
  assert.equal(isNativeUrl("blob:https://b.feishu.cn/123", "https://a.feishu.cn/wiki/token"), false);
  assert.equal(isNativeUrl("https://evil.net/file?x=.feishu.cn"), false);
});

test("download waits for completion and returns actual renamed file", async () => {
  let n = 0;
  const filename = await downloadFile("http://docs.feishu.cn/a", "clip.mp4", async (method, args) => {
    if (method === "download") return 29;
    assert.equal(args.id, 29);
    return n++ ? { state: "complete", bytesReceived: 9, filename: "clip (1).mp4" } : { state: "in_progress" };
  }, async () => {});
  assert.equal(n, 2);
  assert.equal(filename, "clip (1).mp4");
});

test("missing download state retains Blob until interruption or completion is confirmed", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const result of [null, { state: "interrupted" }, { state: "complete" }]) {
    let url;
    let observed = result;
    const promise = saveBlob(new Blob(["test"]), "test.zip", async (method, args) => {
      if (method === "download") {
        url = args.url;
        assert.equal(await (await fetch(url)).text(), "test");
        return 9;
      }
      return observed;
    }, async () => {});
    if (result?.state === "complete") assert.equal(await promise, "test.zip");
    else if (!result) {
      await assert.rejects(promise, /cancel_timeout/);
      assert.equal(await (await fetch(url)).text(), "test");
      observed = { state: "interrupted" };
      t.mock.timers.tick(1000);
      await flush();
    }
    else await assert.rejects(promise, /download_interrupted/);
    await assert.rejects(fetch(url));
  }
});

test("binary transfer enforces chunk boundaries and rejects truncated responses", async () => {
  const sample = Uint8Array.from([0, 255, 30, 31, 32]);
  assert.deepEqual(await readChunks(5, (offset) => Buffer.from(sample.slice(offset, offset + 2)).toString("base64")), sample);
  await assert.rejects(readChunks(3, () => ""), /expired_or_empty/);
  await assert.rejects(readChunks(2, () => "QUJD"), /expired_or_empty/);
});
