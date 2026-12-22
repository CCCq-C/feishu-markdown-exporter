// The offscreen page owns the job. Each short RPC can wake a fresh MV3 worker.
// Checking the ID also catches downloads that finish before the first observation.
export async function downloadFile(url, filename, rpc, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))) {
  const id = await rpc("download", { url, filename });
  if (!Number.isInteger(id)) throw new Error("download_failed");
  for (let round = 0; ; round++) {
    const result = await rpc("search", { id });
    if (!result || result.state === "interrupted") throw new Error("download_interrupted");
    if (result.state === "complete") {
      if (/^text\/html/i.test(result.mime)) throw new Error("expired_or_empty");
      return result.filename || filename;
    }
    await wait(Math.min(250 + round * 100, 2000));
  }
}

export async function saveBlob(blob, filename, rpc) {
  if (!blob?.size) throw new Error("没有可保存的内容。");
  const url = URL.createObjectURL(blob);
  try {
    return await downloadFile(url, filename, rpc);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function readChunks(size, chunk) {
  const result = new Uint8Array(size);
  for (let offset = 0; offset < size;) {
    const encoded = await chunk(offset);
    if (!encoded || encoded.length > 1024 * 1024) throw new Error("expired_or_empty");
    const data = atob(encoded);
    if (!data.length || offset + data.length > size) throw new Error("expired_or_empty");
    for (let i = 0; i < data.length; i++) result[offset++] = data.charCodeAt(i);
  }
  return result;
}
