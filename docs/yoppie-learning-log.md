# よっぴー用 学習ログ — 入出荷台帳

引き継ぎ・判断のメモ。成功だけでなく「やらなかった理由」も残す。

---

## 2026-12-06 — 紙テンプレート Phase 1（基盤）

### 背景

実ブランク台帳を Cursor / 外部 AI に渡さず、利用者がアプリ内で登録する方式が必要になった。  
既存は固定 `PAPER_FORM` + 品名OCR照合。客先ごとに印字品目が違うため、**座標テンプレ＋品目紐づけ**へ寄せる。

### 今回やったこと

- Phase 0 設計書: `docs/ledger-template-phase0.md`
- スキーマ: `docs/ledger-template.schema.json`
- IndexedDB 層: `ledger-template-lab.js`（テンプレ JSON とブランク画像を分離）
- マスタ配下「台帳テンプレート管理」（業務の入力/通常スキャンと分離）
- 試験読取: 品名OCR省略・点数のみ・**本番保存なし**
- 架空サンプル: `docs/samples/demo-blank.png` / `demo-filled.png`
- バックアップ JSON の export/import（実データは手元保管・git 禁止パスを `.gitignore`）

### 再利用した既存資産

- `PAPER_FORM` → 新規テンプレの初期値
- `prepareScannerQtyCanvas` / `parseOcrDigits` / `LEDGER_OCR_SCOPE`（洗い列を切らない）
- Tesseract eng 数字ワーカー（OCRエンジン自体は大きく変えない）

### 安全境界（守ったこと）

- Firestore / 伝票 / 既存マスタ書込なし
- 試験結果を `ledgerRecords` や数量反映に流さない
- 実画像をリポに載せない（サンプルは架空のみ）
- 誤客先適用: 試験前に一致確認チェック必須

### やらなかったこと（意図的）

- OCR精度チューニングの深追い
- 罫線自動検出の本実装（将来: 検出→人確認）
- Firestore でのテンプレ共有
- 本番スキャン経路への接続

### 少工数の判断

UI をマスタサブタブに載せ、座標は数値＋オーバーレイプレビューにした（ドラッグ矩形エディタは Phase 1.5）。  
PDF は pdf.js CDN を都度 import（常時バンドルしない）。

### 次に詰めるとよい点

1. 実1客先を本人が登録 → 記入済みで試験（結果の件数・空欄だけ共有）
2. 行ずれ時の確認 UI 強化（サムネは実装済み）
3. レイアウト複製（`layoutId`）で客先増の負担減

### 関連

- カメラ／スキャナ経緯: `docs/camera-scanner-dev-log.md`
- 設計正本: `docs/ledger-template-phase0.md`

---

## 2026-12-06 — 整合性確認（v114）

### わかったこと

1. **SW 名の取り違え**: Phase1 初回で `v111-tpl-lab` と付けたが、機能版の v111 は既に「右ペイン切替」。正しくは **v114**。機能コードは v113 コミットの上に追加済みで、ScanSnap主役・スキャン/手入力・TE10 は index に残存。
2. **門番漏れ**: `build-site.mjs` が当初 `ledger-template-lab.js` をコピーしていなかった → 追加。架空 `docs/samples` も配信対象へ。
3. **バックアップ**: export JSON に `image.base64` を含む。削除→import で画像も戻る（`scripts/verify-tpl-backup.mjs`）。
4. **PDF**: pdf.js は CDN から **スクリプトのみ**取得。`getDocument({ data: arrayBuffer })` で端末内レンダ。PDF本体はアップロードしない。

### 教訓

キャッシュ名とアプリ機能版を揃えて報告する。門番のファイルリストは新 JS を足したら必ず更新。
