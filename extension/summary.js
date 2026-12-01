// 情報源を「品目ごとの1行」にまとめ、規格ごとのグループに整理する
// （YJコードが分かればYJで、なければ品名で突き合わせ）
import { normalize } from "./supply.js";

export const OTHER = "厚労省の一覧に無い品目";
export const MARK = { normal: "○", limited: "△", stopped: "×", unknown: "?" };
export const HIGH_PRICE = 5000; // 1単位あたりこの金額以上は赤（小分けしない目安）

function sameDrug(a, b) {
  const x = normalize(a), y = normalize(b);
  return !!x && !!y && (x === y || x.includes(y) || y.includes(x));
}

// 厚労省データの区分 → GE・選（選は長期収載品から。自店採用品はe-monsの表示を優先）
function marksFromCategory(category = "") {
  return { ge: /後発/.test(category), sen: /長期収載/.test(category) };
}

// groups: 厚労省の検索結果 / emons, estock, details: 各サイトの結果（未実行なら undefined）
export function buildSummary(q, groups, emons, estock, details) {
  const rows = [];
  for (const g of groups) {
    const label = `${g.ingredient}　${g.standard}`;
    for (const p of g.products) {
      rows.push({ group: label, yj: p.yj, name: p.name, level: p.level, isHit: p.isHit, price: p.price, priceMax: p.price_max, priceFrom: p.price_from, ...marksFromCategory(p.category) });
    }
  }
  const findRow = (name, yj) =>
    (yj && rows.find((r) => r.yj && r.yj === yj)) ||
    rows.find((r) => normalize(r.name) === normalize(name)) ||
    rows.find((r) => sameDrug(r.name, name));
  const addRow = (name, yj) => {
    const r = { group: OTHER, yj, name, level: null, isHit: true };
    rows.push(r);
    return r;
  };

  const emonsItems = emons?.state === "ok" ? emons.table.items : null;
  if (emonsItems) {
    for (const it of emonsItems) {
      const r = findRow(it.name, it.yj) || addRow(it.name, it.yj);
      r.yj ||= it.yj;
      r.stock = (r.stock ?? 0) + (it.stock ?? 0);
      r.inEmons = true;
      // 自店採用品のGE・選は e-mons の表示を優先（e-mons に印が無ければ厚労省データのまま）
      if (it.ge) r.ge = true;
      if (it.sen) { r.sen = true; r.senFromEmons = true; }
    }
  }

  if (details?.state === "ok") {
    for (const r of rows) {
      if (r.yj && r.yj in details.stocks) r.groupStock = details.stocks[r.yj];
      if (r.yj && details.wholesalers[r.yj]) r.wholesaler = details.wholesalers[r.yj];
    }
  }

  const estockItems = estock?.state === "ok" ? estock.table.items : null;
  if (estockItems) {
    for (const it of estockItems) {
      const r = findRow(it.name || q) || addRow(it.name || q);
      r.stores ||= [];
      if (!r.stores.some((x) => x.store === it.store && x.kind === it.kind))
        r.stores.push({ store: it.store, distance: it.distance, kind: it.kind });
    }
  }
  for (const r of rows) r.stores?.sort((a, b) => (a.distance ?? 999) - (b.distance ?? 999));

  // 列ごとの表示ステータス（読めたか・未対応か）
  const colState = (res, items) =>
    !res || ["unset", "link", "off"].includes(res.state) ? "off"
      : items ? "ok" : res.state === "ok" ? "raw" : res.state;

  return {
    rows,
    adoptionKnown: !!emonsItems, // e-mons が読めた時だけ「自店採用品」で整理する
    emonsState: colState(emons, emonsItems),
    detailState: !details ? "off" : details.state === "ok" ? "ok" : colState(details, null),
    estockState: colState(estock, estockItems),
  };
}

// 規格ごとに整理：自店採用品のある規格を上に（規格の順は厚労省の並びのまま）、
// 各規格の中は採用品だけ見せて、他メーカーは「他メーカー」にまとめる。
export function arrangeGroups(rows, adoptionKnown) {
  const map = new Map();
  for (const r of rows) {
    if (!map.has(r.group)) map.set(r.group, []);
    map.get(r.group).push(r);
  }
  const count = (list) => ({
    normal: list.filter((x) => x.level === "normal").length,
    limited: list.filter((x) => x.level === "limited").length,
    stopped: list.filter((x) => x.level === "stopped").length,
  });
  const out = [...map.entries()].map(([label, list]) => {
    const adopted = adoptionKnown ? list.filter((x) => x.inEmons) : list;
    const others = adoptionKnown ? list.filter((x) => !x.inEmons) : [];
    return {
      label, isOther: label === OTHER, all: list, adopted, others,
      hasAdopted: adoptionKnown && adopted.length > 0,
      counts: count(list), otherCounts: count(others),
      open: !adoptionKnown || adopted.length > 0, // 採用品の無い規格は最初は閉じる
    };
  });
  if (adoptionKnown) {
    // 採用品あり → 採用品なし → 一覧外（一覧外でも採用品があれば上へ）
    const rank = (g) => (g.hasAdopted ? 0 : g.isOther ? 2 : 1);
    out.sort((a, b) => rank(a) - rank(b));
  }
  return out;
}
