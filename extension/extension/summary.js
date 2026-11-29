// 3つの情報源を「品名ごとの1行」にまとめる
import { normalize } from "./supply.js";

export const OTHER = "厚労省の一覧に無い品目";
export const MARK = { normal: "○", limited: "△", stopped: "×", unknown: "?" };

function sameDrug(a, b) {
  const x = normalize(a), y = normalize(b);
  return !!x && !!y && (x === y || x.includes(y) || y.includes(x));
}

// groups: 厚労省の検索結果 / emons, estock: querySite の結果（未実行なら undefined）
export function buildSummary(q, groups, emons, estock) {
  const rows = [];
  for (const g of groups) {
    const group = `${g.ingredient}　${g.standard}`;
    for (const p of g.products) rows.push({ group, name: p.name, level: p.level, isHit: p.isHit, stock: null, order: null, stores: null });
  }
  const findRow = (name) =>
    rows.find((r) => normalize(r.name) === normalize(name)) || rows.find((r) => sameDrug(r.name, name));
  const addRow = (name) => {
    const r = { group: OTHER, name, level: null, isHit: true, stock: null, order: null, stores: null };
    rows.push(r);
    return r;
  };

  const emonsItems = emons?.state === "ok" ? emons.table.items : null;
  if (emonsItems) {
    for (const it of emonsItems) {
      const r = findRow(it.name) || addRow(it.name);
      r.stock = (r.stock ?? 0) + (it.stock ?? 0);
      r.order = (r.order ?? 0) + (it.order ?? 0);
      r.inEmons = true;
    }
  }

  const estockItems = estock?.state === "ok" ? estock.table.items : null;
  if (estockItems) {
    for (const it of estockItems) {
      const r = findRow(it.name) || addRow(it.name || q);
      (r.stores ||= []).push(it.store);
    }
  }

  // 列ごとの表示ステータス（読めたか・未対応か）
  const colState = (res, items) =>
    !res || res.state === "unset" || res.state === "link" ? "off" : items ? "ok" : res.state === "ok" ? "raw" : res.state;

  return {
    rows, // 規格ごと（厚労省の並び順）→ 最後に一覧外の品目
    emonsState: colState(emons, emonsItems),
    estockState: colState(estock, estockItems),
  };
}
