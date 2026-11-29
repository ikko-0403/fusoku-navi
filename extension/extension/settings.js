// 設定の読み書き（サイドパネルと設定画面で共用）
export const MODES = {
  link: "タブで開くだけ",
  fetch: "裏で読む（完成品のページ向け）",
  tab: "タブで読んで自動で閉じる（組み立て式のページ向け）",
  auto: "自動（裏で読めなければタブで読む）",
};

export const DEFAULTS = {
  supplyUrl: "", // 例: https://<GitHubユーザー名>.github.io/fusoku-navi/data/supply.json
  sources: {
    emons: { label: "e-mons（自店の在庫・発注）", searchUrl: "", mode: "link" },
    estock: { label: "e-STock（近隣薬局の採用薬・不動薬）", searchUrl: "", mode: "link" },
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

// 「https://example.com/search?q={q}」の {q} に検索語を入れる
export function buildUrl(template, q) {
  return template.replaceAll("{q}", encodeURIComponent(q));
}

export function originPattern(url) {
  try {
    const u = new URL(url.replaceAll("{q}", "x"));
    return `${u.protocol}//${u.host}/*`;
  } catch {
    return null;
  }
}
