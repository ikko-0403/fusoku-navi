import { loadSettings, buildUrl } from "./settings.js";
import { loadSupply, searchSupply } from "./supply.js";
import { querySite, queryDetails, queryFormSite, openFormSearch, checkLogin } from "./sites.js";
import { buildSummary, arrangeGroups, MARK, HIGH_PRICE } from "./summary.js";

const $ = (id) => document.getElementById(id);
const LEVEL_LABEL = { normal: "通常出荷", limited: "限定出荷", stopped: "供給停止", unknown: "不明" };
const IS_APP = new URLSearchParams(location.search).has("app");

// 外部データは必ず textContent で入れる（HTMLとして解釈させない）
function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return e;
}
const put = (id, ...nodes) => $(id).replaceChildren(...nodes.filter((n) => n != null && n !== false));
const hint = (t) => el("p", { class: "hint" }, t);
const yen = (v) => `¥${Number(v).toLocaleString("ja-JP", { maximumFractionDigits: 2 })}`;

let settings;
let supply = null;
let lastQuery = "";
let lastView = null;          // 直近のまとめ（開閉した時の描き直し用）
const openState = new Map();  // 規格・他メーカーの開閉状態（検索ごとにリセット）

// ---- 動作ランプ：灰＝オフ/未設定、橙＝作動中、緑＝正常終了、赤＝エラー ----
const LAMP_ORDER = ["supply", "emons", "detail", "estock"];
const lamps = {};
const LAMP_OF = (state) =>
  state === "running" ? "run"
    : ["ok", "empty", "raw"].includes(state) ? "ok"
    : ["login", "noperm", "error"].includes(state) ? "ng"
    : "off";
const LAMP_TEXT = {
  run: "作動中", ok: "正常", ng: "エラー", off: "オフ",
  login: "要ログイン", noperm: "許可なし", error: "エラー", empty: "該当なし", raw: "表を確認",
  unset: "未設定", link: "タブで開くだけ",
};
const storeShort = () => (settings?.sources?.emons?.groupStore || "系列店").replace(/薬局$/, "");
function lampLabel(key) {
  return { supply: "厚労省", emons: "e-mons", detail: `${storeShort()}・卸`, estock: "e-STock" }[key];
}
function setLamp(key, state, detail = "") {
  lamps[key] = { state, detail };
  $("lamps").replaceChildren(...LAMP_ORDER.map((k) => {
    const l = lamps[k] || { state: "off" };
    const cls = LAMP_OF(l.state);
    const tip = [LAMP_TEXT[l.state] || LAMP_TEXT[cls], l.detail].filter(Boolean).join("：");
    return el("span", { class: `lamp ${cls}`, title: tip }, el("i"), lampLabel(k));
  }));
  // ツールバーのアイコンにも全体の状態を出す（作動中＞エラー＞正常）
  const all = Object.values(lamps).map((l) => LAMP_OF(l.state));
  const badge = all.includes("run") ? ["…", "#d98a1f"] : all.includes("ng") ? ["!", "#c0392b"] : all.includes("ok") ? ["✓", "#2e7d4f"] : ["", "#888"];
  chrome.action?.setBadgeText({ text: badge[0] }).catch?.(() => {});
  chrome.action?.setBadgeBackgroundColor({ color: badge[1] }).catch?.(() => {});
  // エラーの時は、そのサイトの詳細を自動で開く
  const card = { supply: "supplyCard", emons: "emonsCard", detail: "emonsCard", estock: "estockCard" }[key];
  if (card && LAMP_OF(state) === "ng") $(card).open = true;
}

// ---- まとめてログイン（ボタンは常に表示。ログインが要る時だけ光る） ---------------
const needLogin = new Set();
function updateLoginButton() {
  const btn = $("loginAll");
  btn.hidden = false;
  btn.classList.toggle("need", needLogin.size > 0);
  btn.textContent = needLogin.size ? `まとめてログイン（${needLogin.size}）` : "ログイン画面を開く";
  btn.title = needLogin.size
    ? `ログインが必要：${[...needLogin].map((k) => ({ emons: "e-mons", estock: "e-STock" }[k])).join("・")}`
    : "e-mons・e-STock のログイン画面をまとめて開きます";
}
async function checkLogins() {
  for (const key of ["emons", "estock"]) {
    const src = settings.sources[key];
    if (!src.searchUrl || src.mode === "link") continue;
    const r = await checkLogin(src.checkUrl, src.okMark);
    if (r === "login") { needLogin.add(key); setLamp(key, "login", "ログインが切れています"); }
    else if (r === "ok") {
      needLogin.delete(key);
      if (!lamps[key] || ["login", "off"].includes(lamps[key].state)) setLamp(key, "ok", "ログイン済み");
    }
    // "unknown" の時は何も変えない
  }
  updateLoginButton();
}
async function loginAll() {
  // ログインが要るサイトが分かっていればそこだけ、分からなければ両方開く
  const keys = needLogin.size ? [...needLogin] : ["emons", "estock"].filter((k) => settings.sources[k].searchUrl);
  let first = true;
  for (const key of keys) {
    const url = settings.sources[key].loginUrl;
    if (url) { await chrome.tabs.create({ url, active: first }); first = false; }
  }
}

// ---- 厚労省データ ---------------------------------------------------------
async function initSupply(force = false) {
  if (!settings.supplyUrl) {
    $("dataInfo").textContent = "供給状況データのURLが未設定です（設定から）";
    setLamp("supply", "unset");
    return;
  }
  setLamp("supply", "running", "データ取得中");
  try {
    supply = await loadSupply(settings.supplyUrl, { force });
    const when = supply.generated_at?.slice(0, 16).replace("T", " ");
    $("dataInfo").textContent = `厚労省データ：${when} 取得・${supply.count}品目`;
    setLamp("supply", "ok", `${when} のデータ`);
  } catch (e) {
    $("dataInfo").textContent = e.message;
    setLamp("supply", "error", e.message);
  }
}

// 厚労省データの「7.-」「エ. -」のような“該当なし”記号は空にし、「A.」「2:」などの頭の記号も外す
function clean(v) {
  const s = (v || "").trim();
  if (!s || /^[0-9A-Za-zア-ン]+[.．:：]?\s*[-－ー]$/.test(s)) return "";
  return s.replace(/^[0-9A-Za-zア-ン]+(プラス)?[.．:：]\s*/, (m) => (m.includes("プラス") ? "↑" : ""));
}

function renderSupply(q) {
  if (!supply) { put("supplyBody", hint("供給状況データが読み込めていません。設定を確認してください。")); return []; }
  const groups = searchSupply(supply, q);
  if (!groups.length) { put("supplyBody", hint(`「${q}」は供給状況の一覧に見つかりませんでした。`)); return []; }
  put("supplyBody", ...groups.map((g) =>
    el("div", { class: "group" },
      el("div", { class: "group-title" }, `${g.ingredient}　${g.standard} `,
        el("small", {}, `通常出荷 ${g.available}/${g.products.length}社`)),
      ...g.products.map((p) =>
        el("div", { class: `prod${p.isHit ? " hit" : ""}` },
          el("span", { class: `badge ${p.level}` }, LEVEL_LABEL[p.level]),
          el("span", { class: "name" }, p.name, p.is_new ? el("span", { class: "new" }, "更新") : null),
          el("span", { class: "detail" },
            [p.maker, clean(p.category), p.price != null && (yen(p.price) + (p.price_max != null ? `〜${yen(p.price_max)}` : "")), clean(p.volume), clean(p.reason) && `理由：${clean(p.reason)}`, clean(p.outlook) && `見込み：${clean(p.outlook)}`, p.updated && `更新：${p.updated}`]
              .filter(Boolean).join("　"))
        ))
    )));
  return groups;
}

// ---- 下の詳細カード（e-mons・e-STock の読み取り結果） ---------------------------
function renderSite(bodyId, r, extra = null) {
  const msg = {
    unset: hint("URLが未設定です（設定から）。"),
    link: hint("読み取りはオフ（「タブで開くだけ」）です。"),
    noperm: el("p", { class: "err" }, "読み取りの許可がありません。設定で保存し直してください。"),
    login: el("p", { class: "err" }, "ログインが必要です。上の「まとめてログイン」からログインして、もう一度調べてください。"),
    empty: hint(r.message || "結果を読み取れませんでした（該当なし、または読み取り処理が未対応）。"),
    error: el("p", { class: "err" }, `エラー：${r.message || ""}`),
  }[r.state];
  if (msg) return put(bodyId, msg, extra);
  const { columns, rows, generic } = r.table;
  put(bodyId,
    generic ? hint("※仮表示（ページ内の表をそのまま表示しています）") : null,
    el("table", {},
      columns?.length ? el("thead", {}, el("tr", {}, columns.map((c) => el("th", {}, c)))) : null,
      el("tbody", {}, rows.map((row) => el("tr", {}, row.map((c) => el("td", {}, c)))))),
    extra);
}

// ---- まとめ表 ---------------------------------------------------------------
function cell(state, okNode) {
  if (state === "ok") return okNode;
  const label = { off: "—", raw: "表を確認", login: "要ログイン", noperm: "許可なし", empty: "見つからず", error: "エラー" }[state] || "—";
  return el("span", { class: "muted" }, label);
}
const num = (v) => (v == null ? el("span", { class: "muted" }, "—") : el("span", { class: v <= 0 ? "zero" : "" }, v.toLocaleString("ja-JP")));

function nameCell(r) {
  return el("td", { class: "name-cell" },
    el("div", { class: "nm" },
      r.inEmons ? el("span", { class: "dot" }, "●") : null,
      r.ge ? el("b", { class: "mk ge" }, "GE") : null,
      r.sen ? el("b", { class: "mk sen", title: r.senFromEmons ? "e-monsの選定療養表示" : "厚労省データの長期収載品" }, "選") : null,
      el("span", {}, r.name)),
    r.price != null ? (() => {
      const top = r.priceMax ?? r.price;
      return el("div", { class: `price${top >= HIGH_PRICE ? " high" : ""}`, title: r.priceFrom === "統一名" ? "薬価基準の統一名収載（成分・規格が同じ後発品）の薬価" : "" },
        yen(r.price), r.priceMax != null ? `〜${yen(r.priceMax)}` : "", top >= HIGH_PRICE ? " 高額" : "");
    })() : null);
}

function itemRow(r, s) {
  return el("tr", { class: `${r.isHit ? "hit" : ""} ${r.inEmons ? "adopted" : ""}` },
    nameCell(r),
    el("td", { class: `mark ${r.level || ""}`, title: r.level ? LEVEL_LABEL[r.level] : "厚労省の一覧に無し" }, r.level ? MARK[r.level] : "—"),
    el("td", { class: "num" }, cell(s.emonsState, num(r.inEmons ? r.stock : null))),
    el("td", { class: "ws" }, cell(s.detailState, r.wholesaler ? el("span", {}, r.wholesaler) : el("span", { class: "muted" }, "—"))),
    el("td", { class: "num" }, cell(s.detailState, num(r.groupStock ?? null))),
    el("td", { class: "near" }, cell(s.estockState, r.stores?.length
      ? el("span", { title: r.stores.map((x) => `${x.store}${x.distance != null ? ` ${x.distance}km` : ""}（${x.kind}）`).join("\n") },
          el("b", {}, `有 ${r.stores.length}`),
          r.stores.some((x) => x.kind === "不動薬") ? el("span", { class: "dead" }, " 不動") : null,
          el("br"),
          el("small", {}, r.stores.slice(0, 2).map((x) => `${x.store.replace(/薬局$/, "")}${x.distance != null ? ` ${x.distance}km` : ""}`).join("、"),
            r.stores.length > 2 ? ` 他${r.stores.length - 2}` : ""))
      : el("span", { class: "muted" }, "無"))));
}

const countText = (c) => [c.normal && `○${c.normal}`, c.limited && `△${c.limited}`, c.stopped && `×${c.stopped}`].filter(Boolean).join(" ");

function renderSummary(q, groups, results = {}) {
  const s = buildSummary(q, groups, results.emons, results.estock, results.details);
  lastView = { q, groups, results };
  if (!s.rows.length) return put("summaryBody", hint(`「${q}」の情報は見つかりませんでした。`));
  const arranged = arrangeGroups(s.rows, s.adoptionKnown);
  const isOpen = (key, def) => (openState.has(key) ? openState.get(key) : def);
  const toggle = (key, def) => () => { openState.set(key, !isOpen(key, def)); renderSummary(lastView.q, lastView.groups, lastView.results); };

  const body = [];
  for (const g of arranged) {
    const gOpen = isOpen(`g:${g.label}`, g.open);
    body.push(el("tr", { class: "group-row", onclick: toggle(`g:${g.label}`, g.open) },
      el("td", { colspan: "6" },
        el("span", { class: "tw" }, gOpen ? "▼" : "▶"), g.label,
        g.isOther ? null : el("small", {}, `　○ ${g.counts.normal}/${g.all.length}社`),
        !g.isOther && (g.counts.limited || g.counts.stopped) ? el("small", { class: "warn" }, `　△${g.counts.limited} ×${g.counts.stopped}`) : null)));
    if (!gOpen) continue;
    for (const r of g.adopted) body.push(itemRow(r, s));
    if (g.others.length) {
      const oKey = `o:${g.label}`;
      const oOpen = isOpen(oKey, false);
      body.push(el("tr", { class: "others-row", onclick: toggle(oKey, false) },
        el("td", { colspan: "6" }, el("span", { class: "tw" }, oOpen ? "▼" : "▶"),
          `${g.hasAdopted ? "他メーカー" : "品目"} ${g.others.length}品　`, el("small", {}, countText(g.otherCounts)))));
      if (oOpen) for (const r of g.others) body.push(itemRow(r, s));
    }
  }

  const d = results.details;
  put("summaryBody",
    el("table", { class: "summary" },
      el("colgroup", {}, ["c-name", "c-mark", "c-num", "c-ws", "c-num", "c-near"].map((c) => el("col", { class: c }))),
      el("thead", {}, el("tr", {}, [["品名", ""], ["出荷", "mark"], ["自店在庫", "num"], ["卸", "ws"], [storeShort(), "num"], ["近隣", "near"]]
        .map(([h, c]) => el("th", { class: c }, h)))),
      el("tbody", {}, body)),
    el("p", { class: "note" }, "※ 他メーカーの「選」は厚労省データの長期収載品を表示（選定療養の対象とずれることがあります）。薬価は1単位あたり、", yen(HIGH_PRICE), "以上は赤。"),
    d?.state === "ok" && d.truncated ? el("p", { class: "note" }, `※ ${storeShort()}の在庫・卸は、自店採用の先頭${d.checked}品目だけ確認しています。`) : null,
    s.emonsState === "raw" || s.estockState === "raw"
      ? hint("「表を確認」：読み取れたけど項目が判別できんかったため、下の詳細に表をそのまま出しています。") : null);
}

// ---- 検索 -------------------------------------------------------------------
async function run(q) {
  q = q.trim();
  if (!q) return;
  lastQuery = q;
  openState.clear();
  $("openEmons").disabled = !settings.sources.emons.searchUrl;
  $("openEstock").disabled = !settings.sources.estock.searchUrl;

  const groups = renderSupply(q);
  if (supply) setLamp("supply", groups.length ? "ok" : "empty", groups.length ? `${groups.length}規格` : "一覧に無し");
  const results = {};
  renderSummary(q, groups, results);

  const emonsJob = (async () => {
    const src = settings.sources.emons;
    setLamp("emons", src.searchUrl && src.mode !== "link" ? "running" : (src.searchUrl ? "link" : "unset"));
    put("emonsBody", hint("確認中…"));
    results.emons = await querySite("emons", src, q);
    const r = results.emons;
    setLamp("emons", r.state === "ok" && !r.table?.items ? "raw" : r.state, r.message || "");
    if (r.state === "ok") needLogin.delete("emons");
    renderSummary(q, groups, results);

    // 自店採用品が分かったら、系列店の在庫といつもの卸を見に行く
    const yjs = r.state === "ok" ? (r.table.items || []).map((x) => x.yj).filter(Boolean) : [];
    const status = el("p", { class: "hint" });
    renderSite("emonsBody", r, status);
    if (!yjs.length) { setLamp("detail", r.state === "ok" ? "empty" : "off"); return; }
    setLamp("detail", "running", "確認中");
    status.textContent = `${src.groupStore || "系列店"}の在庫・いつもの卸を確認中…`;
    results.details = await queryDetails(src, yjs, (done, total) => {
      status.textContent = `${src.groupStore || "系列店"}の在庫・いつもの卸を確認中… ${done}/${total}`;
    });
    const dd = results.details;
    status.textContent = dd.state === "ok" ? `${src.groupStore || "系列店"}の在庫・いつもの卸：${dd.checked}品目を確認しました${dd.message ? `（${dd.message}）` : ""}` : "";
    setLamp("detail", dd.state, dd.state === "ok" ? `${dd.checked}品目を確認` : dd.message || "");
    renderSummary(q, groups, results);
  })();

  const estockJob = (async () => {
    const src = settings.sources.estock;
    setLamp("estock", src.searchUrl && src.mode !== "link" ? "running" : (src.searchUrl ? "link" : "unset"));
    put("estockBody", hint("確認中…（裏でタブを開いて読んでいます）"));
    results.estock = src.searchUrl && !src.searchUrl.includes("{q}")
      ? await queryFormSite("estock", src, q)   // URLに検索語が入らないサイト：検索欄に入れて検索
      : await querySite("estock", src, q);
    const r = results.estock;
    setLamp("estock", r.state === "ok" && !r.table?.items ? "raw" : r.state, r.message || "");
    if (r.state === "ok") needLogin.delete("estock");
    renderSite("estockBody", r);
    renderSummary(q, groups, results);
  })();

  await Promise.all([emonsJob, estockJob]);
  for (const key of ["emons", "estock"]) {
    if (["login", "error"].includes(results[key]?.state)) needLogin.add(key);
  }
  updateLoginButton();
}

// ---- 起動 -------------------------------------------------------------------
async function main() {
  if (IS_APP) { document.body.classList.add("app"); $("openApp").hidden = true; }
  $("ver").textContent = `v${chrome.runtime.getManifest().version}`;
  settings = await loadSettings();
  for (const k of ["emons", "estock"]) {
    const src = settings.sources[k];
    setLamp(k, !src.searchUrl ? "unset" : src.mode === "link" ? "link" : "off");
    renderSite(`${k}Body`, !src.searchUrl ? { state: "unset" } : src.mode === "link" ? { state: "link" }
      : { state: "empty", message: "薬の名前を入れて調べてください。" });
  }
  setLamp("detail", settings.sources.emons.mode !== "link" ? "off" : "unset");
  updateLoginButton();
  await initSupply();
  checkLogins();

  $("search").addEventListener("submit", (e) => { e.preventDefault(); run($("q").value); });
  $("reload").addEventListener("click", async (e) => { e.preventDefault(); await initSupply(true); });
  $("openOptions").addEventListener("click", (e) => { e.preventDefault(); chrome.runtime.openOptionsPage(); });
  $("openApp").addEventListener("click", (e) => {
    e.preventDefault();
    chrome.windows.create({ url: chrome.runtime.getURL("sidepanel.html?app=1"), type: "popup", state: "maximized" });
  });
  $("loginAll").addEventListener("click", loginAll);
  $("openEmons").addEventListener("click", () => {
    const src = settings.sources.emons;
    if (src.searchUrl) chrome.tabs.create({ url: buildUrl(src.searchUrl, lastQuery) });
  });
  $("openEstock").addEventListener("click", () => {
    const src = settings.sources.estock;
    if (src.searchUrl) openFormSearch(src, lastQuery);
  });
  // ログインし終わって戻ってきたら、ログイン状態を確かめ直す
  document.addEventListener("visibilitychange", () => { if (!document.hidden && needLogin.size) checkLogins(); });
  window.addEventListener("focus", () => { if (needLogin.size) checkLogins(); });
  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area === "sync" && changes.settings) { settings = await loadSettings(); await initSupply(true); checkLogins(); }
  });
  // アプリ画面で ?q=〇〇 が付いていたらそのまま検索
  const q0 = new URLSearchParams(location.search).get("q");
  if (q0) { $("q").value = q0; run(q0); }
}

main();
