// 厚労省の供給状況データ（GitHub Pages上のJSON）を取得・検索する
const CACHE_KEY = "supplyCache";
const CACHE_HOURS = 6;

// 全角半角・ひらがなカタカナ・空白の揺れをそろえる
export function normalize(s) {
  return (s || "")
    .normalize("NFKC")
    .replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60))
    .replace(/\s+/g, "")
    .toLowerCase();
}

export async function loadSupply(url, { force = false } = {}) {
  const { [CACHE_KEY]: cache } = await chrome.storage.local.get(CACHE_KEY);
  const fresh = cache && cache.url === url && Date.now() - cache.fetchedAt < CACHE_HOURS * 3600e3;
  if (fresh && !force) return cache.data;

  const res = await fetch(url, { cache: "no-cache" });
  if (!res.ok) throw new Error(`供給状況データを取得できません（${res.status}）`);
  const data = await res.json();
  for (const it of data.items) {
    it._key = normalize(`${it.name} ${it.ingredient} ${it.yj}`);
    it._group = normalize(`${it.ingredient}|${it.standard}`);
  }
  await chrome.storage.local.set({ [CACHE_KEY]: { url, fetchedAt: Date.now(), data } });
  return data;
}

// 検索語に当たった品目と、同じ成分・規格の他社品をまとめて返す
export function searchSupply(data, query, maxGroups = 8) {
  const q = normalize(query);
  if (!q) return [];
  const hits = data.items.filter((it) => (it._key || normalize(`${it.name} ${it.ingredient} ${it.yj}`)).includes(q));

  const groups = new Map();
  for (const h of hits) {
    const g = h._group || normalize(`${h.ingredient}|${h.standard}`);
    if (!groups.has(g)) groups.set(g, { ingredient: h.ingredient, standard: h.standard, hitNames: new Set() });
    groups.get(g).hitNames.add(h.name);
  }

  const order = { normal: 0, limited: 1, stopped: 2, unknown: 3 };
  return [...groups.entries()].slice(0, maxGroups).map(([g, info]) => {
    const products = data.items
      .filter((it) => (it._group || normalize(`${it.ingredient}|${it.standard}`)) === g)
      .map((it) => ({ ...it, isHit: info.hitNames.has(it.name) }))
      .sort((a, b) => (b.isHit - a.isHit) || (order[a.level] - order[b.level]));
    const available = products.filter((p) => p.level === "normal").length;
    return { ingredient: info.ingredient, standard: info.standard, products, available };
  });
}
