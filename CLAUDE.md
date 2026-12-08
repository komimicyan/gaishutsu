# 外出・帰宅受付（gaishutsu）引き継ぎメモ

施設利用者（約50人）の外出・帰宅を、玄関のiPadでQRカードを読み取って記録するWebアプリ。
記録は職員みんなで見られ、Excelに書き出せることが要件。
会話は日本語で行うこと（ユーザーは非エンジニア寄り。手順は画面のボタン名まで具体的に）。

## 構成
- **画面**：静的ファイル（index.html / manifest.json / sw.js / icon-*.png）。GitHub Pagesで公開する想定。
  - リポジトリ：github.com/komimicyan/gaishutsu（Public）
  - 公開URL（予定）：https://komimicyan.github.io/gaishutsu/
- **保存先**：Googleスプレッドシート + Google Apps Script（Code.gs）をウェブアプリとして公開。
  - デプロイ設定：実行ユーザー＝自分、アクセス＝全員
  - 画面からは `fetch(URL, {method:"POST", body:JSON文字列})`（text/plain で送り、CORSプリフライトを避ける）
- ライブラリはCDN（jsDelivr）から読み込み：jsqr@1.4.0、qrcode-generator@1.4.4、xlsx@0.18.5。sw.js がキャッシュする。

## index.html の画面
- 受付：getUserMedia でカメラを常時表示し jsQR で読み取り（180msごと）。在室→外出、外出→帰宅を自動判定。
  同じカードは10秒間無視。外出時は行き先チップ、取り消しボタンあり。USB/BluetoothのQRスキャナー（キーボード入力）にも対応。
- 在室状況：外出中／在室のタイル。長時間外出（設定シートの時間、既定4時間）は赤枠。タップで手動記録。
- 記録・Excel：日別表示、日/月単位でExcel書き出し（シート「記録」「外出と帰宅」）。
- 利用者とQR：利用者の追加・改名・削除、QRカード印刷（A4に12枚、window.print）。
- 設定：ウェブアプリURL・暗証番号・端末名・使うカメラを localStorage（gk-conf）に保存。
- オフライン時は記録を localStorage（gk-queue）にため、復帰後に送る。サーバー状態のキャッシュは gk-cache。
- QRカードの中身は `QRG:` + 利用者ID。

## Code.gs
- シート：利用者／記録／外出と帰宅／設定（B1 暗証番号、B2 長時間外出の時間、B3 行き先候補）。
- 最初に `setup()` を手動実行してシートを作る。
- doPost のアクション：state, record（最大50件のまとめ送信、記録IDで重複排除）, undo, setDest, addMembers, renameMember, deleteMember, logs。
- 暗証番号を10回間違えると10分ロック（CacheService）。LockService で同時書き込みを防ぐ。
- 氏名などの先頭の `= + - @` は除去（数式の差し込み対策）。

## これまでの確認
- 模擬スプレッドシート（Code.gs を Node の vm で動かす）＋Playwrightで、登録・外出/帰宅・行き先・取り消し・オフライン送信・Excel出力を確認済み。
- ユーザー側：Apps Scriptのウェブアプリは公開済み（URLをブラウザで開くと `{"ok":true,"app":"gaishutsu","version":1}` が出る）。

## 未解決・次にやること
1. **GitHub Pagesで404が出ている**。考えられる原因：ファイルをフォルダーごと上げた（→ /gaishutsu/gaishutsu/ になる）、Pagesの設定（Settings→Pages→main /(root)）が未完了、反映待ち。リポジトリの中身を確認して直す。
2. iPadで公開URLを開き、設定画面にウェブアプリURLと暗証番号を入れて接続確認。
3. 実機のカメラ読み取りを1〜2人分のカードで確認（未確認）。
4. 公開URLが決まったら iPad で「ホーム画面に追加」。運用のおすすめ：自動ロックなし、アクセスガイド、充電しっぱなし。

## 注意
- リポジトリはPublic。利用者の氏名や記録は置かない（すべてスプレッドシート側）。暗証番号・ウェブアプリURLもコミットしない。
- カメラは https でしか動かない。
