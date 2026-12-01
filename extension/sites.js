// e-mons・e-STock をログイン済みのブラウザから読み取る（読むだけ。押すのは e-STock の検索ボタンだけ）
//   link : ボタンでタブを開くだけ
//   fetch: 裏でページを受け取って読む（完成品で届くページ向け・速い）
//   tab  : 裏側でタブを開き、中身が埋まるのを待って読み、自動で閉じる（組み立て式のページ向け）
//   auto : まず fetch、読めなければ tab
import { buildUrl } from "./settings.js";

const TAB_TIMEOUT_MS = 15000;
const FORM_TIMEOUT_MS = 25000;
export const MAX_DETAIL = 15; // 系列店在庫・卸を見に行く最大品目数（自店採用品）

async function hasPermission(url) {
  try { return await chrome.permissions.contains({ origins: [new URL(url).origin + "/*"] }); }
  catch { return false; }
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

// 1ページを設定の読み方で読む
async function readPage(key, url, q, mode, prefer = {}) {
  if (mode === "fetch" || (mode === "auto" && !prefer.tab)) {
    const r = await viaFetch(key, url, q);
    if (mode === "auto" && r.state === "empty") { prefer.tab = true; return viaTab(key, url, q); }
    return r;
  }
  return viaTab(key, url, q);
}

// ---- e-mons 在庫照会 --------------------------------------------------
export async function querySite(key, source, q) {
  if (!source.searchUrl) return { state: "unset" };
  const url = buildUrl(source.searchUrl, q);
  const mode = source.mode || "link";
  if (mode === "link") return { state: "link", url };
  if (!(await hasPermission(url))) return { state: "noperm", url };
  try {
    return { ...(await readPage(key, url, q, mode)), url, mode };
  } catch (e) {
    return { state: "error", url, message: String(e.message || e) };
  }
}

// ---- e-mons 品目ごとの詳細：系列店の在庫（グループ照会）＋いつもの卸（発注方法変更） ----
export async function queryDetails(source, yjList, onProgress) {
  const mode = source.mode || "link";
  if (mode === "link") return { state: "off" };
  const all = [...new Set(yjList)];
  const yjs = all.slice(0, MAX_DETAIL);
  if (!yjs.length) return { state: "empty" };
  const jobs = [];
  if (source.groupUrl && source.groupStore) jobs.push(["emonsGroup", source.groupUrl, source.groupStore]);
  if (source.orderUrl) jobs.push(["emonsOrder", source.orderUrl, ""]);
  if (!jobs.length) return { state: "unset" };
  if (!(await hasPermission(buildUrl(jobs[0][1], "", { yj: yjs[0] })))) return { state: "noperm" };

  const stocks = {}, wholesalers = {};
  const prefer = { tab: mode === "tab" };
  let login = false, errors = 0, done = 0;
  const one = async (yj) => {
    for (const [key, tmpl, q] of jobs) {
      try {
        const r = await readPage(key, buildUrl(tmpl, q, { yj }), q, mode, prefer);
        if (r.state === "login") login = true;
        const it = r.state === "ok" ? r.table.items[0] : null;
        if (it && key === "emonsGroup") stocks[yj] = it.stock;
        if (it && key === "emonsOrder" && it.wholesaler) wholesalers[yj] = it.wholesaler;
      } catch { errors++; }
    }
    onProgress?.(++done, yjs.length);
  };
  await one(yjs[0]); // 1件目で読み方（裏で読む／タブ）が決まる
  if (login) return { state: "login" };
  const rest = yjs.slice(1);
  const width = prefer.tab ? 1 : 3; // タブで読む時は1件ずつ
  for (let i = 0; i < rest.length; i += width) await Promise.all(rest.slice(i, i + width).map(one));
  return {
    state: errors && !Object.keys(stocks).length && !Object.keys(wholesalers).length ? "error" : "ok",
    message: errors ? `${errors}件読めませんでした` : "",
    stocks, wholesalers, store: source.groupStore, checked: yjs.length, truncated: all.length > yjs.length,
  };
}

// ---- e-STock：検索欄に入れて e-STock 自身の検索ボタンを押す ----------------
function fillAndSearch(q) {
  const where = { href: location.href, title: document.title };
  if (document.querySelector('input[type="password"]') || /login/i.test(location.href)) return { r: "login", ...where };
  const input = document.querySelector('#specific_search_header, input[name="search_name[]"]');
  const btn = document.querySelector(".specific_search_btn");
  if (!input) return { r: "noform", ...where };
  input.value = q;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
  if (btn) btn.click(); else input.form?.submit();
  return { r: "ok", ...where };
}

// 裏のタブで検索して結果を読み、閉じる
export async function queryFormSite(key, source, q) {
  if (!source.searchUrl) return { state: "unset" };
  const url = source.searchUrl;
  if ((source.mode || "link") === "link") return { state: "link", url };
  if (!(await hasPermission(url))) return { state: "noperm", url };
  if ([...q].length < 3) return { state: "empty", url, message: "3文字以上で検索してください" };

  const tab = await chrome.tabs.create({ url, active: false });
  const run = (args, func) => chrome.scripting.executeScript({ target: { tabId: tab.id }, args, func }).then((r) => r[0]?.result);
  try {
    await waitForLoad(tab.id);
    const submitted = (await run([q], fillAndSearch)) || { r: "noform", href: "", title: "" };
    if (submitted.r === "login") return { state: "login", url };
    // 検索欄が無い＝検索ページ以外に飛ばされた（ログイン切れの時によくある）→ ログインが要るとみなす
    if (submitted.r !== "ok") {
      return { state: "login", url, message: `検索欄が見つかりません（開いた画面：${submitted.title || submitted.href}）` };
    }
    // 結果ページに切り替わって中身が出るまで、少しずつ待ちながら読む
    const start = Date.now();
    let r = { state: "empty" };
    while (Date.now() - start < FORM_TIMEOUT_MS) {
      await new Promise((ok) => setTimeout(ok, 800));
      try {
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["page-parser.js"] });
        r = await run([q, key], (q, key) => globalThis.__fusokuExtract(document, q, key, location.href));
        if (r && r.state !== "empty") break;
      } catch { /* ページ切り替え中は読めないので待つ */ }
    }
    if (r?.state === "ok" && source.excludeStore) {
      const ex = source.excludeStore;
      r.table.items = r.table.items.filter((x) => !x.store.includes(ex));
      r.table.rows = r.table.items.map((x) => [x.store, x.distance == null ? "" : `${x.distance}km`, x.kind, x.detail]);
    }
    return { ...(r || { state: "empty" }), url, mode: "form" };
  } catch (e) {
    return { state: "error", url, message: String(e.message || e) };
  } finally {
    chrome.tabs.remove(tab.id).catch(() => {});
  }
}

// 表の下のボタン用：e-STock の検索結果（マップの画面）を前面のタブで開く（閉じない）
export async function openFormSearch(source, q) {
  const tab = await chrome.tabs.create({ url: source.searchUrl, active: true });
  if (!(await hasPermission(source.searchUrl)) || [...q].length < 3) return; // 許可が無ければトップを開くだけ
  await waitForLoad(tab.id);
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, args: [q], func: fillAndSearch }).catch(() => {});
}

// ---- ログイン確認 ---------------------------------------------------------
// 「ログイン済み」と言えるのは、ログイン後の画面にしか無い目印（okMark）が見えた時だけ。
// ログイン画面の印が見えたら「要ログイン」、どちらでもなければ「不明」（判断を変えない）。
export async function checkLogin(checkUrl, okMark) {
  if (!checkUrl || !(await hasPermission(checkUrl))) return "unknown";
  try {
    const res = await fetch(checkUrl, { credentials: "include" });
    const html = await res.text();
    if (/login/i.test(res.url) || /type=["']?password/i.test(html) || /location[^;]{0,40}login/i.test(html)) return "login";
    if (okMark && new RegExp(okMark, "i").test(html)) return "ok";
    return "unknown";
  } catch {
    return "unknown";
  }
}
