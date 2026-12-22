(() => {
  // src/popup.js
  var button = document.querySelector("#export");
  var status = document.querySelector("#status");
  var format = document.querySelector("#format");
  var hint = document.querySelector("#hint");
  var defaultHint = hint.textContent;
  format.addEventListener("change", () => {
    hint.textContent = format.value === "word" ? "Word \u5185\u5D4C\u5E38\u89C1\u56FE\u7247\uFF0C\u89C6\u9891\u548C\u9644\u4EF6\u4FDD\u7559\u94FE\u63A5\u3002" : defaultHint;
  });
  var timer;
  async function refresh(type = "status") {
    clearTimeout(timer);
    button.disabled = format.disabled = true;
    try {
      const response = await chrome.runtime.sendMessage({ target: "worker", type, format: format.value });
      if (response?.error) throw new Error(response.error);
      const state = response?.value;
      status.textContent = state?.text || "\u51C6\u5907\u5C31\u7EEA";
      button.disabled = format.disabled = Boolean(state?.running);
      if (state?.running) timer = setTimeout(refresh, 600);
    } catch (error) {
      status.textContent = error.message || "\u5BFC\u51FA\u5931\u8D25\uFF0C\u8BF7\u5237\u65B0\u540E\u91CD\u8BD5\u3002";
      button.disabled = format.disabled = false;
    }
  }
  button.addEventListener("click", () => refresh("start"));
  refresh();
})();
