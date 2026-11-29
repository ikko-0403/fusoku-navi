// ページの中から検索結果を読み取る処理（読むだけ。クリックや入力は一切しない）
// サイドパネル（裏で読む方式）と、開いたタブの中（タブで読む方式）の両方で使うため、
// この1ファイルだけで完結させている。
//
// 読み取り結果の形（まとめ表はこの形を前提にしている）
//   e-mons : items: [{ name: "品名", stock: 実在庫(数), order: 発注数(数) }]
//   e-STock: items: [{ name: "品名", store: "薬局名", detail: "その他の情報" }]
(() => {
  function normalize(s) {
    return (s || "")
      .normalize("NFKC")
      .replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60))
      .replace(/\s+/g, "")
      .toLowerCase();
  }
  const text = (el) => (el.textContent || "").replace(/\s+/g, " ").trim();
  const toNumber = (s) => {
    const m = (s || "").normalize("NFKC").replace(/,/g, "").match(/-?\d+(\.\d+)?/);
    return m ? Number(m[0]) : null;
  };

  // 表の見出しからどの列が何かを判定するキーワード（上ほど優先）
  const COLUMN_WORDS = {
    name: ["医薬品名", "薬品名", "品名", "商品名", "製品名"],
    stock: ["実在庫", "在庫数", "現在庫", "在庫"],
    order: ["発注数", "発注残", "注文数", "発注", "注文"],
    store: ["薬局名", "店舗名", "薬局", "店舗", "施設"],
  };
  const SITE_FIELDS = { emons: ["name", "stock", "order"], estock: ["name", "store"] };

  function mapColumns(headers, fields) {
    const used = new Set();
    const map = {};
    for (const f of fields) {
      for (const w of COLUMN_WORDS[f]) {
        const i = headers.findIndex((h, j) => !used.has(j) && normalize(h).includes(normalize(w)));
        if (i >= 0) { map[f] = i; used.add(i); break; }
      }
    }
    return map;
  }

  // 表を探して、見出しが分かれば項目ごとに、分からなければ行をそのまま返す
  function readTables(doc, q, site) {
    const nq = normalize(q);
    for (const table of doc.querySelectorAll("table")) {
      const trs = [...table.querySelectorAll("tr")];
      const cells = (tr) => [...tr.querySelectorAll("th,td")].map(text);
      const bodyTrs = trs.filter((tr) => !tr.querySelector("th") || tr.querySelector("td"));
      const hitTrs = bodyTrs.filter((tr) => normalize(tr.textContent).includes(nq));
      if (!hitTrs.length) continue;

      const headTr = trs.find((tr) => tr.querySelector("th") && !tr.querySelector("td"));
      const headers = headTr ? cells(headTr) : [];
      const rows = hitTrs.slice(0, 30).map(cells);
      const map = mapColumns(headers, SITE_FIELDS[site] || []);

      let items = null;
      if (site === "emons" && map.name != null && (map.stock != null || map.order != null)) {
        items = rows.map((r) => ({
          name: r[map.name] || "",
          stock: map.stock != null ? toNumber(r[map.stock]) : null,
          order: map.order != null ? toNumber(r[map.order]) : null,
        }));
      } else if (site === "estock" && map.store != null) {
        items = rows.map((r) => ({
          name: map.name != null ? r[map.name] : q,
          store: r[map.store] || "",
          detail: r.filter((_, i) => i !== map.name && i !== map.store).join(" / "),
        }));
      }
      return { columns: headers, rows, items, generic: !items };
    }
    return null;
  }

  // ★ サイト専用の読み取り処理。画面の構造が分かったらここに書く（無ければ readTables で推測）。
  //   戻り値: { items: [...上の形...], columns?, rows? } か、読めなければ null
  const SITE_PARSERS = {
    emons: null,
    estock: null,
  };

  function isLoginPage(doc, url) {
    return /login|signin|auth/i.test(url || "") || !!doc.querySelector('input[type="password"]');
  }

  globalThis.__fusokuExtract = function (doc, q, site, url) {
    if (isLoginPage(doc, url)) return { state: "login" };
    const parser = SITE_PARSERS[site] || ((d, qq) => readTables(d, qq, site));
    const table = parser(doc, q);
    return table ? { state: "ok", table } : { state: "empty" };
  };
})();
