# 入出荷台帳（nexus-ledger）

| 項目 | 内容 |
|------|------|
| **ID** | `nexus-ledger` |
| **呼び名** | 入出荷台帳 |
| **フォルダ** | `C:\Users\e--yo\Apps\入出荷台帳` |
| **会社** | 株式会社プゥル・ヴー（ホワイト事業部） |

## 概要

手書きの入出荷管理表をタブレット入力に置き換えるアプリ。客先・品目は **プゥルヴー伝票** の Firestore マスタから**読み取りのみ**。

## 重要：伝票アプリは変更しない

| 方針 | 内容 |
|------|------|
| **プゥルヴー伝票** | **コード・画面は触らない**。今までどおり単独で運用 |
| **連携** | 台帳は伝票の `customers` / `prices` を読むだけ |
| **伝票への渡し方** | 台帳の「伝票入力メモ」で「出」の数量を表示 → 担当者が伝票アプリへ手入力 |
| **Firestore** | 台帳データは `pvdata/ledgers` のみ新規書き込み（伝票の既存キーは変更しない） |

将来、伝票へ自動連携する場合も**伝票側に任意機能を足す**形にし、既存の発行フローは残す。

## 技術スタック

- 単体 HTML（`index.html` が正本）
- Firebase Auth + Firestore（プロジェクト `pourvoussystem`、伝票と同じ）
- ログインセッションはタブ内のみ（`inMemoryPersistence`・伝票と混ざらない）
- **1日1回ログイン**：朝ログイン後はその日は再入力不要（`indexedDBLocalPersistence` + 日付チェック）
- **仮運用**: `SKIP_LOGIN = true` のあいだはログイン省略（端末内保存のみ）。運用開始時に `false` へ戻す

## Firestore

| キー | 読/書 | 用途 |
|------|-------|------|
| `pvdata/customers` | 読のみ | 客先一覧（伝票と共有） |
| `pvdata/prices` | 読のみ | 品目一覧（伝票と共有） |
| `ledgerRecords` | 読書 | 完了台帳（1件ずつ保存・複数端末同時利用向け） |

**Firebase ルール:** `firestore.rules` を Firebase コンソールへ反映してください（`ledgerRecords` を追加）。

認証済みユーザーは読み書き可能。

## マスタ編集（端末別）

想定端末は **PC** と **タブレット**（スマホは対象外）。

| 操作 | PC | タブレット |
|------|----|------------|
| 客先の追加・編集・削除 | ✅ | ✅ |
| グループの追加・編集・削除 | ✅ | ✅ |
| 品目の追加・編集・削除 | ✅ | ✅ |

## 運用フロー

1. 台帳アプリで客先を選び、入/出を入力
2. **完了して保存** → 履歴に残る
3. **伝票入力メモ** → 「出」の数量一覧（伝票アプリを別途開いて転記）
4. 伝票アプリでいつも通り納品書発行

## 本番 URL

- **会社運用（正）**: https://nexus-apps.nexus-office.workers.dev/ledger/（門番）
- GitHub Pages: https://pv-dn.github.io/nexus-ledger/（補助。会社画面の入口ではない）

## リポジトリ

https://github.com/pv-dn/nexus-ledger

## 門番デプロイ（必須ルール）

会社向け反映は **門番**。原則として次だけを使う:

```powershell
cd "C:\Users\e--yo\Apps\入出荷台帳"
npm run deploy:gate
```

| ルール | 内容 |
|--------|------|
| 正規ルート | `npm run deploy:gate`（内部で predeploy → build-site → wrangler） |
| 検査失敗 | **公開しない** |
| 禁止 | `predeploy` を飛ばした直接 `wrangler deploy` / 検査回避 |
| 検査のみ | `npm run predeploy`（起動構文＋入力画面スモーク） |
| 追加回帰 | `PREDEPLOY_CORE=1` を付けてから deploy:gate |

完了報告には「GitHub push」「門番は deploy:gate」「predeploy PASS」を書く。

切り戻し: 正常 commit のシェルを戻す → `APP_BUILD` / SW 名を新しくする → 再度 `npm run deploy:gate`。マスタ・Firestore・端末業務データは触らない。

再利用テンプレ（他アプリ展開用）: Cursor ルール `deploy-precheck-pattern.mdc` / 台帳固有は `ledger-gate-deploy.mdc`。

## 同時利用

- **別の客先**なら複数端末で同時入力OK
- 履歴は **1件ずつ** Firestore に保存（上書きしにくい）
- 履歴タブで **↻ 更新** → 他端末の保存を反映

## Firebase ルール反映（初回のみ）

Firebase コンソール → Firestore → ルール に `firestore.rules` の内容を反映するか:

```powershell
# Firebase CLI がある場合
cd "C:\Users\e--yo\Apps\入出荷台帳"
firebase deploy --only firestore:rules --project pourvoussystem
```

## 他アプリとの関係

| アプリ | 関係 |
|--------|------|
| **プゥルヴー伝票** | マスタ読取・運用は別アプリのまま |
| プゥルヴー在庫 | 無関係 |
| 価格参照 | 無関係 |

## Cursor で開く

`Apps\Cursor用\workspaces\入出荷台帳.code-workspace`

## デプロイ手順の役割分担

| 先 | コマンド | 備考 |
|----|----------|------|
| GitHub（ソース） | `git push` | Pages は補助 |
| **門番（会社画面）** | **`npm run deploy:gate`** | **必須・検査スキップ禁止** |

旧 GitHub Pages 初回手順は履歴用。日常の本番反映は門番の `deploy:gate` のみ。

## 紙テンプレート方式

客先別ブランク台帳の登録・点数読取。

- Phase 0/1: [`docs/ledger-template-phase0.md`](docs/ledger-template-phase0.md)（v114 個別登録・IndexedDB）
- Phase 2 設計: [`docs/ledger-template-phase2-excel-bulk.md`](docs/ledger-template-phase2-excel-bulk.md)（Excel一括・未実装）
- スキーマ: [`docs/ledger-template.schema.json`](docs/ledger-template.schema.json)
- 学習ログ: [`docs/yoppie-learning-log.md`](docs/yoppie-learning-log.md)

Firestore・伝票・本番数量反映は変更しない。実画像・実Excelは git に載せない。

## 変更履歴メモ

| 日付 | 内容 |
|------|------|
| 2026-12-06 | 門番は `npm run deploy:gate` 必須（predeploy 失敗時は非公開） |
| 2026-12-06 | 紙テンプレート Phase 0 設計文書 |
| 2026-07-08 | たたき台作成・テンキー右配置 |
| 2026-07-08 | 伝票アプリ無変更方針・伝票入力メモに切替 |
| 2026-07-09 | マスタ編集はPC、スマホは品目追加のみ |
| 2026-07-10 | 品目の全体表示／解除ボタンを追加 |
| 2026-07-10 | 横置き前提・端末ごとの画面自動最適化 |
| 2026-07-11 | 運用開始まで `SKIP_LOGIN` でログイン省略 |
