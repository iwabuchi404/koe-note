# 作業状況: refactor/architecture-v2（Phase A〜G1）

最終更新: 2026-11-15
ブランチ: `refactor/architecture-v2`
HEAD: `63daf2b refactor: main.ts を起動専用に縮小し ipc/* と services/* に分割（G1）`

目的: KoeNote を拡張性・安全性・保守性の高い構造へ再構成する。
方針: 推測しない（実測値のみ記録）、死亡コードは削除、到達可能性は import graph で確認、
品質ゲートは `npm run verify`（tsc + Vitest）+ `npm run build` + KamoX 実機 E2E。

## 1. 完了フェーズ

### Phase A: 現状担保
- `7051c48` 型チェック・型追従 mock・App スモークテスト、`npm run verify` 導入

### Phase B: 死亡コード削除
- `7f670b6` 未到達 UI 65 ファイル削除
- `fe6d191` 未到達 chunk/service/型と孤児テスト削除
- `f817eda` 未使用依存 7 パッケージ削除
- import graph 上、全ソース到達可能・未到達 0

### 録音まわりの修正（実測ベース）
- `f58444d` デスクトップ音声がマイクにフォールバックする問題を修正
- `dee33f8` Whisper 起動待機 30秒 → 180秒（実測でモデル読込に約50秒）
- `5756f0c` 文字起こしメタデータとタイムスタンプの誤りを修正

### Phase C: 集約
- `96ebe92` 共有型を `src/shared/types.ts` に集約、preload 分離、不要 IPC 17 件削除
- `2a1e9b4` `.trans.txt` writer/parser 3組 → `src/shared/transcriptFile.ts` 1組
- `2d1b1c3` モデルカタログ 4箇所 → `src/shared/models.json` 1枚
- `380e6bb` whisper-server（Python）15ファイルを Git 管理下へ追加

### D0: チャンク紐付けの是正
- `2587eb8` Python の chunk 応答に `chunkNumber` / `timestamp` 付与、TS 側の最古 pending 推測を削除

### D3/D2: main 分割とパスガード
- `b806ee1` `WhisperServerService` 抽出、fileLibrary 抽出、単一許可ルート・パスガード導入
- `main.ts` 2,236行 → 1,634行、main 純粋ロジック 30 件追加

### D1: IPC エラー規約の統一
- `072279a` 全 29 IPC ハンドラを `handle()` に統一、`AppError` code を `[CODE]` 形式で renderer へ返却

### D4b: KamoX 実機スモーク
- `dcd6876` `scripts/kamox-e2e.mjs`（`npm run e2e:kamox`）新規、開発時 python 解決の修正
- `4e53429` タイムアウト・進捗表示・ログベース判定への改善
- `978e11c` 無音録音では trans.txt が生成されないことを仕様として扱う

### Phase E: chunk 群 + manifest（E1〜E4）
- `b105edd` (E1) バイト⇔時間の換算 SSOT（`src/shared/audioFormat.ts`）と manifest スキーマ（`src/shared/recordingManifest.ts`）
- `6b6bac6` (E2) `file:appendToPath` IPC 追加（O(n²) の全体読み書き → O(1) 追記）
- `a4ec012` (E3) `AdvancedRecordingFileService.saveChunk` を「mp3 追記 + chunk ファイル + manifest 更新」に変更
- `058ce74` (E4) manifest の chunkNumber を実ファイル名（1 始まり）に一致

### Phase F1: チャンク詳細 UI
- `322ae3e` `src/shared/chunkReport.ts`（manifest × trans.txt の突き合わせ純粋ロジック）+
  `RecordingChunksPanel.tsx`（PlayerCard 内のチャンク詳細パネル）

## 2. 検証状況

- `npm run verify`: **226 tests passed（17 ファイル）**、tsc clean
- `npm run build`: 成功（既知の警告 3 件のみ）
- KamoX E2E（`scripts/kamox-e2e.mjs`）: **20 pass / 0 fail**（+ WARN 1 件、後述）
  - 実機確認済み: manifest の `estimatedDurationSeconds` 12.304秒 =
    trans.txt の `duration` 12.304秒（SSOT 統一の証明）
  - chunk 合計 235,311 bytes = mp3 と一致（追記が壊れていない証明）

## 3. 実機検証で見つけた不具合と対応

| # | 内容 | 対応 | 状態 |
|---|---|---|---|
| 1 | 2025年ビルドの古い exe が起動されていた（`app.getAppPath()` が `dist/` を指すため探索が全滅 → stale onefile にフォールバック → chunkNumber が返らず文字起こし全滅） | `projectRoot` を明示化、候補を純粋関数化、旧 onefile を候補から永久除外・削除、回帰テスト 10 件 | 修正済み（`17200f5`） |
| 2 | 長時間録音でレンダラ main thread が飽和し停止ボタンが効かなくなる（pending 353 件、MP3 16.7MB まで膨張） | `ChunkViews.tsx`（React.memo + 表示 200 件上限） | 修正済み（`17200f5`）。実測 15秒録音が 15.8秒で停止 |
| 3 | manifest の chunkNumber（0 始まり）と実ファイル名（1 始まり）の不整合 | manifest は実ファイル名の値をそのまま記録、検証は単調増加に変更 | 修正済み（`058ce74`） |
| 4 | 「録音停止直後の chunk_result が捨てられる竞态」との診断 | **誤診だった。**ログ精査で原因は完全無音（coverage 0.0s×4）と判明。text 空 → trans.txt 未生成は仕様 | 訂正済み（`978e11c` に明記） |

## 4. 未コミットの作業（2026-10-05 時点）

- `scripts/kamox-e2e.mjs`: チャンク詳細パネルの E2E 検証（`checkChunkPanel`、`readManifestChunks`、cleanup のディレクトリ対応）
- `src/renderer/components/LeftPanel/SimpleFileList.tsx`: ファイル行に `file-list-item` クラス付与（E2E の操作用フック）
- ローカル専用（コミット対象外）: `.claude/settings.local.json`、`dist/*`、` .claude/project-mixer-hook.cjs`、`.opencode/`

## 4.5 追加フェーズ（2026-11-15、Devin）

### F1 追完コミット
- `802c39c` 未コミットだった chunk パネル E2E（checkChunkPanel + file-list-item フック）と kamox 0.1.12 を確定

### 孤児クリーンアップ
- `3ad66d5` tsx 削除後に残った CSS-only ディレクトリ（AudioWorkletTest / ToneRecorderTest /
  AudioFileCard）と types/tone.d.ts を削除

### Phase G1: main.ts の起動専用化
- `63daf2b` main.ts 1,684 → 232 行。構成:
  - `main/` … 起動・ウィンドウ・ライフサイクルのみ
  - `main/ipc/` … handle.ts（既存）+ context.ts + register.ts + ドメイン別 7 ファイル
    （dialog / window / files / settings / transcription / speech / models）
  - `main/services/` … appLog（writeLog）、workspace（許可ルート・settings.json）、
    modelStore（モデル配置・検証・DL）、whisperClient（WS 1往復の足回り）、
    whisperServer（isPortInUse / resolveDevPython も移管、Electron非依存のまま）
- 挙動の意図的変更点:
  - whisperCall で終了時にソケットを必ず close（此前は server error 経路で未クローズのまま残り得た）
  - models:cancelDownload の cancelledDownloads（読み取り先が無い Set）を除去
- 死亡コード除去: getTranscriptionPath、generateAIChatFileContent / parseAIChatFileContent、
  未使用 import（ipcMain / execSync / ChildProcess / SpawnOptions / aiChatPathFor）
- 検証: `npm run verify`（tsc clean + 226 tests）/`npm run build` 共に通過

### Phase G2: renderer feature 再編 + AppContext 解体（607ed63〜）

- **G2a AppContext 解体**（`607ed63`）:
  - `fileList`/`setFileList` → 新設 `LibraryContext`
  - `recordingFile` → RecordingContext に統合（生成元が所有）
  - `currentModel` → SettingsModal のローカル state に降格（参照者がそこだけ）
  - dead state 削除: `selectedFile`・`transcriptionDisplayData`（書き込み専用）、
    `isRecording`/`isPlaying`/`isTranscribing`（実状態は RecordingContext・PlayerCard ローカルが持つ）
  - App.tsx は Provider 合成のみに（Settings → Library → Recording → Tab）
- **G2b feature-based 再編**: `components/`・`contexts/`・`audio/`・`services/`・`utils/`・`types/` を解体し:
  - `renderer/app/` … index.tsx/index.html, App.tsx, シェルUI (TitleBar/MainLayout/MainControlPanel)
  - `renderer/features/{library,player,recording,models,settings,tabs}/` … ドメイン別
  - `renderer/shared/` … TextDisplay, utils(Logger系), config, types
  - 境界越えの import は `@renderer/` エイリアスに統一、同一 feature 内は `./` 相対
  - webpack.renderer.config.js の entry/template を `app/` 配下に変更
  - CLAUDE.md の構成記述・配置基準を新構造に更新
- 検証: `npm run verify`（tsc clean + 226 tests）/`npm run build` 共に通過
- 注: SettingsModal の `currentModel` は `'small'` 初期値のローカル state（元の AppContext と同等）。
  `settings.transcription.model` との二重管理は残課題

### Phase G3: IPC 型付き契約

- `src/shared/ipcContract.ts` 新設: 全30 invoke チャンネルの req/res と
  2 push イベント（speech:serverStatus / models:downloadProgress）のペイロードを定義
- `ipc/handle.ts` の handle() を `keyof IpcContract` ジェネリック化。
  契約外チャンネル名・シグネチャ不一致はコンパイルエラーになる
- preload api.ts: 型付き `invoke()`/`subscribe()` ヘルパで全呼び出しを契約検査
- ElectronAPI: 汎用 `on`/`removeListener` を削除し `onModelDownloadProgress` を追加。
  `onSpeechServerStatus`/`onModelDownloadProgress` は購読解除関数を返す
- `speech:transcribe` の res を `unknown` → `TranscriptionResult` に確定
- `file:*` の wire バイナリ型を `Buffer` → `Uint8Array` に（Buffer は Uint8Array の部分型）
- `models:downloadProgress` 送信 payload を `ModelDownloadProgressEvent` で型付け
- 検証: `npm run verify`（tsc clean + 226 tests）/`npm run build` 共に通過
- ~~既知の残課題: `models:removeModel` の実引数はモデルIDではなくモデルルートパス~~
  → `c2e868d` で修正（getModelPath を models--<org>--<name> へ + main 側ガード）

### Phase T1: 録音周りのテスト拡充（v2改修計画の前倒し安全網）

- 過去の実害（exe誤起動・レンダラ飽和・manifest番号ズレ・WS障害）を踏まえ、
  録音パイプラインの振る舞いを担保するテストを追加（226 → 269 tests）
- `tests/unit/RecordingContext.test.tsx`（10件）:
  AudioWorkletRecordingService / AdvancedRecordingFileService をモック化し、
  開始→チャンク保存→文字起こし追記→停止の全経路を検証。
  「保存失敗・文字起こし失敗でも録音は継続する」不変条件を固定
- `tests/unit/transcriptionWebSocket.test.ts`（12件）:
  FakeWebSocket で接続・送信形式・chunkNumber 紐付け・切断・再接続を検証。
  chunkNumber 欠落時は「推測しないで onError」になることを固定
- `tests/unit/fileLibrary.test.ts`（16件）:
  分類・ペアリング（純粋関数）+ listFiles を実 tmp ディレクトリで統合検証
- `tests/unit/modelRemove.test.ts`（5件）:
  removeModel バグの回帰防止（renderer のパス解決 + main の rm ガード）
- 検証: `npm run verify`（tsc clean + 269 tests）通過

### Phase T2: Electron 28(EOL) → 45.3.2 更新

- electron: `^28.1.0` → `^45.3.2`（Node 22 / Chromium 同梱の最新安定）
- electron-builder: `^24.13.3` → `^26.18.0`（新 Electron とのパッケージング互換）
- API 追従（影響箇所は2箇所のみ）:
  - `console-message`: 位置引数 → イベントオブジェクト形式（E35 非推奨・E47 削除予定）
  - `crashed` イベント → `render-process-gone`（E33 非推奨・削除済み）
- 検証: tsc clean / 269 tests / build / 起動スモーク
  （レンダラー描画・ファイル一覧・Whisper サーバー自動起動まで実動作確認）
- 残課題:
  - `npm audit` 62件（5 critical）は推移的依存由来が中心。別途棚卸し要
  - KamoX 実機 E2E は未実行。録音・デスクトップ音声の実機確認を推奨
  - macOS で desktopCapturer 音声を使う場合は Info.plist に
    `NSAudioCaptureUsageDescription` が必要（E39 〜。Windows 主体なら後回し可）
  - `ws` パッケージは Node 22 のネイティブ WebSocket で置き換え可能（任意）

## 4b. v2 改修計画（doc/KoeNote v2 改修計画.txt の実施状況）

### Phase 0: 設計（完了）

- `001410e` `doc/v2-phase0-design.md` — v2 アーキテクチャ・スキーマ・互換ポリシーの設計
- `51d9cc5` 未決事項を確定:
  - session-id: `YYYYMMDD_HHMMSS_<rand4>`
  - desktop 個別トラック → Phase 2（スキーマは `sources[]` で拡張余地あり）
  - renderer→main→WS 移行 → Phase 2（Phase 1 は既存 WS を継続利用）
  - WAV サンプルレートは設定で選択可能
  - lamejs はエクスポート用途のみに縮小
- `3e1cc9f` `doc/research-speechcpp.md` — speech.cpp スパイク調査
  （OpenAI 互換 HTTP で TranscriptionEngine ポートに適合することを実測確認。
  parakeet-ja q8_0 で 3s チャンク HTTP 往復 ~200ms）

### Phase 1: 録音・保存基盤（完了）

| Step | 内容 | 状態 |
|---|---|---|
| 1 | `shared/session.ts` + `shared/transcript.ts`（`4f54987`、+41 tests） | 完了 |
| 2 | main 側 fs `sessionStore.ts` + `sessions:*` IPC | 完了（下記） |
| 3 | renderer `IpcSessionStore` + RecordingContext を usecase 経由に | 完了（下記） |
| 4 | fileLibrary を sessions/ 読み対応に拡張 | 完了（下記） |
| 5 | 旧書き込み経路（AdvancedRecordingFileService）削除 | 完了（下記） |

#### Step 2 の内容

- `src/main/services/sessionStore.ts` — Electron 非依存の fs 実装（rootDir 注入）。
  チャンク tmp→rename・session.json 原子書き込み・ID 検証（SAFE_ID）・
  読み出し時の interrupted 正規化（クラッシュ復旧）
- `src/main/ipc/sessions.ts` — `sessions:create/appendChunk/update/saveTranscript/
  list/load/loadTranscript` の7チャンネル（typed `handle()` 契約準拠）
- `src/shared/ipcContract.ts` — 上記契約 + `SessionAppendChunkRequest` /
  `SessionUpdateRequest`
- `src/shared/types.ts` / `src/preload/api.ts` — `session*` メソッド追加。
  chunk の data は renderer 側 Blob/ArrayBuffer → wire 上 Uint8Array に preload で変換
- `tests/unit/sessionStore.test.ts` — 23 tests（作成・一覧・連番・複数ソース・
  transcript roundtrip・パストラバーサル拒否・破損スキップ・interrupted 正規化）
- 実装中に検出・修正したバグ:
  - 読み出し正規化が書き込み経路に漏れて state を interrupted 汚染する
    → `loadSessionRaw`（内部用）と `loadSession`（正規化）を分離
  - `appendSessionChunk` の戻り値が Windows で `\` 区切りになる
    → POSIX 相対パスで返すよう修正
- 検証: `npm run verify`（tsc clean + 333 tests）・`npm run build` 通過

#### Step 3 の内容（dual-write 移行）

- `features/recording/ports/SessionStore.ts` — 永続化ポート（注入用 IF）
- `features/recording/usecases/RecordingSession.ts` — Electron 非依存の
  オーケストレーション。chunk offset/duration の連続採番、
  タイミング未到着の transcription 結果のペンディング→後追い、
  finalize で transcript completed + セッション締め
- `features/recording/services/IpcSessionStore.ts` — ポートの実装
  （window.electronAPI の session* を呼ぶ）
- `RecordingContext` — 録音開始時に RecordingSession を起動し、
  chunk/transcription/stop を旧 manifest 経路と並走して書く（dual-write）。
  旧経路は Step 4（library の sessions 読み対応）→ Step 5 で削除する
- `tests/unit/recordingSession.test.ts` — 8 tests（インメモリ SessionStore 注入）
- `tests/unit/RecordingContext.test.tsx` — +7 tests（IpcSessionStore モック化し
  セッション呼び出し・失敗時の録音継続を検証）
- 実装中に検出・修正したバグ:
  - startRecording 末尾の `errors: []` リセットが開始処理中に記録した
    エラー（セッション作成失敗等）を消していた
    → 開始時に先にクリアし、末尾は prev.errors を引き継ぐよう修正
- 検証: `npm run verify`（tsc clean + 348 tests）・`npm run build` 通過

#### Step 4 の内容（sessions/ の読み対応）

- `shared/types.ts` — `AudioFile` に `isSession` / `sessionId` を追加
- `sessionStore.ts` — `readSessionAudio(dir)` 追加。再生用にチャンクを結合:
  - mp3 はそのまま連結、wav は 44byte ヘッダを後続チャンクから除去し
    PCM 連結 + 先頭 RIFF ヘッダのサイズを書き換え
- `fileLibrary.ts` — `listFiles` で `<workspace>/sessions` を `listSessions` で走査し、
  セッションを `AudioFile`（`isSession: true`、filepath=セッションディレクトリ、
  transcript 参照からは `transcripts/<id>.json` の絶対パス）として旧形式と混在ソート
- `ipc/files.ts` — `file:loadAudio` がディレクトリを検出したら `readSessionAudio` で
  再構築し `data:<mime>;base64,...` を返す
- `ipc/transcription.ts` — `transcription:load` が `.json` を検出したら
  `parseTranscript` で読み `TranscriptionFile` 形に変換（renderer は既存型のまま）
- `MetadataParser.ts` — `parseTranscriptionFile` が `.json` 対応。
  v2 セグメントは実値の start/end をそのまま使い表示セグメントへ変換
- テスト: `fileLibrary.test.ts` +3（セッション列挙・transcript ペア・旧形式と並存）、
  `sessionStore.test.ts` +3（mp3 連結・wav ヘッダ書き換え・空セッションでエラー）
- 検証: `npm run verify`（tsc clean + 354 tests）・`npm run build` 通過

#### Step 5 の内容（旧書き込み経路の削除）

- `RecordingContext` — dual-write を解除し v2 セッションのみに:
  - `AdvancedRecordingFileService`（saveChunk / appendTranscription /
    updateTranscriptionInManifest / ensureManifest）の呼び出しを全廃
  - 旧 trans.txt ヘッダ用の補助 ref（chunkSizes / segmentCount / startedAt）を削除
  - `recordingFile`（録音中マーカー）はセッション ID を表示名にし
    `isSession`/`sessionId` を付与。transcriptionPath は
    `RecordingSession.transcriptFile`（`transcripts/live-001.json`）を返す
  - session.json の meta は `legacyBaseName` → `displayName` に改称
- `AdvancedRecordingFileService.ts` + そのテスト（17件）を削除
- `file:appendToPath` IPC を全層から削除（旧経路専用だった）:
  ipcContract / ipc/files.ts / preload api.ts / types.ts ElectronAPI /
  モック2箇所
- 残したもの: `recordingManifest.ts` / `transcriptFile.ts`（旧形式の読み出し
  SSOT。書き込みヘルパーはテストのフィクスチャ用途で残置）、
  `transcription:exists/getPath`（旧形式の read 経路）
- `RecordingContext.test.tsx` — fileService モックを除去し、
  セッション経路の不変条件で再構成（16 tests）
- 検証: `npm run verify`（tsc clean + 336 tests）・`npm run build` 通過

#### KamoX E2E の v2 対応 + 実機検証（Step 5 の実機担保）

- `scripts/kamox-e2e.mjs` を v2 セッション形式に更新:
  - 検証対象を `<base>.mp3/.trans.txt/.manifest.json/.chunks/` から
    `sessions/<id>/session.json` + `audio/<src>/chunk_NNN.*` + `transcripts/*.json` へ
  - session.json（state/duration/endedAt）、チャンク実在+宣言バイト数一致、
    offset 単調増加、transcript の status/model/セグメント実値タイムスタンプを検証
  - 無音仕様は「セグメント0件の completed transcript + サーバー無音ログ」で判定
  - cleanup はセッションディレクトリ単位
- **実機で発見・修正した重大バグ（単体テストでは検出不能）**:
  - preload の `Buffer.from(...)` が `Buffer is not defined` で常時失敗。
    Electron 45 の sandbox/contextIsolation では preload に Buffer グローバルが
    存在しない（T2 更新時の潜伏バグ。saveFile/saveFileToPath も同時に壊れていた）
    → `new Uint8Array(...)` に全面置換
  - `instanceof Blob` も contextBridge の realm 境界で false になる
    → `arrayBuffer()` 有無の duck-typing に変更（上記と併せて修正）
  - ユニットテストは window.electronAPI をモックするため preload 層を
    通らず検出不能だった → 実機 E2E が唯一の検出経路だった
  - `logger.error(msg, new Error(m))` が `"error":{}` と空洞化していた
    → メッセージを文字列へ埋め込むよう修正
- 実機結果: **14 pass / 0 fail**（15秒 desktop 録音 → 4 チャンク +
  3 セグメントの transcript を検証）
  - 残 WARN: 旧録音のチャンク詳細パネルが開けない（file-list-item クリック
    セレクタの既知の不安定。新規 v2 セッション検証とは無関係）

### Phase 2 Step 1: ライブ文字起こしの renderer→main→WS 移行（実施）

Phase 0 設計の決定どおり、録音中の逐次文字起こしが持っていた
renderer→WS 直結を廃止し、WS を main 側に移した。

- `src/main/services/liveTranscription.ts`（新規）:
  `LiveTranscriptionEngine` — 永続 WS + `transcribe_chunk` プロトコル。
  `createSocket` 注入で Electron/ws 非依存にテスト可能。
  旧実装の不変条件を継承（chunkNumber 必須・推測紐付けしない、
  5MB 上限、再接続 5 回/2 秒間隔、code=1000 は再接続しない）。
  `language` は引数化（旧実装は 'ja' 固定だった）。
- `src/main/ipc/liveTranscription.ts`（新規）:
  `transcription:connect / sendChunk / disconnect` の3 invoke +
  push 4イベント（`transcription:connection/result/progress/error`）。
  push は `event.sender` を捕捉し `isDestroyed()` ガード付きで送信。
  `before-quit` で `disposeLiveTranscription()` を呼び後始末。
- `src/renderer/features/recording/services/IpcTranscriptionEngine.ts`（新規）:
  旧 `TranscriptionWebSocketService` と同じ面（connect /
  sendChunkForTranscription / disconnect）を持つ薄いアダプタ。
  AudioWorkletRecordingService は差し替えのみで動作。
- 削除: `TranscriptionWebSocketService.ts` + `transcriptionWebSocket.test.ts`
  → `tests/unit/liveTranscription.test.ts`（ws 互換 FakeSocket で 16 tests）
  に移植。`extractText` は main 側へ移管。
- preload: Blob→Uint8Array 変換が3箇所目になったため `toUint8Array` に集約。
- これで文字起こしエンジンが全て main 側に統一され、speech.cpp アダプタ
  （Phase 3）を追加する際も同じ IPC 面で差し替え可能になった。
- 検証: tsc clean / **340 tests** 全通過 / build OK（警告は既知のみ）
- 実機検証: KamoX E2E **14 pass / 0 fail** — 新経路
  （renderer→IPC→main→WS）でライブ文字起こし動作を確認
  （3セグメント実テキスト取得、transcript completed）

### Phase 2 Step 2: post 文字起こしパイプライン + キュー（実施）

live（Step 1）と post（録音後）を分離し、post は直列キュー化した。
Whisper サーバーは1リクエストずつしか裁けないため直列化が必須。

- `src/shared/transcriptionJob.ts`（新規）: ジョブ共有型
  （target = file | session、status = queued/running/completed/failed/cancelled、
  session 完了は transcriptId、file 完了は result を保持）
- `src/main/services/transcriptionQueue.ts`（新規）: Electron 非依存の
  直列 FIFO。executor 注入・失敗分離・queued のみ cancel・onUpdate 通知
- `src/main/services/postTranscription.ts`（新規）: executor。
  - file 対象 → `transcribeAudioFile`（旧 speech:transcribe の
    transcribe_file リクエストを抽出したもの）→ job.result で返す
  - session 対象 → チャンク順に文字起こしし、
    `audioOffsetSeconds + segment.start` の実値タイムスタンプを持つ
    `transcripts/post-NNN.json` を saveSessionTranscript で保存。
    途中失敗は部分結果を failed で残してジョブは failed にする
- `src/main/ipc/transcriptionJobs.ts`（新規）:
  `transcription:enqueueJob / listJobs / cancelJob` +
  push `transcription:jobUpdate`（mainWindow へブロードキャスト）
- `speech:transcribe` 廃止: 呼び出し元だった PlayerCard は
  `PostTranscriptionClient.transcribeFileAndWait`（enqueue→jobUpdate待ち）
  へ移行。post の入口がキューに一本化
- `src/renderer/features/transcription/services/PostTranscriptionClient.ts`
  （新規）: キュー待ちクライアント。`enqueueSessionTranscription` で
  セッションの post 文字起こしも登録可能（UI は後続ステップ）
- 検証: tsc clean / **353 tests** 全通過 / build OK
- 実機検証: KamoX E2E **14 pass / 0 fail**
- テスト: `transcriptionQueue.test.ts`（直列・失敗分離・cancel・通知、8件）、
  `postTranscription.test.ts`（offset 実値・post-NNN 採番・部分失敗、5件）

### Phase 2 Step 3: 複数 transcript 選択 + 再文字起こし UI（実施）

- `PlayerTabData.sessionId` を追加し `LeftPanel` → `createTab` → `PlayerCard`
  へセッションIDを通す
- PlayerCard の文字起こしセクションに「transcript セレクタ + 再文字起こし
  ボタン」を追加（`session-transcript-controls` / `transcript-select` /
  `retranscribe-button`）。選択は `sessions/<id>/transcripts/<tid>.json` を
  `file:read` + `MetadataParser`（v2 JSON 対応済み）で表示。再文字起こしは
  `enqueueSessionTranscription`（post キュー）で `post-NNN.json` を追加保存し、
  完了した `transcriptId` を自動選択して一覧をリロード
- **修正したバグ 2 件**（実機 E2E で発見）:
  1. `LeftPanel` が `checkTranscriptionExists`（`<base>.trans.txt` 探索）で
     セッションの `hasTranscriptionFile`/`transcriptionPath` を上書きし、
     セッションの transcript がプレイヤーに届かなかった → セッションは
     `listFiles` 側の解決済み値を使うよう修正
  2. `PlayerCard` の `updateTab` が `data` を再構築する際に `sessionId` を
     落としていた（マウント時の永続化で消失）→ `sessionId` を保持
- テスト: `postTranscriptionClient.test.ts`（9件: enqueue 引数・jobUpdate
  待機・他ジョブ無視・failed/cancelled reject・中間状態で未解決）
- 検証: tsc clean / **362 tests** 全通過 / build OK
- 実機検証: KamoX E2E **18 pass / 0 fail** — セッションを検索→開く→
  コントロール表示→再文字起こし実行→`post-001.json` 生成→session.json に
  live+post の 2 参照→セレクタに post-001 反映まで確認
- E2E スクリプト改善:
  `element()` が playwright click の成功時 `data` 無しを返すのを失敗扱い
  していたバグを修正、`timeout` を payload に渡すよう修正、1000件超の一覧を
  `has-text` で探さず検索バーで絞り込む方式に変更（検索フィルタは後処理で
  クリア）、別タブ残留時に録音タブへ遷移するフォールバック追加

### Phase 2 Step 4: separate トラック録音（マイク+デスクトップ個別）（実施）

- 録音ソースに `'separate'` を追加（設定のソース選択で mix と並んで選べる）
  - `mix`: 従来どおり AudioMixingService で1トラックに混合
  - `separate`: マイク・デスクトップを別パイプラインで録音し、
    セッションの `sources[]` に2件記録。**両トラックを個別にライブ文字起こし**する
- **ライブ文字起こし IPC の多重化**: `transcription:connect/sendChunk/disconnect`
  に `connectionId` を追加（既定 `'default'` で後方互換）。main 側は
  `Map<connId, LiveTranscriptionEngine>`、push イベントに `connectionId` を
  付けて返し、`IpcTranscriptionEngine` は自分の接続のイベントだけ拾う
- `RecordingSession`（usecase）をマルチソース化: config は `sources[]`、
  `appendChunk/appendTranscription` が `sourceId` 第1引数を取り、
  offset/timings/transcript/pending はソースごとに独立採番。
  transcript ID は単一ソース `live-001`、複数は `live-<sourceId>`
- `RecordingContext` をパイプライン Map 化: separate では
  microphone/desktop の2サービスを作り connectionId=sourceId で開始。
  1ソースの開始失敗は他ソースを止めない（全滅時のみ例外）。
  統計は合算・音量は最大値、エラーに `[sourceId]` タグ
- `TranscriptChunkRow` にソースバッジ（separate 時のみ表示）
- テスト: recordingSession.test.ts を新 API に更新 + マルチソース
  describe（独立 offset・ソース別 transcript・片側 transcription 無効、5件追加）
- 検証: tsc clean / **368 tests** 全通過 / build OK
- 実機検証: KamoX E2E **35 pass / 2 fail（いずれも既知の無関係項目）** —
  separate 10秒録音で `sources=2(desktop+microphone)`、両ソースに実チャンク
  3件ずつ、`live-desktop.json`（1セグメント実テキスト）と
  `live-microphone.json`（completed・無音のため0セグメント=仕様どおり）を確認
- E2E スクリプト拡張: `checkRecording` をパラメタ化して separate パスを追加
  （`KAMOX_E2E_SEPARATE=0` で無効化可能）、`verifySessionChunks` は全有効
  ソースを検証、`verifyTranscriptJson` は全 transcript 参照を検証

### Phase 2 Step 5: WAV 実フォーマット化 + サンプルレート可変（実施）

- **発見**: 従来 `format: 'wav'` は見た目だけで実際は lamejs が mp3 を書き、
  WAV ヘッダも 44100 固定だった。Phase 0 決定どおり WAV を実フォーマット化
- `shared/audioFormat.ts`: `WAV_SAMPLE_RATES`（16000/22050/44100/48000）、
  `DEFAULT_WAV_SAMPLE_RATE`、線形補間の `resampleFloat32` を追加
- `AudioWorkletRecordingService.setOutputFormat(format, wavSampleRate)`:
  WAV 時は lamejs を使わず PCM Int16 化→必要時リサンプル→RIFF ヘッダ
  （選択レートを書き込む）で Blob 化。MP3 時は従来どおり
- `RecordingContext`: `wavSampleRate` 設定を配線し、session の encoding に
  実レートを記録。**duration モードのチャンク閾値を
  `chunkBytesForDuration(chunkDuration, format, encoding)` に修正**
  （従来は UI の KB 表示値 `chunkSize` をそのまま閾値にしていて、WAV だと
  約1/5.5の短さになるバグがあった）
- `AdvancedRecordingCard`: WAV 選択時のみサンプルレートのセレクトを表示
- テスト: `audioFormat.test.ts` にリサンプル・レート別 bytesPerSecond を追加
  （25件）、RecordingContext テストの閾値期待値を実フォーマット計算に更新
- 検証: tsc clean / **377 tests** 全通過 / build OK
- 実機検証: KamoX E2E に WAV パス追加 — 16kHz WAV 7秒録音で
  RIFF/WAVE ヘッダ・`sampleRate=16000`・chunk が正確に 3.0秒分
  （96,048B）・`format=wav` が session.json に記録されることを確認
  （**45 pass / 2 fail** — 失敗はスクリプト側バグ修正済みと既知の
  チャンク詳細パネル問題のみ）

### 既知課題の修正（実施、E2E 47 pass / 0 fail）

- **チャンク詳細パネル E2E FAIL の解消**: 実害ではなく E2E スクリプト側の
  文字化けだった（`'Phase E 引入前の録音です'` を探していた。UI 実文言は
  `'Phase E 導入前の録音です'`）。日本語文言の一致ではなく
  `chunks-panel__notice` class 判定に変更 → 実機で PASS を確認
- **KB ヒントの実フォーマット化**: `AdvancedRecordingCard` の
  `≈N KB` 表示と `chunkSize` 設定値が MP3 固定だったのを、
  `chunkBytesForDuration(duration, format, encoding)` で計算する
  `chunkKb` ヘルパーに置換（WAV 選択時は選んだサンプルレートを反映）
- **`stop()` の最終 Blob 空返しを修正**: emit 済みチャンクを
  `emittedChunks` に参照保持し、MP3 は Blob 連結、WAV は各チャンクの
  44B RIFF ヘッダを剥がして PCM 連結＋ヘッダ再構成
  （`combineWavChunks`。ヘッダ生成は `buildWavHeader` に共通化）
- 検証: tsc clean / 377 tests 全通過 / build OK /
  **KamoX E2E 47 pass / 0 fail**（全検証項目クリア）

### Phase 3 Step 1: speech.cpp post 文字起こし（実施、E2E 実機検証済み）

- `src/shared/speechCpp.ts`: エンジン/モデルカタログ・ポート定数・型
- `src/main/services/speechCppServer.ts`: `SpeechCppServerService` —
  `speech serve` 子プロセスの起動/停止/モデル切替。`SPEECH_CPP_PATH` または
  PATH 上のバイナリを解決。Windows の `taskkill` を `killProcess` 注入可能にして
  テスタブル化
- `src/main/services/engines/speechCppPost.ts`: `SpeechCppPost` アダプタ —
  OpenAI 互換 `/inference` の verbose JSON を共有 `TranscriptionResult` に写像
- `postTranscription.ts`: executor が `job.engine` で faster-whisper /
  speech.cpp を振り分け（post の最小単位 `transcribeFile` の面は共通）
- `PlayerCard`: `.engine-select` でエンジン/モデルを選んで再文字起こし。
  `enqueueSessionTranscription` に engine を通す
- テスト: `speechCppPost.test.ts`（応答写像・エラーマッピング・WAV 限定）、
  `speechCppServer.test.ts`（起動・モデル切替・バイナリ解決）、
  `postTranscription.test.ts` にエンジン振り分けを追加 → **395 tests**
- 実機検証: `SPEECH_CPP_PATH` + `KAMOX_E2E_SPEECHCPP=1` で WAV セッションに
  speech.cpp post を実行 — `engine=speech.cpp` / 3セグメント生成を確認

### Phase 3 Step 2: speech.cpp モデル管理（Model Registry + DL/削除）

- `src/shared/speechCpp.ts`: CLI カタログ由来の `SpeechCppModelInfo` /
  `SpeechCppPullProgressEvent` 型を追加（静的フォールバックカタログは維持）
- `src/main/services/speechCppModels.ts`: `SpeechCppModelService` —
  - `listModels`: `speech models --json` を実行し `task=recognition` の
    モデルのみ抽出（名前・ラベル・サイズ・型・言語・fetched 状態）
  - `pull`: `speech pull <model>` を spawn。stderr の進捗行
    （`X MB of Y MB, Z%, S MB/s`）をパースして
    `speechCpp:pullProgress` イベントとして通知（`\r`/`\n` 両区切り対応）。
    同一モデルの重複 pull は拒否、部分ファイルは残して再開可能
  - `cancelPull`: Windows は `taskkill /pid /f /t`、他は `SIGTERM`。
    キャンセルはエラーではなく `done.cancelled` として正常解決
  - `remove`: `speech rm <model>` で削除
  - バイナリ不在時は `SERVER_UNAVAILABLE` で reject（DI でテスタブル）
- `src/main/ipc/speechCppModels.ts`: 4 チャネル登録
  （`speechCpp:listModels` / `pullModel` / `cancelPull` / `removeModel`）+
  `speechCpp:pullProgress` プッシュイベント
- `src/preload/api.ts` + `src/shared/ipcContract.ts` + `types.ts`:
  型付き IPC メソッドとイベント購読を追加
- `src/renderer/features/models/SpeechCppModelManager.tsx`:
  設定→モデル管理タブに speech.cpp セクションを追加
  （既存 `.model-downloader` スタイル流用）。installed バッジ /
  Download / 進捗バー+速度 / Cancel / Remove / エラーバナー
- `PlayerCard`: speech.cpp 選択時は `speechCppListModels` の fetched
  モデルのみを再文字起こし候補に（未取得モデルの暗黙 DL を防止。
  一覧取得失敗時は静的カタログにフォールバック）
- `.gitignore`: `models/` → `/models/`（無指定パターンが
  `src/renderer/features/models/` 配下の新規ファイルも無視していたため修正）
- テスト: `tests/unit/speechCppModels.test.ts` 12件
  （list 解析/フィルタ・バイナリ不在・pull 進捗/失敗・重複拒否・
  キャンセル正常解決・remove）→ **407 tests**
- 実機検証: KamoX + `SPEECH_CPP_PATH` で設定 UI を操作 —
  一覧 7 モデル表示・installed バッジ・Download→進捗バー表示・
  Cancel→エラーなしで復帰（ログ: `pull` → `pull 中断` → `pull 中断済み`）

### チャンク詳細パネル loading 固着への防御 + E2E タブ遷移修正

- `RecordingChunksPanel`: IPC 読み込みに 10秒タイムアウトを追加
  （`Promise.race`）。IPC が解決しない場合に `--muted` のまま固まらず
  エラー状態へ遷移する
- `kamox-e2e.mjs`: プレイヤータブがアクティブで録音タブが無い場合に
  Welcome タブへ戻って `.action-card.success` を開くフォールバックを追加
- 検証: **KamoX E2E 50 pass / 0 fail**（チャンク詳細パネル含む全項目）

### チャンク詳細パネルの manifest 読み込みループ修正（根本原因）

- 症状: レガシー録音を開くと `file:read`（manifest/transcript）が
  毎秒10回以上連打され（累計48,000回超確認）、パネルが loading 固着する
  間欠不具合。2 経路（削除済みセッション・レガシーファイル）が交互に
  読まれることから props が 2 状態間で振動していると特定
- 原因: `PlayerCard` の tab 状態更新 effect が `updateTab` を無条件に
  dispatch していた。`updateTab` → tabs 更新 → `createTab` 等の
  `useCallback([tabs])` が新参照化 → contextValue 再生成で全消費者が
  再描画し、`data` ↔ ローカル state の往復で永久ループになり得た
- 修正:
  1. `PlayerCard` の `updateTab` に **no-op ガード**を追加 —
     書き込む `nextData` が `data` と全項目同値、かつタブ `status` も
     同じなら dispatch しない（`transcriptionText` は `PlayerTabData`
     未宣言の補助フィールドのため `unknown` 経由で比較）
  2. `RecordingChunksPanel` の reload を **100ms デバウンス** —
     props が短時間に振動しても直前の値だけで IPC を発行する
- 効果: レガシーファイルを開いた際の manifest 読み込みが 1 回で停止、
  パネルが `chunks-panel__notice`（「Phase E 導入前の録音です」）を
  正常表示することを実機確認
- 検証: tsc clean / 407 tests / **KamoX E2E 47 pass / 0 fail**

### Phase F2: 欠けチャンクの再文字起こし（session-fill）（実施）

- 目的: live 文字起こしで欠けたチャンク（送信失敗・サーバー未応答等）
  だけを後から文字起こしし、live transcript にマージして穴を埋める。
  全ファイル再文字起こし（post-NNN）と違い既存 transcript を更新する
- shared（`transcript.ts`）:
  - `missingLiveChunkNumbers(chunkCount, segments)` — チャンク番号は
    1始まり（`source.audio.chunks` の配列 index+1）
  - `mergeTranscriptSegments(transcript, additions)` — 開始位置順に
    ソートして `seg-NNNN` を採番し直す（中挿し対応）
- `transcriptionJob.ts`: 対象に `session-fill` を追加
  （`{ sessionId, sourceId?, transcriptId }`）
- main（`postTranscription.ts`）: executor に `fillMissingChunks` を追加
  - `transcribeFile` を欠けチャンクだけに適用し、
    `chunk.audioOffsetSeconds + segment.start` で座標合わせ
  - 途中失敗は埋まった分だけ保存してからジョブ失敗（リトライで続き）
  - post-NNN は作らず対象 transcript をその場更新
- renderer（PlayerCard）: 選択中 transcript が mode=live で欠けがあれば
  `欠け N チャンクを補完` ボタンを表示（選択中のエンジンで補完。
  jobUpdate 完了後に transcript を再読み込み）
- IPC 追加なし — `transcription:enqueueJob` の target union がそのまま通る
- テスト: transcript.test.ts +7件、postTranscription.test.ts +4件
  （マージ順/採番・欠けなしno-op・途中失敗の部分保存・transcript 不在）
- 検証: tsc clean / **418 tests** 全通過 / build OK
- 実機検証: **KamoX E2E 55 pass / 0 fail** — 無音録音で欠け4件を
  ボタン表示 → session-fill 完了 → live transcript が completed・
  採番正常のまま維持されることを確認

### Phase F3: セッション音声の単一ファイル書き出し（実施）

- 目的: v2 セッションの不変チャンク群から、再生・配布可能な
  単一の MP3/WAV ファイルを再構成して任意パスへ書き出す
- main（`sessionStore.ts`）: `exportSessionAudio(sessionDirPath, destPath, sourceId?)`
  - `readSessionAudio` に `sourceId` を追加（separate 録音の個別トラック選択）
  - MP3 はフレーム連結、WAV は先頭 44B RIFF ヘッダを保持して PCM 結合＋
    RIFF/data サイズ再計算（F2 以前からの既存アルゴリズムを再利用）
  - `${destPath}.tmp` へ書いてから rename（atomic write）
  - 書き出し先はワークスペース外も許可（export は意図的な外向き操作。
    セッション側は `resolveWithinRoot(sessionsRoot(), sessionId)` で保護）
- main（`ipc/dialog.ts`）: `dialog:saveFile`（保存先選択ダイアログ）
  - `KOENOTE_E2E_SAVE_DIR` 指定時は `<dir>/<既定名>` を返す E2E ハッチ
    （ネイティブダイアログは自動化できないため）
- main（`ipc/sessions.ts`）: `sessions:exportAudio(sessionId, sourceId, destPath)`
  → 書き込みバイト数を返す
- renderer（PlayerCard）: `音声を書き出し` ボタン
  - separate セッション（有効ソース >1）ではトラック選択セレクトを表示
  - 既定ファイル名: `<sessionId>[-<sourceId>].<format>`
  - 完了時に `NN KB を書き出しました` を表示
- テスト: sessionStore.test.ts +7件（MP3連結・WAVヘッダ補正・
  sourceId 選択・未知ソース/セッションのエラー・親dir自動作成・tmp残存なし）
- 検証: tsc clean / **425 tests** 全通過 / build OK
- 実機検証: **KamoX E2E 61 pass / 0 fail** — 単一ソース mp3
  （235,729B）と separate セッションの desktop トラック
  （144,195B）の書き出しを実機確認。speech.cpp post も同時 PASS
- ついでに修正: `SPEECH_CPP_PATH` がディレクトリなら `speech.exe` を
  補完（誤指定で spawn ENOENT になるのを防止）。spawn 失敗時は
  「起動がタイムアウト」ではなく spawn エラー内容をそのまま報告
- E2E 側の競合修正: `verifySessionJson`/`verifyTranscriptRef` が
  finalize 前に読んで `state=recording`/`status=running` で落ちる
  ことがあったため、最大15秒ポーリングに変更

### speech.cpp: mp3 録音の post 対応（実施）

- 目的: speech.cpp は WAV 入力のみのため、これまで mp3 セッション
  （=ほぼ全録音）では post 文字起こしが使えなかった
- `main/services/audioConvert.ts`（新規）: `mp3FileToWav16k` —
  `mpg123-decoder`（wasm 内蔵、外部バイナリ不要）でデコード →
  ステレオ平均でモノラル化 → `resampleFloat32` で 16kHz →
  `float32ToWav16`（shared に追加）で PCM16 WAV 化。
  デコーダは遅延シングルトン
- `speechCppPost.ts`: 入力が .wav 以外なら変換してから送信
  （アップロード名も `.wav` に付け替え）。変換失敗は
  `INVALID_ARGUMENT`（サーバーは起動しない）。
  `deps.convertToWav` で変換関数を注入可能
- `speechCppServer.ts`: `SPEECH_CPP_PATH` がディレクトリなら中の
  `speech.exe` を補完。spawn 失敗時は「タイムアウト」ではなく
  spawn エラー内容をそのまま報告するよう修正
- テスト: audioConvert.test.ts +4件（lamejs→mpg123 実物往復・
  ヘッダ/クリップ・非 mp3 拒否）、speechCppPost.test.ts +2件
- 検証: tsc clean / **430 tests** 全通過 / build OK
- 実機検証: **KamoX E2E 62 pass / 0 fail** — mp3 セッションで
  speech.cpp post が post-002.json（4セグメント）を生成

### speech.cpp: 配布同梱 + モデル切替（実施）

- **同梱**: `speech-bin/`（gitignore + README + `npm run fetch:speech-bin`
  で GitHub Releases から取得）。`speech.exe` 単体で動作確認済み
  （speech.dll は C API 向けで不要）。electron-builder の
  extraResources で `resources/speech-bin/` に同梱
- **バイナリ解決順**: env → `resourcesPath/speech-bin`（パッケージ）→
  `projectRoot/speech-bin`（開発）→ PATH
- **実機で発見・修正した重大バグ（ポート競合の誤認）**:
  固定ポート 8780 で起動していたため、別インスタンスのサーバーが
  残っていると health() がそちらに ok をもらい「準備完了」→
  他者のサーバーに POST → model_not_found や誤モデル採用が発生
  - 修正: 自分のサーバーは `--port 0`（OS 空きポート）で起動し、
    `Ready at http://127.0.0.1:<port>` 行から実ポートを取得。
    POST 先は `getBaseUrl()` 経由で起動後に取る
  - 外部サーバー採用はバイナリ無し時のみ + `/v1/models` で
    serve 中モデルを検証（別モデルなら明示エラー）
- **model フィールド問題**: POST の `model` はカタログ名でなく
  内部名を要求する（qwen3-asr-0.6b → Qwen3-ASR-0.6B）。
  serve は recognition 1モデルのみなので **model を省略**する方式に変更
- **検証**: typecheck clean / **434 tests**（+4: Ready行ポート・
  動的 URL・外部サーバー3パターン）
- **実機検証（electron-builder --dir パッケージ + CDP）**:
  外部 parakeet サーバーが 8780 に残った状態で、パッケージ版が
  自ポート 58296/58303 で parakeet→qwen3 切替 post を両方 completed。
  qwen3-asr-0.6b（842MB）の pull も実機確認
- ついでに修正: tsconfig.test.json の残存エラー9件
  （pid readonly・spawnFn 型・TranscriptionResult 形）

### E2E の CI 組み込み（実施）

- `scripts/e2e-run.mjs`（新規）: `npx kamox electron` 起動 →
  /status 応答待ち（最大180秒）→ kamox-e2e.mjs 実行 →
  プロセスツリー終了まで自動化したオーケストレータ。
  `npm run e2e` でローカル/CI 同一手順。
  （`process.exit` は finally を走らないため exitCode を
  持ち出して cleanup 後に exit — 初版は KamoX が孤児化した）
- `.github/workflows/ci.yml`（新規）: windows-hosted で
  typecheck → vitest → build → fetch:speech-bin →
  electron-builder --dir → 同梱確認（speech.exe が
  resources/speech-bin/ にあること）
- `.github/workflows/e2e.yml`（新規）: workflow_dispatch +
  self-hosted runner（ラベル koenote-e2e）。実音声デバイス・
  whisper・録音先依存のため GitHub-hosted では不可。
  runner 登録手順は workflow コメントに記載
- `checkServer` をポーリング化（最大90秒）— 新規起動直後は
  状態が starting のままで即 FAIL する競合を解消
- Playwright E2E（tests/e2e/）は旧 UI 前提で陳腐化。
  KamoX E2E が実カバレッジのため CI 対象外とした

### TTS フィクスチャによる文字起こし精度検証（実施）

- edge-tts（無料・神経音声・ja-JP-NanamiNeural）で8種の
  テキストを音声化 → `tests/fixtures/tts-audio/*.mp3`
  （日常文/ニュース/数字/技術語彙/英語混じり/長文/
  同音異義語/口語フィラー、合計 ~700KB・コミット済み）
- `tests/helpers/asrText.ts`: CER 用正規化（漢数字→算用数字、
  NFKC、句読点/記号/空白除去、小文字化）+ Levenshtein
- `tests/integration/ttsAccuracy.test.ts`（node 環境）:
  main サービスを直接使い TTS_ENGINES でエンジン切替。
  サーバー未起動/バイナリ無しは自動 skip。
  `npm test` に混ざるが環境が無ければ全 skip で無害
- 代替正解: `<id>.alt<N>.txt` で表記揺れを許容
  （04-technical の ASCII/カタカナ）、min CER 採用

**精度実測（edge-tts 音声、正規化後 CER）**:

| ケース | kotoba-whisper(small) | parakeet-0.6b | qwen3-asr-0.6b |
|---|---|---|---|
| 01-daily | 11.6% | 0.0% | 0.0% |
| 02-news | 3.1% | 0.0% | 0.0% |
| 03-numbers | 1.5% | 0.0% | 0.0% |
| 04-technical | 1.2% | 3.5% | 1.1% |
| 05-english-mixed | 0.0% | 0.0% | 0.0% |
| 06-long | 4.0% | 0.0% | 0.0% |
| 07-homophone | 6.0% | 0.0% | 9.0% |
| 08-colloquial | 1.3% | 6.3% | 2.5% |
| 平均 | 3.5% | 1.2% | 1.6% |

→ speech.cpp 系は TTS 音声では kotoba-whisper-small を明確に上回る。
parakeet が最良（同音異義語も0%）。閾値は現行ベースライン
+余裕で manifest.json に定義（回帰検出用）

**検証で見つかった実バグ（修正済み）**:

- **qwen3-asr が空 transcript を返す** — qwen3 の verbose_json 応答は
  `{task, language, duration, text}` のみで `segments` 配列が無い。
  `speechCppPost` が segments のみ読むため全件空に。
  → segments 無し＆text 有りなら text を1セグメント
  （start=0, end=duration）として採用するフォールバック追加。
  前回のパッケージ検証は status=completed までしか見ていなかった
- jsdom 環境では `new Blob([Buffer])` が文字列化して multipart が
  壊れ speech.cpp が Bad Request → integration テストは
  `// @vitest-environment node` で node 環境に
- tests/setup.ts: window が無い環境では DOM モックをスキップ

**実行方法**:

```
# whisper サーバー稼働中に（アプリ or KamoX 起動）
npx vitest run tests/integration/ttsAccuracy.test.ts
TTS_ENGINES=faster-whisper,speech.cpp:parakeet-tdt_ctc-0.6b-ja,speech.cpp:qwen3-asr-0.6b \
  npx vitest run tests/integration/ttsAccuracy.test.ts
```

## 5. 現在のプロセス状態（2026-10-05 記録時）

- KamoX: 起動中（port 3000 で listen 確認、window 未確認）
- electron: 4 プロセス（= アプリ 1 インスタンス相当）
- whisper-server: 0（アプリ起動直後の可能性。要確認: KamoX 経由で status を見ること）

## 5b. データ保全の修正（レビュー指摘4件, 2026-10-06）

- [P1] 孤児チャンク上書き: `sessionStore.appendSessionChunk` のファイル採番を
  manifest 件数 → `nextChunkFileIndex`（ディスク上の chunk_NNN 最大値+1 と
  manifest 件数の大きい方）に変更。JSON 更新失敗で残った音声を上書きしない
- [P1] `SessionChunk.chunkNumber` を新設し送信側採番を永続化。IPC 契約・
  RecordingSession・sessionStore を貫通。`missingLiveChunkNumbers` は
  実在番号リスト（`presentChunkNumbers`）を取る形に変更し、保存失敗で
  欠けた番号を補完不能のまま要求しない。fill は番号で検索する
- [P2] WAV 44B ヘッダを `durationFromBytes` から除外し、さらに
  AudioWorkletRecordingService が実フレーム数から求めた `durationSeconds` を
  ChunkReadyEvent → RecordingSession へ通す（実測優先・バイト換算は fallback）
- [P2] 「全チャンクダウンロード」を sourceId 別に分離し、WAV は
  `mergeWavParts`（shared 新設）でヘッダ再構成してから出力

## 6. 残作業

1. ~~チャンク詳細パネルの E2E FAIL~~ → 解消。原因はスクリプト側の
   文字化け（`引入`/`導入`）で class 判定に修正。実機で PASS 確認
2. ~~未コミット 2 ファイルのコミット~~ → `802c39c` で済
3. Phase F の次: ~~F2（未文字起こしチャンクの再文字起こし）~~ → 済（session-fill）。~~F3（mp3 の再構成）~~ → 済（sessionExportAudio + 書き出し UI）
4. E2E の CI 組み込み（`npm run verify` とは別フローで固定する案あり）
4b. speech.cpp 残り:
   - バイナリの配布統合（electron-builder 同梱方針）と OS・GPU 互換性検証
   - モデル切替の実機検証（fetch 済み Qwen3-ASR 等での serve 差替）
   - mp3 録音の post は WAV 変換が前提（speech.cpp は WAV 限定）
5. G 系の残り:
   - ~~G2: renderer の feature 再編 + AppContext（god context）解体~~ → Phase G2 で済
   - ~~G3: IPC 型付き契約（shared に req/res 型。preload/main を契約準拠に）~~ → Phase G3 で済
   - 基盤: ~~Electron 28(EOL) 更新~~ → 45.3.2 済。~~lamejs scriptタグ読み込み → ESM import 化~~ →
     `@breezystack/lamejs`（メンテ済みフォーク）へ移行。旧 `lamejs` の npm main
     （src/js/index.js）はバンドル前提の暗黙グローバル依存で壊れていた。
     script タグ・CopyWebpackPlugin・`declare const lamejs` を撤去、
     mp3Encoder の `any` を union 型に整理（任意で electron-vite）
   - ~~whisper-server: pyproject.toml の pyinstaller → dev 移動、asyncio-mqtt 要否確認~~ →
     asyncio-mqtt は完全未使用（コード参照ゼロ・hiddenimports のみ残存）で削除。
     pyinstaller は `[dependency-groups] dev` へ（uv が uv run で自動導入）。
     旧 `[tool.uv] dev-dependencies` と optional-dependencies は統合・廃止
   - ~~古い Playwright E2E（tests/e2e/）の整理~~ → tests/e2e/・playwright.config.ts・
     @playwright/test を削除。KamoX E2E（npm run e2e）が実カバレッジ

## 7. 運用メモ

- 長時間コマンドは 1 回の呼び出し内で sleep しない。バックグラウンド起動＋短時間ポーリングに統一する
- コミットはソース・スクリプト・テストのみ。`dist/`、`.claude/`、`.opencode/` はステージしない
- KamoX の `isVisible` 系 action は要素が無くても success を返す no-op 実装。存在判定は `/check-ui` の DOM スナップショットで行う
- E2E はアプリの状態（開いているタブ、アコーディオン開閉）に依存するため、DOM スナップショットで現在状態を調べて冪等に操作する
