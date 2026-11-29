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
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"wrote {out} ({result['count']} items, columns={list(result['columns'])})")
    missing = {"name", "ingredient", "status"} - set(result["columns"])
    if missing:
        print(f"WARNING: 見つからない列があります: {missing}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
