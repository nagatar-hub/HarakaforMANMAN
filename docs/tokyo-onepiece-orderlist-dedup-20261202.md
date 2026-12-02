# 東京満満 ONE PIECE オーダーリスト重複修正（2026-12-02）

「ケチャ」はオーダーリストの価格ソース `kecak`。本日の保存済み買取表は再生成しない。

## 原因と変更

オーダーリストの素のカード名・型番末尾 -P/-M と、シンソクの絵柄名・再録型番が一致せず別商品になる。型番だけの統合は別絵柄を誤採用するため、既存の画像確認済み DB カード ID → シンソク ID 対応に7組を追加する。価格計算・割引・外れ値除外は変更しない。シンソクの商品 ID を保持し、origins に両ソースを残す。

## 画像照合の根拠

2026-12-02 11:30 JST の東京スナップショットを読み取り、以下の公開画像を横並びで確認。テスト価格は合成値。

| カード | DBカードID | シンソクID | オーダーリスト画像 | シンソク画像 |
|---|---|---|---|---|
| ウタ OP06-001 / リーパラ | 25e45d24-c589-4513-be03-99afd5c40ad6 | IAO2400000544 | [画像](https://fexadnveyuqduiujewrc.supabase.co/storage/v1/object/public/cards/1154eacb-c1d6-4d68-bf7c-0bdd23022c7c.png) | [画像](https://storage.googleapis.com/shinsoku-tcg-public/items/IAO2400000544/20261104/1793760652681-91330880c0abafb3.png) |
| コアラ EB03-042 / ヒロイン | b4b5ffd5-1df7-4eea-9df5-c9fea45a3f1f | IAO2600003825 | [画像](https://fexadnveyuqduiujewrc.supabase.co/storage/v1/object/public/cards/d3ac56c3-c195-4357-984b-31c73ff45c7e.png) | [画像](https://storage.googleapis.com/shinsoku-tcg-public/items/IAO2600003825/20260827/1787771835396-09f887377a5bc6e7.png) |
| サボ OP04-083-M / コミパラ | 9989371f-2e56-44a8-a662-692669413c2c | IAO2300025502 | [画像](https://fexadnveyuqduiujewrc.supabase.co/storage/v1/object/public/cards/1cc7db64-fc89-4ea7-bae2-eca97994644e.OP04para12.jpg) | [画像](https://storage.googleapis.com/shinsoku-tcg-public/items/IAO2300025502/20260823/1787441244223-3b159bb9ffa4f843.png) |
| シャーロット・プリン OP03-112-P / パラレル/和柄 | 914895b7-969d-460b-9d26-dcddf28f4100 | IAO2500005319 | [画像](https://fexadnveyuqduiujewrc.supabase.co/storage/v1/object/public/cards/72a9dc5f-5d40-4c90-aa9c-3b3e13c0343e.OP08-6_4.jpg) | [画像](https://storage.googleapis.com/shinsoku-tcg-public/items/IAO2500005319/20260827/1787771410403-0f2697c424a3103e.png) |
| ジュエリー・ボニー ST02-007-P / パラレル/和柄 | c643a2b8-1711-4356-b7cd-95ce34253654 | IAO2400001877 | [画像](https://fexadnveyuqduiujewrc.supabase.co/storage/v1/object/public/cards/0cc773c6-28e5-4117-8a62-c0075aab7249.OP08-6_2.jpg) | [画像](https://storage.googleapis.com/shinsoku-tcg-public/items/IAO2400001877/20260823/1787428922194-9e034570a14be8b0.png) |
| トラファルガー・ロー OP01-002-P / リーパラ | 19fa2d06-3270-45a6-ab39-06adf932c0e5 | IAO2400000608 | [画像](https://fexadnveyuqduiujewrc.supabase.co/storage/v1/object/public/cards/2b36c803-d4d0-454d-ab1e-e10cc95a211c.OP01para_25.jpg) | [画像](https://storage.googleapis.com/shinsoku-tcg-public/items/IAO2400000608/20260823/1787440701850-b0172fd523163b0a.png) |
| モンキー・D・ルフィ OP09-061 / 2周年 | 5818c3bd-7f64-471f-a418-6698048ef9d5 | IAO2600003110 | [画像](https://fexadnveyuqduiujewrc.supabase.co/storage/v1/object/public/cards/f6f0e88d-e0a4-4abf-a7f7-a689750a388f.png) | [画像](https://storage.googleapis.com/shinsoku-tcg-public/items/IAO2600003110/20261128/1795817093746-4a515c246f1949b1.png) |

サボのコンパス背景、プリンのCS版、ルフィの漫画絵リーダーパラレルは統合対象外。未確認の新しいDBカードIDや、対象シンソク商品が欠落・価格なし・重複識別子の場合は従来の単独商品を維持する。

## 反映範囲

検証: 追加15テスト（修正前8件失敗を確認）を含む関連5スイート94件成功。ジョブ型検査・共有ビルド成功。本日のスナップショットの184ソース行を旧版・修正版でローカル再計算し、176商品→169商品、確認済み7組の統合、無関係な162商品の全フィールド不変、未対応行0件を確認。保存済み本番データの更新・生成は行っていない。

DB migration は不要。東京専用ジョブのコード変更。反映時は稼働中の東京ジョブのコミット・digest・実行状況を確認し、他変更を混ぜずにコミット固定イメージを作る。共有 latest タグや master push による全店舗デプロイは避ける。今日の手修正済み買取表には適用せず、次回同期・生成から確認する。前イメージのdigestを記録し、問題時は東京ジョブのみ戻す。

