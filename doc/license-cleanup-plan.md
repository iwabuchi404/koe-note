# Whisper 系・KLab-ASR 除去と第三者ライセンス同梱 実装プラン

- ブランチ: `chore/remove-whisper-klab`（main `5f3b44b` から）
- push・リリースは依頼されるまで行わない
- 既存ユーザーはいない前提（2026-12-23 ユーザー確認）。移行通知・旧設定切替は実装しない
- 現 workspace の `dist/`・`release*/`・未追跡ファイルはユーザーのもの。触らない。ビルド/パッケージングは別 worktree で行う。KamoX /rebuild 禁止

## A. Whisper 系を外す

### A-1: 中立ユーティリティ移設
- `src/main/services/processUtils.ts` 新設: `resolveProjectRoot` / `isPortInUse` を whisperServer.ts から移す
- 利用元: `speechCppRuntime.ts`、`ipc/speechCppModels.ts`、`tests/integration/ttsAccuracy.test.ts`

### A-2: エンジン既定値 speech.cpp 化
- `transcriptionQueue.ts`: engine 既定 `'faster-whisper'`→`'speech.cpp'`、model 既定 `'small'`→`'kanaria-v1.0'`
- `RecordingContext.tsx` 2箇所（line 36, 474 付近）
- `postTranscription.ts`: faster-whisper 既定実装を撤去し speech.cpp のみに
- `ipc/liveTranscription.ts`: faster-whisper WS 経路と Python サーバー遅延起動を撤去

### A-3: 削除と整理
- main: `whisperServer.ts` / `whisperClient.ts` / `ipc/speech.ts` / `ipc/models.ts` / `ipc/context.ts` / main.ts 起動終了処理
  - `modelStore.ts` は speechCppModels.ts が参照している → 依存を調べて必要部分だけ残すか判断
- shared/preload: `models.json` / `modelCatalog.ts` / `ipcContract.ts` / `preload/api.ts` の whisper 系 API 除去
- renderer 削除: `KotobaModelsList.tsx` / `ModelDownloadService.ts` / `AdvancedModelManager.tsx`
- renderer 整理（whisper 参照除去）: `EasyModelSelector.tsx` / `ConversationMenu.tsx` / `ModelsSettingsTab.tsx` / `SettingsModal.tsx` / `useTranscriptionStatus.ts`
- `package.json` extraResources から models.json と whisper-server 2項目を除去（speech-bin は残す）
- CI（ci.yml python-contract、e2e.yml 前提）、README、CLAUDE.md を現状に
- `whisper-server/` は git 管理下 16 ファイルのみ削除（.venv/models/dist 等は触らない）
- テスト側も whisper 系テスト（whisperServer.test.ts, whisperLaunchPaths.test.ts, modelRemove.test.ts 等）を整理

## C. KLab-ASR を外す
- `SPEECH_CPP_MODELS` から `klab-asr-v1.0`（line 62）削除
- `parseCatalog` に明示的除外リスト `EXCLUDED_SPEECH_CPP_MODEL_IDS` 導入（speech.exe カタログに残っていても一覧に出さない）
- fixture（speechcpp-models-0.18.1.json）は変更しない。除外が効くことをテストで検証
- nonCommercial フラグ自体は残っていれば整理（他に使っていなければ型から外す検討）

## D. THIRD-PARTY-NOTICES.md
- リポジトリルートに作成、extraResources で resources 直下に同梱
- 設定モーダル一般タブに「第三者ライセンス」リンク → IPC で shell.openPath
- 内容: 名前/バージョン/ライセンス/著作権/入手元/ライセンス全文
  - LGPL: @breezystack/lamejs 1.2.7 (LGPL-3.0)、mpg123-decoder 1.0.3（wrapper MIT + mpg123 LGPL-2.1）、Electron ffmpeg.dll（LICENSES.chromium.html を確認）
  - その他: speech.cpp 0.18.1 + ggml MIT（speech-bin DLL に他部品がないか精査）、IBM Plex Sans JP OFL-1.1、React/ws/buffer/events/process/util/@fontsource 等の本番依存すべて、@eshaz/web-worker Apache-2.0、ieee754 BSD-3-Clause、inherits ISC
  - モデルは「同梱していない」別表: Apache-2.0（Kanaria 一部MIT/Haas-ja/Cohere/ReazonSpeech/Qwen3-ASR）、CC BY 4.0（Parakeet系）、OpenMDW 1.1（Nemotron系）。モデルカードで再確認し確認日を書く
- 推測で埋めない。確認できない項目は報告

## 確認
- `npm run typecheck` / `npm test`
- 別 worktree（D:\work\KoeNote-liccheck）でパッケージング:
  - 非含有: whisper-server, libx264, libx265, cudnn
  - 含有: THIRD-PARTY-NOTICES.md, LICENSE.electron.txt, LICENSES.chromium.html, speech.exe
  - exe 容量（比較元 212,121,970 bytes）
- 実機: 録音・ライブ・再文字起こし、モデル一覧に Whisper 系と KLab が出ないこと
- できない確認は「未確認」と書く

## やらないこと
whisper.cpp の追加、lamejs 置き換え、関係ないリファクタリング
