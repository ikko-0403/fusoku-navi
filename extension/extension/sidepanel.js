import { loadSettings } from "./settings.js";
import { loadSupply, searchSupply } from "./supply.js";
import { querySite } from "./sites.js";
import { buildSummary, MARK, OTHER } from "./summary.js";

const $ = (id) => document.getElementById(id);
const LEVEL_LABEL = { normal: "通常出荷", limited: "限定出荷", stopped: "供給停止", unknown: "不明" };

// 外部データは必ず textContent で入れる（HTMLとして解釈させない）
function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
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
const openTab = (url) => chrome.tabs.create({ url });

let settings;
let supply = null;

async function initSupply(force = false) {
  if (!settings.supplyUrl) {
    $("dataInfo").textContent = "供給状況データのURLが未設定です（設定から）";
    return;
  }
  try {
    supply = await loadSupply(settings.supplyUrl, { force });
    $("dataInfo").textContent = `厚労省データ：${supply.generated_at?.slice(0, 16).replace("T", " ")} 取得・${supply.count}品目`;
  } catch (e) {
    $("dataInfo").textContent = e.message;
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
            [p.maker, clean(p.category), clean(p.volume), clean(p.reason) && `理由：${clean(p.reason)}`, clean(p.outlook) && `見込み：${clean(p.outlook)}`, p.updated && `更新：${p.updated}`]
              .filter(Boolean).join("　"))
        ))
    )));
  return groups;
}

const SHORT = { emons: "e-mons", estock: "e-STock" };

function renderSite(bodyId, key, r) {
  const openBtn = r.url ? el("button", { class: "sub", onclick: () => openTab(r.url) }, `${SHORT[key]}で開く`) : null;
  switch (r.state) {
    case "unset":
      return put(bodyId, hint("検索URLが未設定です（設定から）。"));
    case "link":
      return put(bodyId, el("div", { class: "row" }, openBtn, el("span", { class: "hint" }, r.url ? "読み取りはオフ（タブで開きます）" : "薬の名前を入れて調べてください。")));
    case "noperm":
      return put(bodyId, el("div", { class: "row" }, openBtn, el("span", { class: "err" }, "読み取りの許可がありません。設定で保存し直してください。")));
    case "login":
      return put(bodyId, el("div", { class: "row" }, openBtn, el("span", { class: "err" }, "ログインが必要です。開いてログインしてから、もう一度調べてください。")));
    case "empty":
      return put(bodyId, el("div", { class: "row" }, openBtn, el("span", { class: "hint" }, "結果を読み取れませんでした（該当なし、または読み取り処理が未対応）。")));
    case "error":
      return put(bodyId, el("div", { class: "row" }, openBtn, el("span", { class: "err" }, `エラー：${r.message}`)));
    case "ok": {
      const { columns, rows, generic } = r.table;
      return put(bodyId,
        generic ? hint("※仮表示（ページ内の表をそのまま表示しています）") : null,
        el("table", {},
          columns?.length ? el("thead", {}, el("tr", {}, columns.map((c) => el("th", {}, c)))) : null,
          el("tbody", {}, rows.map((row) => el("tr", {}, row.map((c) => el("td", {}, c)))))),
        el("div", { class: "row", style: "margin-top:6px" }, openBtn));
    }
  }
}

function cell(state, okNode) {
  if (state === "ok") return okNode;
  const label = { off: "—", raw: "表を確認", login: "要ログイン", noperm: "許可なし", empty: "見つからず", error: "エラー" }[state] || "—";
  return el("span", { class: "muted" }, label);
}

function renderSummary(q, groups, emons, estock) {
  const { rows, emonsState, estockState } = buildSummary(q, groups, emons, estock);
  if (!rows.length) return put("summaryBody", hint(`「${q}」の情報は見つかりませんでした。`));
  const num = (v) => (v == null ? el("span", { class: "muted" }, "—") : el("span", { class: v === 0 ? "zero" : "" }, String(v)));
  put("summaryBody",
    el("table", { class: "summary" },
      el("thead", {}, el("tr", {}, ["品名", "出荷", "自店在庫", "発注", "近隣"].map((h) => el("th", {}, h)))),
      el("tbody", {}, rows.flatMap((r, i) => {
        const out = [];
        if (i === 0 || rows[i - 1].group !== r.group) {
          const inGroup = rows.filter((x) => x.group === r.group);
          const ok = inGroup.filter((x) => x.level === "normal").length;
          out.push(el("tr", { class: "group-row" },
            el("td", { colspan: "5" }, r.group,
              r.group === OTHER ? null : el("small", {}, `　○ ${ok}/${inGroup.length}社`))));
        }
        out.push(el("tr", { class: r.isHit ? "hit" : "" },
          el("td", {}, r.name),
          el("td", { class: `mark ${r.level || ""}`, title: r.level ? "" : "厚労省の一覧に無し" }, r.level ? MARK[r.level] : "—"),
          el("td", { class: "num" }, cell(emonsState, r.inEmons ? num(r.stock) : num(null))),
          el("td", { class: "num" }, cell(emonsState, r.inEmons ? num(r.order) : num(null))),
          el("td", {}, cell(estockState, r.stores?.length
            ? el("span", {}, el("b", {}, `有（${r.stores.length}件）`), el("br"), el("small", {}, r.stores.join("、")))
            : el("span", { class: "muted" }, "無")))));
        return out;
      }))),
    emonsState === "raw" || estockState === "raw"
      ? hint("「表を確認」：読み取れたけど項目が判別できんかったため、下の各カードに表をそのまま出しています。")
      : null);
}

async function run(q) {
  q = q.trim();
  if (!q) return;
  const groups = renderSupply(q);
  const results = {};
  renderSummary(q, groups);
  const jobs = [["emons", "emonsBody"], ["estock", "estockBody"]].map(async ([key, bodyId]) => {
    const src = settings.sources[key];
    put(bodyId, hint(src.mode === "tab" || src.mode === "auto" ? "確認中…（裏でタブを開いて読んでいます）" : "確認中…"));
    results[key] = await querySite(key, src, q);
    renderSite(bodyId, key, results[key]);
    renderSummary(q, groups, results.emons, results.estock);
  });
  await Promise.all(jobs);
}

async function main() {
  settings = await loadSettings();
  for (const key of ["emons", "estock"]) renderSite(`${key}Body`, key, { state: settings.sources[key].searchUrl ? "link" : "unset" });
  await initSupply();

  $("search").addEventListener("submit", (e) => { e.preventDefault(); run($("q").value); });
  $("reload").addEventListener("click", async (e) => { e.preventDefault(); await initSupply(true); });
  $("openOptions").addEventListener("click", (e) => { e.preventDefault(); chrome.runtime.openOptionsPage(); });
  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area === "sync" && changes.settings) { settings = await loadSettings(); await initSupply(true); }
  });
}

main();
