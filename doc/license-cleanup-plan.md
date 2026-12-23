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


---

## 作業ログ・引き継ぎ（2026-12-23 第1セッション）

### 完了（コミット済み、ブランチ chore/remove-whisper-klab）
- `bfde7b3` A-1〜A-3 本体: processUtils 新設、whisperServer/whisperClient/modelStore/liveTranscription(services)/ipc speech・models 削除、main.ts 撤去、transcriptionQueue 既定 speech.cpp/kanaria-v1.0、AdvancedModelManager speech.cpp 専用化、KotobaModelsList/ModelDownloadService/ModelTypes 削除、ConversationMenu エンジン選択撤去、KLab を SPEECH_CPP_MODELS 削除＋EXCLUDED_SPEECH_CPP_MODEL_IDS で parseCatalog 除外、transcriptionEngineLabel() フォールバック追加
- `9c5a33c` preload/api・ipcContract・types の whisper API 撤去、useTranscriptionStatus 簡素化、models.json/modelCatalog 削除、whisper-server/ git 管理16ファイル削除、package.json extraResources（speech-bin + THIRD-PARTY-NOTICES.md のみ）、RecordingContext/SettingsContext 既定値
- `91fa4f6` whisper 系テストファイル4件削除（whisperServer/whisperLaunchPaths/modelCatalog/modelRemove/liveTranscription/transcriptionProtocol）
- npm run typecheck はエラー 0

### 未完了: テスト修正（npx vitest run tests/unit tests/integration で 12 件の期待値失敗＋数ファイルの実行エラー）
1. **期待値更新が必要**:
   - speechCpp.test.ts: 15→14 モデル（line 51-52 の toHaveLength(15)、klab の ids 含有期待 line 65、nonCommercial テスト line 68-69 は削除または EXCLUDED のテストに置換）
   - speechCppModels.test.ts: klab を使うテスト line 118-137 → 除外されることの検証に書き換え（parseCatalog が klab を落とすことをアサート）
   - speechCppRealCatalog.test.ts: 15→14（fixture は変えない。klab はカタログに存在するが parseCatalog 結果には出ないことを検証に）
   - transcriptionQueue.test.ts「engine/model/language の既定値」→ speech.cpp/kanaria-v1.0
   - postTranscription.test.ts「faster-whisper 以外はエラー」→ 新既定実装（transcribeFile 未注入でエラー）に合わせる
   - settingsContext.test.tsx「既定値は speech.cpp＋kanaria-v1.0」→ model 既定 'kanaria-v1.0' 期待に
   - startConversation.test.ts「faster-whisper 既定」テスト → speech.cpp 既定に
   - conversationList.test.ts MockElectronAPI isSession 混在 → mocks/electronAPI.ts を編集した際の壊れ要因を確認（re.sub で行削除しすぎた可能性。getFileList 周り）
2. **ファイル実行エラー系**（import 解決失敗）: ContextPane/ConversationPane.*(edit,live,menu,playback)/MainLayout/RecordingContext/StatusBar/TitleBar/modelsUi.test.tsx
   - 原因候補: tests/mocks の re.sub 行削除で必要行まで消えた、ModelInfo 型の所在、KotobaModelsList import 残存。`npx vitest run <file> 2>&1 | grep Error` で個別確認
   - StatusBar.test.tsx は useTranscriptionStatus 変更（onSpeechServerStatus 撤去）に追随が必要
3. ttsAccuracy.test.ts は integration（実機依存）なので unit 対象外なら除外確認

### 未完了: ドキュメント類
- .github/workflows/ci.yml: python-contract ジョブ（line 27-37）を削除
- .github/workflows/e2e.yml: 前提説明 line 3/14 の whisper 言及を修正
- README.md・CLAUDE.md: Kotoba-Whisper/whisper-server 記述を speech.cpp 構成に

### 未完了: THIRD-PARTY-NOTICES.md
- ライセンス棚卸し済み（node_modules 実測）:
  - MIT: react@18.3.1 react-dom@18.3.1 scheduler ws@8.21.0 buffer events process util base64-js ieee754 は BSD-3-Clause inherits は ISC @eshaz/web-worker@1.2.2 は Apache-2.0 simple-yenc @wasm-audio-decoders/common 他
  - @breezystack/lamejs@1.2.7 LGPL-3.0（node_modules に LICENSE あり、LAME 由来の LGPL テキスト）
  - mpg123-decoder@1.0.3 wrapper MIT + mpg123 本体 LGPL-2.1（LICENSE ファイルは wrapper の MIT）
  - @fontsource/ibm-plex-sans-jp@5.3.1 OFL-1.1（LICENSE あり）
  - Electron 45.3.2: node_modules/electron/dist/LICENSES.chromium.html に ffmpeg = LGPL 2.1/GPL 2.0 記載あり。ffmpeg.dll セクションを引用すること
  - speech.cpp 0.18.1 + ggml: MIT（speech-bin に LICENSE は無い→ canonical MIT テキスト＋GitHub URL 記載でよい。DLL は ggml*.dll と speech.dll のみで他部品なし確認済み）
- 生成方針: python スクリプトで node_modules の LICENSE ファイル本文を集めて組み立てると効率的
- モデル別表: Apache-2.0（Kanaria 一部MIT/Haas-ja×2/Cohere 2.0・Nano/ReazonSpeech/Qwen3-ASR×2）CC BY 4.0（Parakeet×3）OpenMDW 1.1（Nemotron×3）— ユーザー指定のライセンス帰属。モデルカード再確認は未実施 → 実施するか「未確認」明記
- アプリ内導線: 設定モーダル一般タブに「第三者ライセンス」リンク + shell.openPath IPC（未実装）

### 未完了: パッケージ検証
- 別 worktree（例: git worktree add D:/work/KoeNote-liccheck chore/remove-whisper-klab）で npm ci → npm run build → npm run dist（出力先変更: electron-builder -c.directories.output=release-liccheck 等）
- 確認: whisper-server/libx264/libx265/cudnn 非含有、THIRD-PARTY-NOTICES.md/LICENSE.electron.txt/LICENSES.chromium.html/speech.exe 含有、exe 容量（比較元 212,121,970 bytes）
- 実機確認項目はプラン本文参照。できないものは「未確認」明記


## 完了報告（2026-12-23 最終）

### 検証結果

| 項目 | 結果 |
|---|---|
| `npm run typecheck` | エラー 0 |
| `npm test`（unit+integration） | 53 files / 677 tests 全通過 |
| パッケージング | 別 worktree（D:/work/KoeNote-liccheck）で実施。本 workspace の dist/・release*/ は未変更 |
| 禁止物チェック | whisper-server / libx264 / libx265 / cudnn は配布物に一切含まれない（win-unpacked 再帰検索で 0 件） |
| 必須物チェック | THIRD-PARTY-NOTICES.md・LICENSE.electron.txt・LICENSES.chromium.html・speech.exe すべて同梱 |
| portable exe 容量 | 152,607,549 bytes（変更前 212,121,970 bytes から約 59.5MB 減 — whisper-server + cuDNN/x264/x265 除去と一致） |
| speech-bin 内訳 | speech.exe/speech.dll + ggml 系 DLL のみ（CPU/Vulkan ビルド。CUDA/cuDNN なし）— すべて MIT |

### モデルライセンス検証

2026-12-23 に speech.cpp 公式ドキュメント docs/models.md の Licenses 表で全件確認。
ユーザ指定の帰属（Apache-2.0 / CC BY 4.0 / OpenMDW 1.1）と完全一致。権利者情報も表に反映済み。

### 未確認（人間による実機確認が必要）

1. 録音ライブ文字起こし・再文字起こしの実機動作（新規設定で）
2. 旧エンジンで作った過去会話を開けること（UI 操作）
3. 設定画面「第三者ライセンス」リンクで THIRD-PARTY-NOTICES.md が開くこと
4. モデル一覧に Whisper 系と KLab-ASR が出ないこと（実機の speech.exe カタログで）

※「Kotoba-Whisper を選んだ旧設定での動作」はユーザー指示により移行対応を実装しないため対象外。

### 既知の軽微な残存（許容判断）

- `serverUrl: 'ws://localhost:8770'` の既定値が renderer 数箇所に残る（transcription:connect 契約の未使用パラメータ。speech.cpp は HTTP 8780 で実害なし）
- コメント中の whisper/faster-whisper 言及（歴史的経緯の説明として残置）
