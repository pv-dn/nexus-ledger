# 実機検証ランの残し方

客先が写る画像は **git に入れない**。すべて `local-fixtures/field-runs/`（`.gitignore` 済み）。

## フォルダ規則

```
local-fixtures/field-runs/
  YYYYMMDD-HHMM-結果要約/
    meta.json          … 必須
    raw.jpg            … 撮影オリジナル（必須に近い）
    annotated.jpg      … 四隅枠（あれば）
    warped.jpg         … 補正結果（成功時は必須に近い）
    notes.txt          … 任意・一言メモ
```

例: `20261201-2130-fail-orientation_uncertain`

## meta.json の形

```json
{
  "runId": "20261201-2130-fail-orientation_uncertain",
  "capturedAt": "2026-12-01T21:30:00+09:00",
  "appBuild": "20261201-v94-orient4",
  "cacheName": "nexus-ledger-v94",
  "result": "fail",
  "reason": "orientation_uncertain",
  "elapsedMs": 780,
  "device": {
    "label": "借用タブレット",
    "userAgent": "（後で貼る）",
    "platform": "Android / iPadOS / など",
    "viewport": { "w": 0, "h": 0 },
    "cameraFacing": "environment"
  },
  "capture": {
    "handheld": true,
    "approxAngle": "斜め15度 / 真上 / 横持ち など自由記述",
    "lighting": "室内蛍光灯",
    "desk": "木目・白い机 など"
  },
  "warp": {
    "ok": false,
    "method": null,
    "bestRot": null,
    "bestScore": null,
    "margin": null,
    "outW": null,
    "outH": null,
    "regionsOk": null
  },
  "ocr": {
    "ran": false,
    "note": "優先1が安定するまで空欄でよい"
  },
  "testerNote": "横向きで置いた。画面は枠を掴んでいたが補正後が横のまま、など"
}
```

## タブレットでの集め方（返却前）

1. 失敗したら、その場で **撮影画像を端末に保存**（OSの共有／ダウンロード）
2. 画面に出たエラー文（例: 上下が特定できない）をメモ
3. 可能なら Chrome のアドレス欄付近やヘッダのビルド表記（`v94-orient4`）を確認
4. PC に移したら `node scripts/new-field-run.mjs --raw パス --result fail --reason orientation_uncertain` で箱を作る

成功例も残す（「たまたま一発」か「安定」かの判断材料になる）。

## PC での再検証

```bash
node scripts/verify-orientation-4way.mjs
node scripts/verify-paper-form-regions.mjs
```

新しい RAW を `local-fixtures/paper-warp/` に置いてスクリプト側の FIXTURE を差し替えるか、`new-field-run` 後に個別 verify を足す。

## よっぴー向け

- 画像そのものより、`meta.json` の reason・orientation・elapsedMs と開発記録の「失敗した方法」が教材になる
- 個人情報・客先名が読める画像は学習用に出す前に必ずマスクか社内限定にする
