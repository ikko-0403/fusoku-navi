// ページの中から検索結果を読み取る処理（読むだけ。クリックや入力は一切しない）
// サイドパネル（裏で読む方式）と、開いたタブの中（タブで読む方式）の両方で使うため、
// この1ファイルだけで完結させている。
//
// 読み取り結果の形（まとめ表はこの形を前提にしている）
//   e-mons     : items: [{ yj, name, stock: 在庫数, ge, sen }]
//   e-monsグループ: items: [{ store: 店舗名, stock: 現在在庫 }]
//   e-mons発注方法: items: [{ wholesaler: いつもの卸 }]
//   e-STock    : items: [{ name: 品名, store: 薬局名, distance: km, kind: 採用薬/不動薬 }]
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

  // ---- e-mons 専用 ----------------------------------------------------
  const YJ_RE = /\b\d{7}[A-Z0-9]\d{3}[0-9A-Z]\b/;
  const NUM_RE = /^-?[\d,]+(\.\d+)?$/;

  // 要素の中の文字（入力欄の値も含む）を、画面の並び順でばらばらに取り出す
  function tokens(el) {
    const out = [];
    const walk = (node) => {
      for (const n of node.childNodes || []) {
        if (n.nodeType === 3) {
          const t = (n.textContent || "").normalize("NFKC").replace(/\s+/g, " ").trim();
          if (t) out.push(t);
        } else if (n.nodeType === 1) {
          if (n.tagName === "INPUT") { const v = (n.value || "").normalize("NFKC").trim(); if (v) out.push(v); }
          else if (!["SCRIPT", "STYLE"].includes(n.tagName)) walk(n);
        }
      }
    };
    walk(el);
    return out;
  }
  const num = (t) => Number(t.replace(/,/g, ""));

  // 在庫照会（Stock/Inquiry）：1品目＝YJコードのある行＋続きの行。
  // 数字は「…調整・未入荷・在庫数」の順で最後に並ぶので、最後＝在庫数、その前＝未入荷。
  function parseEmonsStock(doc) {
    const trs = [...doc.querySelectorAll("tr")];
    const items = [];
    for (let i = 0; i < trs.length; i++) {
      const head = tokens(trs[i]);
      const yjTok = head.find((t) => YJ_RE.test(t));
      if (!yjTok) continue;
      const block = [trs[i]];
      while (trs[i + 1] && !tokens(trs[i + 1]).some((t) => YJ_RE.test(t))) block.push(trs[++i]);
      const toks = block.flatMap(tokens);
      const yj = yjTok.match(YJ_RE)[0];
      const yjAt = toks.findIndex((t) => YJ_RE.test(t));
      const rest = yjTok.replace(YJ_RE, "").trim();
      const name = rest || toks.slice(yjAt + 1).find((t) => !NUM_RE.test(t) && t.length > 1) || "";
      const nums = toks.filter((t) => NUM_RE.test(t)).map(num);
      if (nums.length < 2) continue;
      const flag = (re) => toks.some((t) => re.test(t));
      items.push({
        yj, name, stock: nums[nums.length - 1],
        ge: flag(/^GE$/i) || undefined,
        sen: flag(/^(選|選定)$/) || undefined,
      });
    }
    if (!items.length) return null;
    return {
      items,
      columns: ["YJコード", "品名", "在庫数", "区分"],
      rows: items.map((x) => [x.yj, x.name, String(x.stock), [x.ge && "GE", x.sen && "選"].filter(Boolean).join(" ")]),
    };
  }

  // グループ照会（Group/MonthlyInquiry/{YJ}）：店舗名の行の「現在在庫」を読む。q＝店舗名
  function parseEmonsGroup(doc, storeName) {
    const trs = [...doc.querySelectorAll("tr")];
    if (!trs.length) return null;
    const headTr = trs.find((tr) => tokens(tr).some((t) => t.includes("現在在庫")));
    const want = normalize(storeName);
    const row = trs.find((tr) => tr !== headTr && normalize(tokens(tr)[0] || "") === want)
      || trs.find((tr) => tr !== headTr && normalize(tr.textContent).includes(want));
    if (!headTr) return null; // まだ表ができていない
    if (!row) return { items: [], columns: [], rows: [], notFound: true };
    // 見出しの「現在在庫」が何列目か → 同じ列のセルを読む。だめなら行の最初の数字
    const headCells = [...headTr.querySelectorAll("th,td")];
    const col = headCells.findIndex((c) => normalize(c.textContent).includes("現在在庫"));
    const cells = [...row.querySelectorAll("th,td")];
    let val = col >= 0 && cells[col] ? tokens(cells[col]).find((t) => NUM_RE.test(t)) : null;
    if (val == null) val = tokens(row).find((t) => NUM_RE.test(t));
    const stock = val == null ? null : num(val);
    return { items: [{ store: storeName, stock }], columns: ["店舗", "現在在庫"], rows: [[storeName, String(stock)]] };
  }

  // ---- e-STock 専用 ---------------------------------------------------
  // 検索結果は薬局ごとのカード：［営業中］［番号］薬局名 距離km ／ 採用薬（更新日…）☐品名, 包装… ／ 発注書作成 ／ 薬局情報 住所 電話
  const KM_RE = /^(\d+(?:\.\d+)?)\s*km$/i;
  const STORE_RE = /(薬局|薬店|ファーマシー|調剤|ドラッグ|pharmacy)/i;
  function parseEstock(doc, q) {
    if (!/kowake_search|search/i.test(doc.location?.href || "") && !doc.body?.textContent?.includes("検索結果")) return null;
    const nq = normalize(q);
    // 「発注書作成」を含む一番小さい箱を、薬局1件分のカードとみなす
    const all = [...doc.querySelectorAll("div,li,section,article,td")];
    const isCard = (el) => {
      const t = el.textContent || "";
      return t.includes("発注書作成") && (t.match(/発注書作成/g) || []).length <= 2 && STORE_RE.test(t);
    };
    let cards = all.filter(isCard);
    cards = cards.filter((c) => !cards.some((o) => o !== c && c.contains(o)));
    if (!cards.length) return doc.body?.textContent?.includes("検索結果") ? { items: [], columns: [], rows: [] } : null;

    const items = [];
    for (const card of cards) {
      const toks = tokens(card);
      const store = toks.find((t) => STORE_RE.test(t) && !/薬局情報|情報|検索/.test(t) && t.length <= 30) || "";
      const kmTok = toks.find((t) => KM_RE.test(t));
      const distance = kmTok ? Number(kmTok.match(KM_RE)[1]) : null;
      const open = toks.find((t) => /営業中|営業時間外|休業/.test(t)) || "";
      let kind = "採用薬";
      for (const t of toks) {
        if (/^不動薬/.test(t)) kind = "不動薬";
        else if (/^採用薬/.test(t)) kind = "採用薬";
        if (nq && normalize(t).includes(nq) && t !== store) {
          const name = t.split(/[,，]/)[0].trim();
          items.push({ name, store, distance, kind, open, detail: t });
        }
      }
    }
    items.sort((a, b) => (a.distance ?? 999) - (b.distance ?? 999));
    return {
      items,
      columns: ["薬局", "距離", "区分", "品名"],
      rows: items.map((x) => [x.store, x.distance == null ? "" : `${x.distance}km`, x.kind, x.detail]),
    };
  }

  // 発注方法変更（Order/OrderingMethodChange/FromDataByYj?yjcode=…）：「変更前」の仕入先を読む（読むだけ）
  function shortCompany(name) {
    return (name || "").normalize("NFKC")
      .replace(/株式会社|有限会社|合同会社|\(株\)|\(有\)|㈱|㈲/g, "")
      .replace(/\s+/g, "").trim();
  }
  function parseEmonsOrder(doc) {
    const root = doc.body || doc;
    const toks = tokens(root);
    if (!toks.some((t) => t.includes("仕入先"))) return null; // まだ画面ができていない
    const before = toks.findIndex((t) => t.startsWith("変更前"));
    const from = before >= 0 ? before : 0;
    const label = toks.findIndex((t, i) => i > from && t.startsWith("仕入先"));
    let value = "";
    if (label >= 0) {
      value = toks.slice(label + 1, label + 4).find((t) => !NUM_RE.test(t) && !/^(定時発注|する|しない|備考)$/.test(t)) || "";
    }
    if (!value) value = toks.find((t) => /株式会社|\(株\)|㈱/.test(t)) || "";
    const wholesaler = shortCompany(value);
    return { items: [{ wholesaler }], columns: ["いつもの卸"], rows: [[wholesaler]] };
  }

  // ★ サイト専用の読み取り処理（無ければ readTables で推測）。
  //   戻り値: { items: [...上の形...], columns?, rows? } か、読めなければ null
  const SITE_PARSERS = {
    emons: (doc) => parseEmonsStock(doc),
    emonsGroup: (doc, storeName) => parseEmonsGroup(doc, storeName),
    emonsOrder: (doc) => parseEmonsOrder(doc),
    estock: (doc, q) => parseEstock(doc, q),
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
