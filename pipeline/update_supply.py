"""厚労省「医療用医薬品供給状況」のExcelを取得し、拡張機能用のJSONに変換する。

使い方:
  python pipeline/update_supply.py                 # 厚労省ページから最新Excelを探して取得・変換
  python pipeline/update_supply.py --file x.xlsx   # 手元のExcelを変換（テスト用）

出力: docs/data/supply.json
"""
from __future__ import annotations

import argparse
import datetime as dt
import io
import json
import re
import sys
import unicodedata
import urllib.parse
import urllib.request
from pathlib import Path

import openpyxl

PAGE_URL = (
    "https://www.mhlw.go.jp/stf/seisakunitsuite/bunya/"
    "kenkou_iryou/iryou/kouhatu-iyaku/04_00003.html"
)
OUT_PATH = Path(__file__).resolve().parent.parent / "docs" / "data" / "supply.json"
UA = "Mozilla/5.0 (fusoku-navi; supply status fetcher)"

# 出力キー → 見出しに含まれていればその列とみなすキーワード（上から優先）
COLUMN_KEYWORDS: dict[str, list[str]] = {
    "yj": ["YJコード", "ＹＪコード", "YJ"],
    "name": ["品名", "販売名", "製品名"],
    "ingredient": ["成分名"],
    "standard": ["規格単位", "規格"],
    "maker": ["製造販売業者", "製造販売企業", "会社名"],
    "category": ["製品区分", "後発品", "先発品"],
    "route": ["薬剤区分", "投与経路"],
    "status": ["出荷対応"],
    "volume": ["出荷量の状況", "出荷量"],
    "reason": ["理由"],
    "outlook": ["解消", "見込み", "見通し"],
    "updated": ["更新日", "報告日", "変更日"],
    "is_new": ["今回掲載時の更新有無", "更新有無"],
}


def norm(s: object) -> str:
    """全角・半角や空白の揺れをそろえる。"""
    if s is None:
        return ""
    if isinstance(s, (dt.date, dt.datetime)):
        return s.strftime("%Y-%m-%d")
    text = unicodedata.normalize("NFKC", str(s))
    text = re.sub(r"\s+", " ", text).strip()
    return text


def strip_number(header: str) -> str:
    """「⑪出荷対応の状況」→「出荷対応の状況」"""
    return re.sub(r"^[\d\s.()（）①-⑳]+", "", norm(header))


def status_level(status: str) -> str:
    """出荷対応の状況を3段階に分類（画面の色分け用）。"""
    if "停止" in status:
        return "stopped"
    if "限定" in status:
        return "limited"
    if "通常" in status:
        return "normal"
    return "unknown"


# ---- 薬価基準収載品目リスト（薬価） ------------------------------------
# 年度ごとのページ（例：https://www.mhlw.go.jp/topics/2026/04/tp20260401-01.html）に
# 内用薬(_01)・注射薬(_02)・外用薬(_03)・歯科用薬剤(_04)のExcelが並ぶ。ページ上で最初に出るものが最新。
PRICE_PAGE_TMPL = "https://www.mhlw.go.jp/topics/{y}/04/tp{y}0401-01.html"
PRICE_KINDS = {"01": "内用薬", "02": "注射薬", "03": "外用薬", "04": "歯科用薬剤"}


def find_price_urls() -> list[str]:
    jst = dt.datetime.now(dt.timezone(dt.timedelta(hours=9)))
    fy = jst.year if jst.month >= 4 else jst.year - 1
    for y in (fy, fy - 1):  # 4月の切り替え直後は新年度ページがまだ無いことがある
        page = PRICE_PAGE_TMPL.format(y=y)
        try:
            req = urllib.request.Request(page, headers={"User-Agent": UA})
            html = urllib.request.urlopen(req, timeout=60).read().decode("utf-8", "replace")
        except Exception as e:  # noqa: BLE001
            print(f"price page not available: {page} ({e})")
            continue
        links = [urllib.parse.urljoin(page, h) for h in re.findall(r'href="([^"]+\.xlsx)"', html, flags=re.I)]
        urls = []
        for kind in PRICE_KINDS:
            hit = next((u for u in links if re.search(rf"-01_{kind}\.xlsx$", u)), None)
            if hit:
                urls.append(hit)
        if urls:
            print(f"price page: {page}")
            return urls
    raise RuntimeError("薬価基準収載品目リストのExcelが見つかりません")


def _key(*parts: object) -> str:
    """成分名・規格の突き合わせ用：全角半角・空白をそろえる"""
    return "|".join(re.sub(r"[\s‐‑–—−]", "", norm(p)) for p in parts)


def parse_prices(xlsx: bytes) -> dict[str, dict]:
    """薬価基準のExcel → {薬価基準収載医薬品コード: {"price", "name", "spec", "unified"}}
    spec＝成分名|規格、unified＝品名に「〇〇」（メーカー名）が無い統一名収載の行"""
    wb = openpyxl.load_workbook(io.BytesIO(xlsx), read_only=True, data_only=True)
    out: dict[str, dict] = {}
    for sheet in wb.worksheets:
        rows = list(sheet.iter_rows(values_only=True))
        for i, row in enumerate(rows[:30]):
            heads = [strip_number(c) for c in row]
            code_col = next((j for j, h in enumerate(heads) if "コード" in h), None)
            price_col = next((j for j, h in enumerate(heads) if h == "薬価"), None)
            if price_col is None:
                price_col = next((j for j, h in enumerate(heads) if "薬価" in h and "コード" not in h and "基準" not in h), None)
            name_col = next((j for j, h in enumerate(heads) if "品名" in h), None)
            ing_col = next((j for j, h in enumerate(heads) if "成分名" in h), None)
            std_col = next((j for j, h in enumerate(heads) if h.startswith("規格")), None)
            # 「先発医薬品」「同一剤形・規格の後発医薬品がある先発医薬品」の列（印があれば先発品）
            sen_cols = [j for j, h in enumerate(heads) if h.endswith("先発医薬品")]
            if code_col is None or price_col is None:
                continue
            cell = lambda r, j: r[j] if j is not None and j < len(r) else ""  # noqa: E731
            for r in rows[i + 1 :]:
                code = norm(cell(r, code_col))
                if not re.fullmatch(r"[0-9A-Z]{12}", code):
                    continue
                try:
                    price = float(str(cell(r, price_col)).replace(",", ""))
                except (TypeError, ValueError):
                    continue
                name = norm(cell(r, name_col))
                out[code] = {
                    "price": price, "name": name,
                    "spec": _key(cell(r, ing_col), cell(r, std_col)) if ing_col is not None and std_col is not None else "",
                    "unified": "「" not in name and not any(norm(cell(r, j)) for j in sen_cols),
                }
            break
    return out


def attach_prices(items: list[dict], prices: dict[str, dict]) -> int:
    """薬価を付ける。①YJコード ②品名 ③（後発品のみ）同じ成分名＋規格の統一名収載の行。
    ③で価格帯が複数ある時は price＝最安、price_max＝最高。付いた件数を返す。"""
    by_name = {re.sub(r"\s", "", v["name"]): v["price"] for v in prices.values() if v["name"]}
    by_spec: dict[str, set] = {}
    for v in prices.values():
        if v.get("unified") and v.get("spec"):
            by_spec.setdefault(v["spec"], set()).add(v["price"])
    hit = 0
    for it in items:
        it.pop("price_max", None)
        p = prices.get(it.get("yj", ""))
        price = p["price"] if p else by_name.get(re.sub(r"\s", "", it.get("name", "")))
        if price is None and "後発" in it.get("category", ""):
            tiers = sorted(by_spec.get(_key(it.get("ingredient", ""), it.get("standard", "")), ()))
            if tiers:
                price = tiers[0]
                if len(tiers) > 1:
                    it["price_max"] = tiers[-1]
                it["price_from"] = "統一名"
        if price is not None:
            it["price"] = price
            hit += 1
    return hit


def find_excel_url() -> str:
    req = urllib.request.Request(PAGE_URL, headers={"User-Agent": UA})
    html = urllib.request.urlopen(req, timeout=60).read().decode("utf-8", "replace")
    links = re.findall(r'href="([^"]+\.xlsx)"', html, flags=re.I)
    if not links:
        raise RuntimeError("厚労省ページにExcelのリンクが見つかりません")
    # ページ上で最初に出てくるExcelを最新版とみなす
    return urllib.parse.urljoin(PAGE_URL, links[0])


def download(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    return urllib.request.urlopen(req, timeout=120).read()


def detect_header(rows: list[tuple]) -> tuple[int, dict[str, int]]:
    """先頭30行から見出し行を探し、列番号の対応表を返す。"""
    for i, row in enumerate(rows[:30]):
        headers = [strip_number(c) for c in row]
        if not any("成分名" in h for h in headers):
            continue
        if not any(("品名" in h) or ("販売名" in h) for h in headers):
            continue
        mapping: dict[str, int] = {}
        for key, words in COLUMN_KEYWORDS.items():
            for word in words:
                hit = next(
                    (j for j, h in enumerate(headers) if word in h and j not in mapping.values()),
                    None,
                )
                if hit is not None:
                    mapping[key] = hit
                    break
        return i, mapping
    raise RuntimeError("見出し行（成分名・品名を含む行）が見つかりません")


def convert(xlsx: bytes, source_url: str = "") -> dict:
    wb = openpyxl.load_workbook(io.BytesIO(xlsx), read_only=True, data_only=True)
    # 行数が一番多いシートを本体とみなす
    sheet = max(wb.worksheets, key=lambda ws: ws.max_row or 0)
    rows = list(sheet.iter_rows(values_only=True))
    header_idx, mapping = detect_header(rows)

    items = []
    for row in rows[header_idx + 1 :]:
        rec = {k: norm(row[j]) if j < len(row) else "" for k, j in mapping.items()}
        if not rec.get("name") and not rec.get("ingredient"):
            continue
        rec["is_new"] = bool(rec.get("is_new")) and "new" in rec.get("is_new", "").lower()
        rec["level"] = status_level(rec.get("status", ""))
        rec["status"] = re.sub(r"^\d+", "", rec.get("status", ""))
        items.append(rec)

    return {
        "generated_at": dt.datetime.now(dt.timezone(dt.timedelta(hours=9))).isoformat(timespec="minutes"),
        "source_url": source_url,
        "sheet": sheet.title,
        "columns": {k: strip_number(rows[header_idx][j]) for k, j in mapping.items()},
        "count": len(items),
        "items": items,
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--file", help="手元のExcelを変換する")
    ap.add_argument("--url", help="Excelの直接URL（自動検出がうまくいかない時）")
    ap.add_argument("--price-file", action="append", help="手元の薬価基準Excel（テスト用・複数可）")
    ap.add_argument("--no-price", action="store_true", help="薬価を取り込まない")
    ap.add_argument("--out", default=str(OUT_PATH))
    args = ap.parse_args()

    if args.file:
        data, src = Path(args.file).read_bytes(), Path(args.file).name
    else:
        src = args.url or find_excel_url()
        print(f"download: {src}")
        data = download(src)

    result = convert(data, src)
    out = Path(args.out)

    # 薬価：取れなかった時は前回のファイルの薬価を使い回す（供給状況の更新は止めない）
    if not args.no_price:
        prices: dict[str, dict] = {}
        try:
            if args.price_file:
                for f in args.price_file:
                    prices.update(parse_prices(Path(f).read_bytes()))
            else:
                for u in find_price_urls():
                    print(f"download price: {u}")
                    prices.update(parse_prices(download(u)))
        except Exception as e:  # noqa: BLE001
            print(f"WARNING: 薬価を取得できませんでした: {e}", file=sys.stderr)
        if not prices and out.exists():
            try:
                old = json.loads(out.read_text(encoding="utf-8"))
                prices = {x["yj"]: {"price": x["price"], "name": x.get("name", ""), "spec": "", "unified": False} for x in old.get("items", []) if "price" in x and x.get("yj") and not x.get("price_from")}
                print(f"前回の薬価を使います（{len(prices)}件）")
            except Exception:  # noqa: BLE001
                pass
        n = attach_prices(result["items"], prices)
        result["price_count"] = n
        print(f"prices: {len(prices)} in list, attached to {n}/{result['count']} items")
        if prices and n < result["count"] * 0.5:
            print("WARNING: 薬価が付いた品目が半分未満です。列の判定を確認してください", file=sys.stderr)

    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"wrote {out} ({result['count']} items, columns={list(result['columns'])})")
    missing = {"name", "ingredient", "status"} - set(result["columns"])
    if missing:
        print(f"WARNING: 見つからない列があります: {missing}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
