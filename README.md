# KoeNote

録音から文字起こし・管理・AI 連携までを一貫して行う Electron デスクトップアプリ。

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Electron](https://img.shields.io/badge/Electron-45.x-47848F?logo=electron)](https://www.electronjs.org/)
[![React](https://img.shields.io/badge/React-18.x-61DAFB?logo=react)](https://reactjs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript)](https://www.typescriptlang.org/)

---

## 概要

KoeNoteは会議やメモの録音を、ローカル文字起こし・整理・AI への受け渡しまでカバーするデスクトップアプリケーションです。すべての処理はローカルで完結します。

### 主な機能

**録音**
- マイク / PC 音声（デスクトップ）/ 両方（トラック分離）の3モード
- AudioWorklet による PCM キャプチャ + lamejs でリアルタイム MP3 エンコード
- 無音区間での自動チャンク分割（長時間録音の欠落耐性向上）
- 録音中も過去の会話を閲覧可能（録音はバックグラウンドで継続）

**文字起こし**
- リアルタイム文字起こし（既定: speech.cpp / Kanaria・Haas-ja・Cohere Transcribe・Qwen3-ASR 等 15 モデル対応、かんたん3段階プリセット付き）
- Python whisper-server（faster-whisper / Kotoba-Whisper）もエンジン選択可能
- すべてローカル処理。外部 API 不使用
- トラック分離録音時は話者ラベル（自分 / 相手）つきで表示
- 会話後の再文字起こし（モデル変更・清書）対応

**会話管理**
- 左ペインの会話一覧（日付グループ化・全文検索: タイトル/本文/メモ）
- リネーム・削除・エクスポート・音声ファイルの取り込み（D&D / メニュー）
- 再生は文字起こし行と連動

**ノート（右ペイン）**
- 本文選択から「ノートへ引用」（本文・タイムラインにハイライト表示）や「解説」（AI向け解説プロンプトをコピー）を実行
- 引用カード・手書きメモ（【訂正】等のラベルつき）を管理。タグ循環（— / 重要 / 決定 / 疑問）・DnD 並べ替え・複製に対応
- 下部の `[AI 用にコピー | ▾]` に用途プリセット4種（まとめる / 決定・TODO 抽出 / 確認事項の整理 / そのまま）・全文添付切替・「指示を調整」「プレビュー」シートを集約
- 「AI 用にコピー」でノートと会話を AI アプリへそのまま受け渡し

---

## 📸 スクリーンショット

<details>
<summary>アプリケーション画面を見る</summary>

![KoeNote ホーム画面](screenshot/main-empty.png)
*ホーム画面（音源選択と会話一覧）*

![KoeNote 会話画面](screenshot/conversation-context.png)
*会話の表示とノート（右ペイン）*

</details>

---

## インストール

### システム要件

- **OS**: Windows 10/11（macOS/Linux は未検証）
- **メモリ**: 4GB以上（8GB以上推奨）
- **ストレージ**: モデルファイル用に追加容量必要

### ビルド方法

```bash
# 依存関係をインストール
npm install

# speech.cpp バイナリを取得（初回のみ）
npm run fetch:speech-bin

# 開発モードで起動
npm run dev

# プロダクションビルド
npm run build

# 実行可能ファイルを生成
npm run dist
```

---

## 📖 使い方

### 基本的な流れ

1. **音源を選択** — タイトルバーの「新しい会話」▾ メニュー（マイクデバイスも選択可）、またはホーム画面で マイク / PC 音声 / 両方 を選択
2. **録音開始** — 「新しい会話を開始」。録音中は左ペインに録音中アイテムが表示されます
3. **録音中の操作** — リアルタイムで文字起こしが流れます。録音中も本文選択から「ノートへ引用」「解説」が使え、過去の会話を開いても録音は継続します
4. **録音停止** — 「停止」ボタン。停止後もノートの編集・追加や再文字起こしがそのまま行えます

### ノート（右ペイン）

1. 本文を選択して「ノートへ引用」、または右ペインの「＋ メモ」で注釈を追加（引用カードのチップクリックで 重要 / 決定 / 疑問 タグを切り替え可能）
2. 下部の「AI 用にコピー」をクリック — ノートと会話がプロンプト形式でクリップボードに入ります
3. 横の `▾` メニュー（または状態表示行クリック）から、用途プリセット（まとめる / 決定・TODO 抽出 / 確認事項の整理 / そのまま）、「会話全体もあわせて渡す」の切替、「指示を調整…」「プレビュー…」シートを開けます

### メニュー

タイトルバーの ☰ から「ファイルを開く」（音声ファイル取り込み）/「設定を開く」/「アプリを終了する」が使えます。

---

## 技術スタック

- **Electron 45** + **React 18** + **TypeScript 5**（strict）
- **AudioWorklet** + **@breezystack/lamejs** — 録音・MP3 エンコード
- **speech.cpp**（既定文字起こしエンジン、Kanaria / Haas-ja / Cohere Transcribe / Qwen3-ASR 等 15 モデル対応）
- **faster-whisper**（Python whisper-server、選択式エンジン）
- **WebSocket** — ライブ文字起こし通信

### アーキテクチャ

```
Main Process (Electron)
├── セッション保存（sessions/<id>/ 形式: 音声 + transcript + meta）
├── speech.cpp / whisper-server プロセス管理
└── IPC ハンドラ（ファイル・設定・モデル・ダイアログ）

Renderer (React)
├── app/         シェル（TitleBar/MainLayout/StatusBar）
└── features/    ドメイン別モジュール
    ├── workspace/      選択中会話・音源選択
    ├── library/        会話一覧・検索・インポート
    ├── conversation/   会話表示・再生・ノート
    ├── recording/      録音パイプライン（AudioWorklet→MP3→WS）
    ├── transcription/  文字起こしジョブ管理
    ├── models/         モデル管理
    └── settings/       設定
```

状態管理はドメイン別 React Context（Redux 不使用）。IPC はすべて preload の contextBridge 経由（`contextIsolation: true`）。

---

## 開発

### コマンド

```bash
npm run dev          # 開発モード（webpack-dev-server + Electron）
npm run verify       # typecheck + 全ユニットテスト（コミット前に実行）
npm run build        # プロダクションビルド
npm run test         # vitest 全テスト
npm run test:unit    # vitest ユニットテスト
npm run e2e          # KamoX 実機 E2E
npm run dist         # electron-builder でパッケージング
```

### テスト

- ユニット/結合テスト: vitest（740+ テスト、`npm run verify` で typecheck と一括実行）
- 実機 E2E: KamoX による実アプリ操作検証（`npm run e2e`）
- 視覚検証: `scripts/visual-check/`（スクリーンショット収集・ウィンドウリサイズ検証）
- CI: GitHub Actions で typecheck/vitest/build・protocol contract・electron-builder 検証が実行されます

開発ルールの詳細は [CLAUDE.md](CLAUDE.md) を参照してください。

---

## ライセンス

MIT License

---

## 謝辞

本プロジェクトは以下のオープンソースソフトウェアを使用しています。

- [speech.cpp](https://github.com/nyosegawa/speech.cpp) - 軽量音声認識エンジン
- [Whisper](https://github.com/openai/whisper) / [faster-whisper](https://github.com/guillaumekln/faster-whisper) - 音声認識モデル・高速実装
- [Kotoba-Whisper](https://huggingface.co/kotoba-tech/kotoba-whisper-v2.0-faster) - 日本語最適化Whisperモデル
- [@breezystack/lamejs](https://github.com/breezystack/lamejs) - JavaScript MP3エンコーダー
- [Electron](https://www.electronjs.org/) - クロスプラットフォームデスクトップフレームワーク
- [React](https://reactjs.org/) - UIライブラリ
