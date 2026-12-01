import { loadSettings, saveSettings, originPattern, MODES } from "./settings.js";

const $ = (id) => document.getElementById(id);
const KEYS = ["emons", "estock"];

async function main() {
  const s = await loadSettings();
  $("supplyUrl").value = s.supplyUrl;
  for (const key of KEYS) {
    const sel = $(`${key}Mode`);
    for (const [value, label] of Object.entries(MODES)) sel.append(new Option(label, value));
    sel.value = s.sources[key].mode || "link";
    $(`${key}Url`).value = s.sources[key].searchUrl;
  }
  $("emonsGroupUrl").value = s.sources.emons.groupUrl || "";
  $("emonsGroupStore").value = s.sources.emons.groupStore || "";
  $("estockExclude").value = s.sources.estock.excludeStore || "";
  $("emonsOrderUrl").value = s.sources.emons.orderUrl || "";

  // デスクトップのショートカット用の文字（Chrome のアプリモードでこの拡張機能の画面を開く）
  const appUrl = chrome.runtime.getURL("sidepanel.html?app=1");
  $("shortcut").value = `"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --app=${appUrl} --start-maximized`;
  $("copyShortcut").addEventListener("click", async () => {
    await navigator.clipboard.writeText($("shortcut").value);
    $("copyMsg").textContent = "コピーしました";
    setTimeout(() => ($("copyMsg").textContent = ""), 3000);
  });

  $("save").addEventListener("click", async () => {
    $("msg").textContent = "";
    const next = { supplyUrl: $("supplyUrl").value.trim(), sources: {} };
    for (const key of KEYS) {
      next.sources[key] = { ...s.sources[key], searchUrl: $(`${key}Url`).value.trim(), mode: $(`${key}Mode`).value };
    }
    next.sources.emons.groupUrl = $("emonsGroupUrl").value.trim();
    next.sources.emons.groupStore = $("emonsGroupStore").value.trim();
    next.sources.estock.excludeStore = $("estockExclude").value.trim();
    next.sources.emons.orderUrl = $("emonsOrderUrl").value.trim();

    // 読み取りするサイトと、github.io 以外のデータURLにはアクセス許可を求める
    const origins = new Set();
    for (const src of Object.values(next.sources)) {
      if (src.mode !== "link" && src.searchUrl) origins.add(originPattern(src.searchUrl));
      if (src.mode !== "link" && src.groupUrl) origins.add(originPattern(src.groupUrl));
      if (src.mode !== "link" && src.orderUrl) origins.add(originPattern(src.orderUrl));
    }
    if (next.supplyUrl && !/\.github\.io\//.test(next.supplyUrl)) origins.add(originPattern(next.supplyUrl));
    origins.delete(null);

    if (origins.size) {
      const ok = await chrome.permissions.request({ origins: [...origins] });
      if (!ok) {
        $("msg").textContent = "アクセスが許可されなかったため、「タブで開くだけ」で保存しました。";
        for (const src of Object.values(next.sources)) src.mode = "link";
      }
    }
    await saveSettings(next);
    $("msg").textContent ||= "保存しました。";
    setTimeout(() => ($("msg").textContent = ""), 4000);
  });
}

main();
