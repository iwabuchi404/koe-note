# Microsoft Store 提出用テキスト案

作成日: 2026-12-23。提出前に内容を確認・調整してください。

## runFullTrust が必要な理由（英語・2文）

> KoeNote performs all speech recognition fully on-device by launching its bundled transcription engine (speech.exe) as a local child process, which requires the full-trust process model. It also needs unrestricted file system access so users can freely choose where to save their recordings and transcripts, and so the app can download recognition models to a user-writable cache folder.

## ストア説明文（日本語）案

### 短い説明（必須・100文字以内）

> 完全ローカル・無料の文字起こしアプリ。マイク録音もオンライン通話も、PCの中だけで文字にする。

### 説明（本文）

```
KoeNote（コエノート）は、録音から文字起こしまで、すべて自分の PC 上で完結する無料のデスクトップアプリです。音声データが外部サーバーに送られることはありません。

■ できること

・マイク録音と PC 音声（Zoom・Teams などのオンライン通話）をそのまま記録
・日本語特化の音声認識モデルが普通のノート PC で動作
・録音しながらリアルタイムに文字起こし結果を表示
・話し終わるとすぐ次の処理へ進む無音検出による自動分割
・文字起こし本文からの引用・メモ・AI 用テキストのコピー
・過去の会話の検索と再文字起こし

■ 完全ローカル設計

・文字起こしエンジンはすべて PC 上で動作し、音声は外部に送信されません
・アカウント登録・ログインは不要です
・オフラインでも使えます（モデルの初回ダウンロード時のみネットワーク接続が必要）

■ こんな方に

・会議メモを効率化したい
・音声データをクラウドに送りたくない
・文字起こしにお金をかけたくない

動作環境: Windows 10 / 11（64-bit）、メモリ 8GB 以上推奨。
オープンソースで開発されています: https://github.com/iwabuchi404/koe-note
```

### 検索キーワード案（7個まで）

```
文字起こし, 議事録, 音声認識, 会議, transcription, オフライン, ローカル
```
