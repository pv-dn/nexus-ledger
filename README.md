# 入出荷台帳

プゥル・ヴー向けの入出荷台帳アプリ（タブレット入力）。

**正本:** `index.html`

## 伝票アプリについて

**プゥルヴー伝票は変更しません。** 今までどおり単独で使えます。

台帳アプリは伝票の客先・品目データを**読むだけ**です。伝票への数量は「伝票入力メモ」画面を見ながら、伝票アプリへ手入力します。

## 日常の使い方

1. 台帳アプリを開く（運用開始まではログイン不要。開始後は**パスワードのみ**・伝票と同じ）
2. 客先を選ぶ → 品目一覧が出る
3. 入/出をタップ → 右のテンキーで数字入力
4. **完了して保存**
5. 納品伝票が必要なとき → **伝票入力メモ** で「出」を確認し、**伝票アプリ**で発行

詳しい操作説明は **[使い方ガイド（guide.html）](./guide.html)** を参照（画面スクショ付き・印刷／PDF可）。アプリ画面の「ガイド」からも開けます。

## 起動

- 本番（門番）: https://nexus-apps.nexus-office.workers.dev/ledger/
- ガイド（印刷用）: https://nexus-apps.nexus-office.workers.dev/ledger/guide.html
- 旧GitHub Pages: https://pv-dn.github.io/nexus-ledger/（運用では使わない）
- 開発: `index.html`（localhost では試用モード）

## Cursor

`Apps\Cursor用\workspaces\入出荷台帳.code-workspace`

詳細は `PROJECT.md`。
