// e-mons・e-STock の検索結果を、ログイン済みのブラウザから読み取る
//   link : ボタンでタブを開くだけ
//   fetch: 裏でページを受け取って読む（完成品で届くページ向け・速い）
//   tab  : 裏側でタブを開き、中身が埋まるのを待って読み、自動で閉じる（組み立て式のページ向け）
//   auto : まず fetch、読めなければ tab
import { buildUrl } from "./settings.js";

const TAB_TIMEOUT_MS = 15000;

async function hasPermission(url) {
  return chrome.permissions.contains({ origins: [new URL(url).origin + "/*"] });
}

async function viaFetch(key, url, q) {
  const res = await fetch(url, { credentials: "include" });
  if (!res.ok) return { state: "error", message: `HTTP ${res.status}` };
  const doc = new DOMParser().parseFromString(await res.text(), "text/html");
  return globalThis.__fusokuExtract(doc, q, key, res.url);
}

function waitForLoad(tabId) {
  return new Promise((resolve) => {
    const done = () => { chrome.tabs.onUpdated.removeListener(listener); clearTimeout(timer); resolve(); };
    const listener = (id, info) => { if (id === tabId && info.status === "complete") done(); };
    const timer = setTimeout(done, TAB_TIMEOUT_MS);
    chrome.tabs.onUpdated.addListener(listener);
  });
}

async function viaTab(key, url, q) {
  const tab = await chrome.tabs.create({ url, active: false });
  try {
    await waitForLoad(tab.id);
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["page-parser.js"] });
    // 中身が埋まるまで少しずつ待ちながら読む（最大 TAB_TIMEOUT_MS）
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      args: [q, key, TAB_TIMEOUT_MS],
      func: async (q, key, timeout) => {
        const start = Date.now();
        let r;
        while (Date.now() - start < timeout) {
          r = globalThis.__fusokuExtract(document, q, key, location.href);
          if (r.state !== "empty") return r;
          await new Promise((ok) => setTimeout(ok, 700));
        }
        return r;
      },
    });
    return result || { state: "empty" };
  } finally {
    chrome.tabs.remove(tab.id).catch(() => {});
  }
}

export async function querySite(key, source, q) {
  if (!source.searchUrl) return { state: "unset" };
  const url = buildUrl(source.searchUrl, q);
  const mode = source.mode || "link";
  if (mode === "link") return { state: "link", url };
  if (!(await hasPermission(url))) return { state: "noperm", url };

  try {
    let r;
    if (mode === "fetch") r = await viaFetch(key, url, q);
    else if (mode === "tab") r = await viaTab(key, url, q);
    else {
      r = await viaFetch(key, url, q);
      if (r.state === "empty") r = await viaTab(key, url, q);
    }
    return { ...r, url, mode };
  } catch (e) {
    return { state: "error", url, message: String(e.message || e) };
  }
}
