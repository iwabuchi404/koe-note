# 録音時の無音切りチャンク分割 実装エージェント向け指示書（SD-1〜SD-5）

- 対象リポジトリ: `D:\work\KoeNote`
- プラン正本: `doc/silence-chunking-plan.md`（必読・本指示書より詳細仕様は正本を優先すること）
- 作業基準: `main` ブランチ最新（`8d3b19c` 以降）。作業開始時に `feat/silence-chunking` ブランチを切ってステップ単位でコミットすること（push は不要）。

---

## 0. 作業開始前に必ず押さえるルール・不変条件

### プロジェクト共通規約（`CLAUDE.md` 準拠）
- `contextIsolation: true` / `nodeIntegration: false` を厳守。レンダラーから Node.js 直接呼び出し禁止。
- TypeScript Strict（`any` 禁止）、スペース 2 インデント、シングルクォート、コメントは日本語。
- テストは `npm run verify`（`tsc --noEmit` × 2 ＋ `vitest run`）、本番ビルドは `npm run build`。
- 実装前に既存テストとモック（特に `tests/mocks/audioWorklet.ts` と `tests/unit/RecordingContext.test.tsx` のローカルモック）を必ず読むこと。

### 本タスク固有の不変条件（破ると致命的バグになる）
1. **無音は捨てない（連続録音保存）**: 無音は「チャンクを閉じる位置」を決めるだけ。1 サンプルも破棄しない（MT-1 の通し復元・再生同期が壊れる）。
2. **`mp3Encoder.flush()` は途中カットで呼ばない**: `flushChunk()` で `lamejs` の `flush()` を呼ぶと MP3 ストリーム終端パディングが入り結合音声にノイズが乗る。`mp3Encoder.flush()` は `stop()` 時のみ。
3. **無音チャンクでも文字起こし送信はスキップしない**: スキップすると録音終了後の `enqueueMissingLiveChunkFill`（`missingLiveChunkNumbers`）が欠けチャンクと誤認して全再文字起こししてしまう。純無音時の負荷抑制は `hasSpeechInChunk === false` のときに `maxChunkSeconds (10.0s)` まで待つことで達成する。
4. **完全無音（`RMS = 0`）への耐性**: デスクトップ音声は相手が無言だとデジタル完全無音になる。動的閾値は必ず `clamp(noiseFloor * silenceMultiplier, minSilenceThreshold, maxSilenceThreshold)` とし、0 に潰れないようにする。
5. **偽陽性テスト禁止**: 「`typeof x === 'boolean'`」のような未実装でも通るアサーションは書かない。合成波形や可変長チャンクで実際の時刻・理由・長さを数値で検証すること。

---

## 1. 実装手順（SD-1〜SD-5 を順番に実施）

各ステップ完了ごとに `npm run verify` を実行して全通過を確認し、1 ステップ = 1 コミットで進めること。

### Step SD-1: 無音検出純粋モジュール（`src/shared/silenceDetect.ts`）＋ 単体テスト

1. `src/shared/silenceDetect.ts` を新規作成する（Electron / DOM / Node 依存なしの純粋 TypeScript）。
   - `ChunkBoundaryDecision`, `ChunkBoundaryDetector`, `SilenceDetectConfig`, `DEFAULT_SILENCE_DETECT_CONFIG`, `computeRms`, `SilenceChunkDetector` を実装する。
   - アルゴリズム・パラメータ・リセット規則は `doc/silence-chunking-plan.md` §2 に厳密に従うこと：
     - `minChunkSeconds = 3.0`, `maxChunkSeconds = 10.0`, `silenceDurationSeconds = 0.4`
     - `silenceMultiplier = 2.5`, `minSilenceThreshold = 0.003`, `maxSilenceThreshold = 0.05`
     - `initialNoiseFloor = 0.005`, `noiseFloorDownTauSeconds = 0.4`, `noiseFloorUpTauSeconds = 6.0`, `speechRejectMultiplier = 4.0`
     - 非対称 EMA（`alpha = 1 - Math.exp(-dt / tau)`）＋明確な発話フレームでは上方向更新しない
     - `shouldFlush` 発火時は `chunkDurationSeconds` / `silenceSeconds` / `hasSpeechInChunk` のみリセットし、**`noiseFloor` は保持する**
     - `reset()` では `noiseFloor = initialNoiseFloor` を含む全状態を初期化する
2. `tests/unit/silenceDetect.test.ts` を新規作成し、`doc/silence-chunking-plan.md` §4 SD-1 の 9 ケースすべてを合成波形（128 サンプル単位の `Float32Array` 供給）で検証する。
3. `npm run verify` 通過を確認してコミット（例: `feat(recording): ノイズフロア適応型の無音検出モジュールを追加 (SD-1)`）。

---

### Step SD-2: `AudioWorkletRecordingService` への無音切り統合

1. `src/renderer/features/recording/services/AudioWorkletRecordingService.ts` を改修する：
   - `ChunkingConfig` 型（`{ mode: 'bytes'; thresholdBytes: number } | { mode: 'silence'; detector?: ChunkBoundaryDetector; config?: Partial<SilenceDetectConfig> }`）をエクスポート。
   - `setChunkingConfig(config: ChunkingConfig): void` を追加。
   - 既存 `setChunkSizeThreshold(sizeInBytes: number)` は後方互換として `{ mode: 'bytes', thresholdBytes }` モードへ切り替えるよう維持（既存テスト互換）。
   - `processPcmData(pcmData, frameCount)` 内で：
     - エンコード（MP3 / WAV）と `pendingChunkFrames` 更新は現行どおり維持。
     - `mode === 'silence'` のときは **リサンプル前の生 `pcmData`** と `this.audioContext?.sampleRate ?? 44100` を `chunkDetector.processFrame()` へ渡す。
     - `decision.shouldFlush` が `true` かつ `this.mp3Buffer.length > 0` なら `this.flushChunk()` を呼ぶ（`mp3Encoder.flush()` は呼ばない）。
   - `start()` 時に `chunkDetector?.reset()` を呼ぶ。
2. `tests/unit/audioWorkletSilence.test.ts` を新規作成する：
   - WAV モードおよび MP3 モードで「発話（正弦波）＋無音」PCM フレーム列を投入し、可変長チャンクが生成されること。
   - `mode: 'bytes'` では従来どおりバイト閾値で切れること。
   - 生成された全チャンク（＋ `stop()` 時の最終チャンク）の `durationSeconds` 合計が入力 PCM 総時間と一致し、無音区間が欠落しないこと。
3. `npm run verify` 通過を確認してコミット（例: `feat(recording): AudioWorkletRecordingService に無音切りチャンク分割を統合 (SD-2)`）。

---

### Step SD-3: `RecordingContext` / `useStartConversation` / `ActiveConversationContext` 統合

1. `src/renderer/features/recording/types.ts`:
   - `recordingSettings.chunkSizeMode` を `'bytes' | 'duration' | 'silence'` に拡張。
   - `chunks` 配列要素に `offsetSeconds?: number` と `durationSeconds?: number` を追加。
2. `src/renderer/features/recording/RecordingContext.tsx`:
   - `AdvancedRecordingConfig['recordingSettings']['chunkSizeMode']` を `'bytes' | 'duration' | 'silence'` に拡張。
   - サービス起動ループ内で：
     - `config.recordingSettings.chunkSizeMode === 'silence'` のとき `service.setChunkingConfig({ mode: 'silence' })` を呼ぶ。
     - それ以外（`'duration'` / `'bytes'`）は従来どおり `service.setChunkSizeThreshold(thresholdBytes)` を呼ぶ。
   - ソース別の累積オフセット Ref（`chunkOffsetsBySourceRef`）を持ち、`handleChunkReady` で各チャンクへ `offsetSeconds`（現在の累積値）と `durationSeconds`（`event.durationSeconds`）を記録してから累積値を加算する（`startRecording` / `stopRecording` でクリア）。
3. `src/renderer/features/workspace/useStartConversation.ts`:
   - `buildStartConfig` の `recordingSettings.chunkSizeMode` 既定値を `'silence'` へ変更。
4. `src/renderer/features/conversation/ActiveConversationContext.tsx`:
   - `liveLines` 生成ロジックで `c.offsetSeconds !== undefined && c.durationSeconds !== undefined` を優先使用し、可変長チャンクでもライブ行の `start` / `end` 時刻と録音中 `M`/`D` 印がズレないように修正（未指定時のみ従来の `timestamp`＋`chunkDuration` 計算へフォールバック）。
5. テストモック＆テスト更新：
   - `tests/mocks/audioWorklet.ts` の `MockAudioWorkletRecordingService` に `setChunkingConfig = vi.fn()` を追加。
   - `tests/unit/RecordingContext.test.tsx` 内のローカルモックにも `setChunkingConfig = vi.fn()` を追加し、`'silence'` モード指定時に `setChunkingConfig({ mode: 'silence' })` が呼ばれること・可変長チャンクの `offsetSeconds` / `durationSeconds` が累積記録されることを検証するテストを追加（既存の `chunkSizeMode: 'duration'` → `setChunkSizeThreshold(48_000)` テストは維持）。
   - `tests/unit/startConversation.test.ts` に `chunkSizeMode === 'silence'` の検証を追加。
   - `tests/unit/ConversationPane.live.test.tsx` に可変長チャンクの `offsetSeconds` / `durationSeconds` がライブ行タイムスタンプに反映されるテストを追加。
6. `npm run verify` 通過を確認してコミット（例: `feat(recording): 無音切りチャンク分割を既定化し可変長ライブ時刻に対応 (SD-3)`）。

---

### Step SD-4: post 清書ブロック境界のチャンク境界吸着（MT-1 第 2 段シナジー）

1. `src/shared/audioBlocks.ts`:
   - `BLOCK_SNAP_WINDOW_SECONDS = 5` をエクスポート。
   - `splitIntoBlocks(samples, sampleRate, blockSeconds = POST_BLOCK_SECONDS, preferredBoundariesSeconds?, snapWindowSeconds = BLOCK_SNAP_WINDOW_SECONDS)` を実装する（`doc/silence-chunking-plan.md` §3.3 準拠）。
   - `preferredBoundariesSeconds` 省略時は従来と完全に同一動作であること。
   - 境界候補が未ソート・重複・範囲外（`<= currentSeconds` または `>= totalSeconds`）を含んでも安全に動作し、無限ループにならないこと。
2. `src/main/services/postTranscription.ts`:
   - `transcribeSessionSource` 内の `splitIntoBlocks` 呼び出しに `chunks.map((c) => c.audioOffsetSeconds).filter((t) => t > 0)` を渡す。
3. テスト追加：
   - `tests/unit/audioBlocks.test.ts`:
     - 目標 30 秒の ±5 秒内にあるチャンク境界（例: 28.4 秒 / 31.2 秒）へ吸着すること
     - 窓内に複数候補があれば目標に最も近い境界を選ぶこと
     - 窓内に候補がなければ固定 30 秒へフォールバックすること
     - 吸着後、次のブロックは吸着した境界位置から `blockSeconds` 先を目標にすること（累積ズレなし・全サンプルが漏れなく重複なくカバーされること）
   - `tests/unit/postTranscription.test.ts`:
     - 可変長チャンクを持つセッション清書で、チャンク境界に吸着したブロック長で `transcribeFile` が呼ばれることを検証するテストを追加。
4. `npm run verify` 通過を確認してコミット（例: `feat(transcription): post 清書ブロック境界を録音チャンク境界へ吸着 (SD-4)`）。

---

### Step SD-5: 最終検証と報告

1. 以下を実行し、すべて exit 0 を確認する：
   - `npm run verify`
   - `npm run build`
2. `git status` で不要ファイル・未コミット変更が残っていないことを確認（`dist/*` はビルドで更新されるため、コミットには含めず報告のみか必要に応じ整理すること）。
3. 実装完了報告に以下を含めること：
   - 各ステップ（SD-1〜SD-4）のコミットハッシュ
   - `npm run verify` のテストファイル数・テスト件数
   - `npm run build` の結果
   - `doc/silence-chunking-plan.md` §5 の実機確認チェックリストのうち、人間による `npm run dev` 実機確認が必要な項目
