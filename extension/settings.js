// 設定の読み書き（サイドパネルと設定画面で共用）
export const MODES = {
  // e-STock用：検索欄に入れてe-STock自身の検索ボタンを押し、結果を読んで閉じる
  link: "タブで開くだけ",
  fetch: "裏で読む（完成品のページ向け）",
  tab: "タブで読んで自動で閉じる（組み立て式のページ向け）",
  auto: "自動（裏で読めなければタブで読む）",
};

export const DEFAULTS = {
  supplyUrl: "", // 例: https://<GitHubユーザー名>.github.io/fusoku-navi/data/supply.json
  sources: {
    emons: {
      label: "e-mons（自店の在庫・卸／系列店の在庫）", searchUrl: "", mode: "link",
      groupUrl: "https://emons.azurewebsites.net/Group/MonthlyInquiry/{yj}", // 系列店の在庫（{yj}＝YJコード）
      groupStore: "伊予レモン薬局",
      orderUrl: "https://emons.azurewebsites.net/Order/OrderingMethodChange/FromDataByYj?yjcode={yj}", // いつもの卸（読むだけ）
      loginUrl: "https://emons.azurewebsites.net/User/Login",
      checkUrl: "https://emons.azurewebsites.net/", // ログイン状態の確認に開くページ
      okMark: "ログイン中|ログアウト|在庫照会|マイメニュー", // ログイン後の画面にだけある文字
    },
    estock: {
      label: "e-STock（近隣薬局の採用薬・不動薬）",
      searchUrl: "https://employee.est-aid.com/estock/top_estock.php", // 検索欄があるページ
      mode: "link",
      excludeStore: "伊予なの花薬局", // 自店は「近隣」から外す
      loginUrl: "https://employee.est-aid.com/login.php",
      checkUrl: "https://employee.est-aid.com/estock/top_estock.php",
      okMark: "specific_search_header|search_name", // 検索欄があればログイン済み
    },
  },
};

export async function loadSettings() {
  const saved = await chrome.storage.sync.get("settings");
  const s = saved.settings || {};
  return {
    ...DEFAULTS,
    ...s,
    sources: {
      emons: { ...DEFAULTS.sources.emons, ...(s.sources?.emons || {}) },
      estock: { ...DEFAULTS.sources.estock, ...(s.sources?.estock || {}) },
    },
  };
}

export async function saveSettings(settings) {
  await chrome.storage.sync.set({ settings });
}

// 「https://example.com/search?q={q}」の {q} に検索語、{yj} にYJコードを入れる。
// URLに Year=2026&Month=11 のような年月があれば、今月（日本時間）に置き換える。
export function buildUrl(template, q, vars = {}) {
  const now = new Date(Date.now() + 9 * 3600e3); // JST
  const year = String(now.getUTCFullYear());
  const month = String(now.getUTCMonth() + 1);
  return template
    .replaceAll("{q}", encodeURIComponent(q ?? ""))
    .replaceAll("{yj}", encodeURIComponent(vars.yj ?? ""))
    .replaceAll("{year}", year)
    .replaceAll("{month}", month)
    .replace(/([?&]Year=)\d{4}/i, `$1${year}`)
    .replace(/([?&]Month=)\d{1,2}/i, `$1${month}`);
}

export function originPattern(url) {
  try {
    const u = new URL(url.replaceAll("{q}", "x"));
    return `${u.protocol}//${u.host}/*`;
  } catch {
    return null;
  }
}
