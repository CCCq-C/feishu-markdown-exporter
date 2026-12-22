// The offscreen page owns the job. Each short RPC can wake a fresh MV3 worker.
// Checking the ID also catches downloads that finish before the first observation.
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const STALL_MS = 120000;
const SEARCH_RETRIES = 3;

// A dropped worker reply must not hold the only export slot indefinitely.
async function query(rpc, type, id) {
  let timeout;
  try {
    return await Promise.race([
      rpc(type, { id }),
      new Promise((resolve) => { timeout = setTimeout(() => resolve(null), 5000); }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

function terminal(item) {
  return ["complete", "interrupted", "cancelled", "canceled"].includes(item?.state);
}

async function cancelAndSettle(id, rpc, wait, reason) {
  // Cancellation can race completion. Keep the URL alive until confirmed or
  // until the bounded cancellation grace period expires.
  await query(rpc, "cancel", id);
  for (let attempt = 0; attempt < 5; attempt++) {
    const result = await query(rpc, "search", id);
    if (result?.state === "complete") return result;
    if (terminal(result)) throw new Error(reason);
    await wait(1000);
  }
  throw new Error("cancel_timeout");
}

async function track(id, rpc, wait, onProgress) {
  let failures = 0, highWater = -1, idle = 0, lastProgress = Date.now();
  for (let round = 0; ; round++) {
    const item = await query(rpc, "search", id);
    if (terminal(item)) return item;
    if (!item) {
      if (++failures > SEARCH_RETRIES) return cancelAndSettle(id, rpc, wait, "download_unavailable");
    } else {
      failures = 0;
      if (item.bytesReceived > highWater) {
        highWater = item.bytesReceived;
        lastProgress = Date.now();
        idle = 0;
      }
      // A failing UI update cannot be allowed to dispose an in-use Blob.
      try { onProgress?.(item); } catch { /* Continue monitoring the download. */ }
    }
    if (Math.max(idle, Date.now() - lastProgress) >= STALL_MS) {
      return cancelAndSettle(id, rpc, wait, item?.paused ? "download_paused" : "download_stalled");
    }
    const delay = Math.min(250 + round * 100, 2000);
    await wait(delay);
    idle += delay;
  }
}

export async function downloadFile(url, filename, rpc, wait = sleep, onProgress) {
  const id = await rpc("download", { url, filename });
  if (!Number.isInteger(id)) throw new Error("download_failed");
  const result = await track(id, rpc, wait, onProgress);
  if (result.state !== "complete") {
    const cancelled = result.error === "USER_CANCELED" || result.state.startsWith("cancel");
    throw new Error(cancelled ? "download_cancelled" : "download_interrupted");
  }
  if (!url.startsWith("blob:")) {
    const { bytesReceived, fileSize, mime } = result;
    if (!(bytesReceived > 0 || fileSize > 0) || bytesReceived === 0 || fileSize === 0) throw new Error("empty_download");
    const type = (mime || "").split(";")[0].trim().toLowerCase();
    if (/^(?:text\/(?:html|json)|application\/(?:xhtml\+xml|(?:[^/]+\+)?json))$/.test(type) ||
      (/\.(mp4|webm|mov|avi|mkv|m4v)$/i.test(filename) && type.startsWith("text/"))) {
      throw new Error("invalid_download");
    }
  }
  return result.filename || filename;
}

export async function saveBlob(blob, filename, rpc, wait, onProgress) {
  if (!blob?.size) throw new Error("没有可保存的内容。");
  const url = URL.createObjectURL(blob);
  try {
    return await downloadFile(url, filename, rpc, wait, onProgress);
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
