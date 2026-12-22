const button = document.querySelector("#export");
const status = document.querySelector("#status");
const format = document.querySelector("#format");
const hint = document.querySelector("#hint");
const defaultHint = hint.textContent;
format.addEventListener("change", () => {
  hint.textContent = format.value === "word" ? "Word 内嵌常见图片，视频和附件保留链接。" : defaultHint;
});

let timer;
async function refresh(type = "status") {
  clearTimeout(timer);
  button.disabled = format.disabled = true;
  try {
    const response = await chrome.runtime.sendMessage({ target: "worker", type, format: format.value });
    if (response?.error) throw new Error(response.error);
    const state = response?.value;
    status.textContent = state?.text || "准备就绪";
    button.disabled = format.disabled = Boolean(state?.running);
    if (state?.running) timer = setTimeout(refresh, 600);
  } catch (error) {
    status.textContent = error.message || "导出失败，请刷新后重试。";
    button.disabled = format.disabled = false;
  }
}

button.addEventListener("click", () => refresh("start"));
refresh();
