# 録音時の無音切りチャンク分割（Silence-Based Chunking）詳細実装プラン

- 作成日: 2026-12-17
- 前提設計: `doc/ux-improvement-plan.md` §2.5「録音時の無音切りチャンク分割（2026-12-14 設計決定）」
- 位置づけ: 現行の固定 3 秒（バイト閾値）チャンク分割を、ノイズフロア適応型の無音検出による可変長チャンク分割へ置き換え、あわせて post 清書（MT-1）のブロック境界吸着まで繋ぐ実装正本。

---

## 1. 背景・目的・不変条件

### 解決する課題
1. **発話途中での切断**: 現行は固定 3.0 秒相当のバイト閾値（MP3 48KB）で機械的に切断するため、単語や文節の途中でチャンクが分断され、ライブ文字起こしの誤認・欠落が発生する。
2. **ライブ表示のレイテンシ**: 発話が終わっても次の 3 秒境界まで送信されない。
3. **無音区間の過剰チャンク化**: 通話相手の無言時間（デスクトップ音声）や発言待ちのマイクでも 3 秒ごとに無音チャンクが連打され、文字起こしサーバー負荷と無音ハルシネーションを増やす。
4. **可変長化に伴うライブ表示の時刻ズレ**: 現在の `ActiveConversationContext.liveLines` はチャンク終了時の `Date.now()` と固定 `chunkDuration` で行の `start`/`end` を近似しているため、可変長チャンクになると時刻表示と録音中 `M`/`D` 印の位置がズレる。

### 絶対に守る不変条件（5 原則）
1. **録音は常に連続保存する**: 無音区間を破棄・トリミングしてはならない。無音は「チャンクを閉じる位置」の判定にのみ使い、1 サンプルも欠落させない（MT-1 の連続復元・再生同期の前提）。
2. **MP3 フレームストリームの連続性を保つ**: 無音カット時の `flushChunk()` で `mp3Encoder.flush()` を呼んではならない（途中で `flush()` するとストリーム終端パディングやノイズが入る）。`mp3Encoder.flush()` は `stop()` 時のみ呼ぶ。
3. **検出器を差し替え可能にする**: `ChunkBoundaryDetector` インターフェース越しに判定し、将来ノイズ耐性強化のため WebRTC VAD 等へ載せ替えても録音サービス側を書き換えずに済む構造にする。
4. **完全無音（デスクトップ）とフロアノイズ（マイク）の両方で破綻しない**: 閾値に絶対下限・上限と非対称ノイズフロア追従を持たせ、`RMS === 0` での誤判定や発話によるノイズフロア汚染を防ぐ。
5. **`auto session-fill`（`missingLiveChunkNumbers`）と矛盾させない**: 無音チャンクであってもライブ文字起こし送信はスキップしない（スキップすると終了後に欠けチャンクと判定されて `session-fill` が走ってしまう）。代わりに「発話なしの純無音チャンクは最長 10 秒キャップまで待って切る」ことで、データ整合性を保ったまま無音チャンク数を 1/3 以下に間引く。

---

## 2. 無音検出アルゴリズム詳細設計（`src/shared/silenceDetect.ts`）

### 2.1 差し替え可能インターフェース

```ts
/** チャンク境界判定の結果 */
export interface ChunkBoundaryDecision {
  /** 今このフレーム末尾でチャンクを閉じるべきか */
  shouldFlush: boolean
  /** 切断理由（ログ・テスト・デバッグ用） */
  reason: 'none' | 'silence' | 'max_duration'
  /** 現在のチャンク蓄積時間（秒） */
  chunkDurationSeconds: number
  /** 現在フレームの RMS（0.0〜1.0） */
  rms: number
  /** 現在の無音判定閾値 */
  threshold: number
  /** 推定ノイズフロア */
  noiseFloor: number
  /** このチャンク内に発話（非無音フレーム）が 1 度でもあったか */
  hasSpeech: boolean
}

/** 差し替え可能なチャンク境界検出器インターフェース */
export interface ChunkBoundaryDetector {
  processFrame(samples: Float32Array, sampleRate: number): ChunkBoundaryDecision
  reset(): void
}
```

### 2.2 `SilenceChunkDetector` パラメータ（既定定数）

設定 UI には出さず、定数オブジェクト `DEFAULT_SILENCE_DETECT_CONFIG` として集約する（テスト・実機チューニング時にオーバーライド可能）。

| パラメータ | 既定値 | 意図 |
|---|---|---|
| `minChunkSeconds` | `3.0` | ライブ認識の最小文脈長。これ未満では無音でも切らない |
| `maxChunkSeconds` | `10.0` | レイテンシ上限。無音が来なくてもここで強制切断 |
| `silenceDurationSeconds` | `0.4` | 息継ぎ・破裂音前の瞬断で切らないための無音継続時間（400ms） |
| `silenceMultiplier` | `2.5` | `noiseFloor × 倍率` を動的閾値にする |
| `minSilenceThreshold` | `0.003` | 約 -50 dBFS。デスクトップ完全無音（`RMS = 0`）で閾値が 0 に潰れるのを防ぐ絶対下限 |
| `maxSilenceThreshold` | `0.05` | 約 -26 dBFS。騒音環境や連続発話で通常の話し声まで無音扱いされるのを防ぐ絶対上限 |
| `initialNoiseFloor` | `0.005` | 録音開始直後の初期推定値（静かなフレームが来れば 0.5 秒以内に下方適応） |
| `noiseFloorDownTauSeconds` | `0.4` | `rms < noiseFloor` 時の指数移動平均時定数（静寂への素早い追従） |
| `noiseFloorUpTauSeconds` | `6.0` | `rms >= noiseFloor` 時の時定数（環境ノイズ上昇への緩やかな追従） |
| `speechRejectMultiplier` | `4.0` | `rms > Math.max(minSilenceThreshold, noiseFloor) * 4.0` の明確な発話フレームではノイズフロアを上げない |

### 2.3 フレーム処理ロジック（サンプルレート非依存）

AudioWorklet は 128 サンプル（44.1kHz で約 2.9ms、48kHz で約 2.67ms）単位で `Float32Array` を送ってくる。
`processFrame(samples, sampleRate)` は任意のフレーム長・サンプルレートで同一動作するよう、フレーム時間 `dt = samples.length / sampleRate` で時間積分する：

1. **空入力・不正レート防御**: `samples.length === 0 || sampleRate <= 0` は状態を変えず `shouldFlush: false` を返す。
2. **RMS 算出**:
   ```ts
   let sumSq = 0
   for (let i = 0; i < samples.length; i++) {
     const v = samples[i]
     sumSq += v * v
   }
   const rms = Math.sqrt(sumSq / samples.length)
   ```
3. **非対称 EMA によるノイズフロア更新**:
   - 下方向（`rms < noiseFloor`）:
     `alphaDown = 1 - Math.exp(-dt / noiseFloorDownTauSeconds)`
     `noiseFloor += alphaDown * (rms - noiseFloor)`
   - 上方向（`rms >= noiseFloor`）:
     明確な発話（`rms > Math.max(minSilenceThreshold, noiseFloor) * speechRejectMultiplier`）でなければ、
     `alphaUp = 1 - Math.exp(-dt / noiseFloorUpTauSeconds)`
     `noiseFloor += alphaUp * (rms - noiseFloor)`
4. **動的無音閾値の算出**:
   ```ts
   const threshold = clamp(
     noiseFloor * silenceMultiplier,
     minSilenceThreshold,
     maxSilenceThreshold
   )
   ```
5. **無音／発話の蓄積更新**:
   - `chunkDurationSeconds += dt`
   - `if (rms < threshold)`:
     `silenceSeconds += dt`
   - `else`:
     `silenceSeconds = 0`
     `hasSpeechInChunk = true`
6. **切断判定（優先順位順）**:
   - **最長キャップ**: `chunkDurationSeconds >= maxChunkSeconds` → `shouldFlush: true, reason: 'max_duration'`
   - **無音切り**: `hasSpeechInChunk && chunkDurationSeconds >= minChunkSeconds && silenceSeconds >= silenceDurationSeconds` → `shouldFlush: true, reason: 'silence'`
   - **継続**: 上記以外 → `shouldFlush: false, reason: 'none'`
7. **切断時の状態リセット（重要）**:
   - `shouldFlush: true` を返す際、`chunkDurationSeconds = 0`、`silenceSeconds = 0`、`hasSpeechInChunk = false` をリセットする。
   - **ただし `noiseFloor` はリセットしない**（環境ノイズの学習結果を次チャンクへ引き継ぐ）。
   - 録音開始・停止時の `reset()` のみ `noiseFloor = initialNoiseFloor` を含む全状態を初期化する。

### 2.4 エッジケース動作表

| ケース | 期待動作 |
|---|---|
| デスクトップ音声で相手が 25 秒間完全無音（`RMS = 0`） | `threshold = minSilenceThreshold (0.003)`、`hasSpeech = false` のまま 10 秒ごとに `max_duration` で切断（3 秒連打しない・録音連続保持） |
| 相手が 1 秒喋って 0.5 秒黙る | 蓄積 1.5 秒 < `minChunkSeconds (3.0)` のため切らず、次の発話または 3.0 秒到達まで待つ |
| 3.5 秒喋って 0.4 秒黙る | 3.9 秒時点で `silence` 切断（発話終了から 400ms で即送信） |
| 録音開始 0 秒からいきなり大声で 4 秒喋り、0.4 秒黙る | `speechRejectMultiplier` によりノイズフロアが声に汚染されず、`noiseFloor ≈ 0.005` を維持して 4.4 秒で正常に `silence` 切断 |
| 15 秒間息継ぎなしで喋り続ける | 10.0 秒時点で `max_duration` 強制切断、残り 5 秒＋無音 0.4 秒で `silence` 切断 |
| エアコン音など定常ノイズが急に大きくなる（`RMS = 0.015`） | 発話判定境界未満なら約 6 秒の時定数で `noiseFloor` が追従し、その後の静寂を正しく無音判定できる |
| `separate`（マイク＋デスクトップ同時）録音 | 各トラックが独立した `AudioWorkletRecordingService` インスタンスを持つため、`SilenceChunkDetector` もトラックごとに完全独立し互いのノイズフロアを干渉しない |

---

## 3. パイプライン統合設計

### 3.1 `AudioWorkletRecordingService.ts`

- **チャンク分割モード設定メソッドを追加**:
  ```ts
  export type ChunkingConfig =
    | { mode: 'bytes'; thresholdBytes: number }
    | { mode: 'silence'; detector?: ChunkBoundaryDetector; config?: Partial<SilenceDetectConfig> }
  ```
  - `setChunkingConfig(config: ChunkingConfig): void` を追加。
  - 既存の `setChunkSizeThreshold(sizeInBytes: number)` は後方互換のため残し、呼ばれた場合は `{ mode: 'bytes', thresholdBytes }` として従来どおり動作する（既存テストを壊さない）。
- **`processPcmData(pcmData, frameCount)` の改修**:
  - 既存のエンコード（WAV または MP3）と `pendingChunkFrames` 加算はそのまま維持する。
  - エンコード直後に分岐:
    - `mode === 'silence'`: **リサンプル前の生 `pcmData`** と `this.audioContext?.sampleRate ?? 44100` を `this.chunkDetector.processFrame(pcmData, inputSampleRate)` へ渡す。
      - `decision.shouldFlush` が `true` かつ `this.mp3Buffer.length > 0` なら `this.flushChunk()` を呼ぶ。
      - 万が一 MP3 エンコーダ内部遅延で `this.mp3Buffer.length === 0` の場合はフラッシュせず次フレームを待つ（`minChunkSeconds = 3.0` 秒なので通常 100% 非空だが安全弁として明示）。
    - `mode === 'bytes'`: 従来の `this.checkAndFlushChunk()` を実行。
- **`start()` / `cleanup()`**:
  - `start()` 時に `this.chunkDetector?.reset()` を呼ぶ。
- **`stop()`**:
  - 従来どおり `mp3Encoder.flush()` → 残余バッファを `flushChunk()` で最終チャンク化（文字起こし送信は `isRecording = false` によりスキップされ、直後の `enqueueMissingLiveChunkFill` で自動補完される）。

### 3.2 `RecordingContext.tsx` / `types.ts` / `useStartConversation.ts`

1. **`AdvancedRecordingConfig['recordingSettings']` および `RecordingState['recordingSettings']`**:
   - `chunkSizeMode: 'bytes' | 'duration' | 'silence'` に拡張。
2. **`useStartConversation.ts` (`buildStartConfig`)**:
   - 既定を `chunkSizeMode: 'silence'` に変更（`chunkDuration: 3.0` はフォールバック表示・最短目安として保持）。
3. **`RecordingContext.tsx`（サービス初期化）**:
   - `chunkSizeMode === 'silence'` のとき `service.setChunkingConfig({ mode: 'silence' })` を呼ぶ。
   - `'duration'` / `'bytes'` のときは従来どおり `service.setChunkSizeThreshold(thresholdBytes)` を呼ぶ（既存の `RecordingContext.test.tsx` 契約を維持）。
4. **`RecordingState['chunks'][number]` の実測タイムスタンプ対応（可変長バグ修正）**:
   - `types.ts` の `chunks` 要素に `offsetSeconds?: number`・`durationSeconds?: number` を追加。
   - `RecordingContext.tsx` 側でソースごとの累積オフセット（`chunkOffsetsBySourceRef: Map<string, number>`）を管理し、`handleChunkReady` で `offsetSeconds` と `event.durationSeconds` を `RecordingState['chunks']` に格納する（`startRecording` / `stopRecording` でクリア）。
5. **`ActiveConversationContext.tsx` (`liveLines`)**:
   - 可変長チャンクの正確な表示・`M`/`D` 印付けのため、`c.offsetSeconds !== undefined && c.durationSeconds !== undefined` がある場合はそれをそのまま `start` / `end` に使う：
     ```ts
     const offset = c.offsetSeconds ?? Math.max(0, (c.timestamp.getTime() - start) / 1000)
     const dur = c.durationSeconds ?? chunkDur
     return { start: offset, end: offset + dur, ... }
     ```
   - 既存テスト（`offsetSeconds` 未指定のモックチャンク）では従来ロジックへフォールバックし完全互換。

### 3.3 post 清書（MT-1 第 2 段シナジー）: `src/shared/audioBlocks.ts` & `src/main/services/postTranscription.ts`

無音切り導入により `session.json` の各チャンク境界（`audioOffsetSeconds`）が無音位置になるため、30 秒清書ブロック分割もチャンク境界へ吸着させる：

- **`splitIntoBlocks` のシグネチャ拡張（後方互換）**:
  ```ts
  export const BLOCK_SNAP_WINDOW_SECONDS = 5

  export function splitIntoBlocks(
    samples: Float32Array,
    sampleRate: number,
    blockSeconds: number = POST_BLOCK_SECONDS,
    preferredBoundariesSeconds?: number[],
    snapWindowSeconds: number = BLOCK_SNAP_WINDOW_SECONDS
  ): AudioBlock[]
  ```
- **吸着ルール**:
  - 現在位置 `pos` から目標終了位置 `targetSeconds = pos / sampleRate + blockSeconds` を算出。
  - `targetSeconds >= totalSeconds` なら末尾までを最終ブロックにする。
  - `preferredBoundariesSeconds` がある場合、区間 `[targetSeconds - snapWindowSeconds, targetSeconds + snapWindowSeconds]`（かつ現在位置より後ろ・末尾より前）に含まれる候補のうち、`targetSeconds` に最も近い境界 `best` を採用して `Math.round(best * sampleRate)` で切断。
  - 候補がなければ従来どおり `targetSeconds` で切断（固定長へ安全フォールバック）。
- **`postTranscription.ts`**:
  - `const boundaries = chunks.map((c) => c.audioOffsetSeconds).filter((t) => t > 0)` を `splitIntoBlocks(continuous.samples, continuous.sampleRate, POST_BLOCK_SECONDS, boundaries)` に渡すだけ（1 行変更）。

---

## 4. 実装ステップ（SD-1〜SD-5）

各ステップごとにテスト追加 → `npm run verify` 通過 → コミットを行う。

### SD-1: 無音検出純粋モジュール実装＆合成波形テスト
- **新設**:
  - `src/shared/silenceDetect.ts`（`ChunkBoundaryDetector`、`SilenceChunkDetector`、`DEFAULT_SILENCE_DETECT_CONFIG`、`computeRms`）
  - `tests/unit/silenceDetect.test.ts`
- **テストケース（必須網羅）**:
  1. 発話 3.5s → 無音 0.4s で `reason: 'silence'` 切断（約 3.9s）
  2. 短い発話 1.0s → 無音 0.5s では `minChunkSeconds (3.0)` 未満のため切れない
  3. 発話中の短い息継ぎ（無音 0.2s < 0.4s）では切れない
  4. 連続発話 12s では 10.0s で `reason: 'max_duration'` 強制切断
  5. 完全無音（`RMS = 0`）が 25s 続いても 3s 連打せず 10s 間隔で切断（デスクトップ音声対策）
  6. 録音冒頭から即大声発話してもノイズフロアが汚染されず、発話後の静寂で正しく切断
  7. 環境ノイズ（定常フロア `0.002` → `0.012`）への適応と、その上での発話・無音判定
  8. 切断後も `noiseFloor` は保持され、`reset()` で初期化される
  9. 44.1kHz / 48kHz / 16kHz の異なるサンプルレートで同じ時間ルール（3s / 0.4s / 10s）が成立する

### SD-2: `AudioWorkletRecordingService` への無音切り統合
- **変更**:
  - `src/renderer/features/recording/services/AudioWorkletRecordingService.ts`（`setChunkingConfig`、生 PCM による `SilenceChunkDetector` 呼び出し、`start()`/`cleanup()` リセット）
- **新設テスト**:
  - `tests/unit/audioWorkletSilence.test.ts`（`processPcmData` 相当またはモック Worklet 経由で合成 PCM（発話＋無音）を流し、MP3・WAV 双方で可変長チャンクが生成され、全チャンクの `durationSeconds` 合計が入力総時間と一致し、無音区間が欠落しないことを検証）

### SD-3: `RecordingContext` / `useStartConversation` / `ActiveConversationContext` 統合
- **変更**:
  - `src/renderer/features/recording/types.ts`（`chunkSizeMode` に `'silence'`、`chunks` に `offsetSeconds`/`durationSeconds`）
  - `src/renderer/features/recording/RecordingContext.tsx`（`'silence'` 時の `setChunkingConfig` 呼び出し、ソース別 `offsetSeconds` 蓄積）
  - `src/renderer/features/workspace/useStartConversation.ts`（`chunkSizeMode: 'silence'` を既定化）
  - `src/renderer/features/conversation/ActiveConversationContext.tsx`（`liveLines` で `offsetSeconds` / `durationSeconds` 優先使用）
- **テスト更新・追加**:
  - `tests/mocks/audioWorklet.ts`（`setChunkingConfig = vi.fn()` 追加）
  - `tests/unit/RecordingContext.test.tsx`（ローカルモックへ `setChunkingConfig` 追加、`'silence'` モード指定時に `setChunkingConfig({ mode: 'silence' })` が呼ばれ、可変長 `durationSeconds` が `offsetSeconds` として累積されるテストを追加）
  - `tests/unit/startConversation.test.ts`（既定 `chunkSizeMode === 'silence'` の検証を追加）
  - `tests/unit/ConversationPane.live.test.tsx`（可変長チャンクの `offsetSeconds`/`durationSeconds` がライブ行タイムスタンプに反映される回帰テストを追加）

### SD-4: post 清書ブロック境界のチャンク境界吸着（MT-1 第 2 段シナジー）
- **変更**:
  - `src/shared/audioBlocks.ts`（`splitIntoBlocks` へ `preferredBoundariesSeconds` / `snapWindowSeconds` を追加）
  - `src/main/services/postTranscription.ts`（チャンクの `audioOffsetSeconds` を `splitIntoBlocks` へ渡す）
- **テスト追加**:
  - `tests/unit/audioBlocks.test.ts`（境界吸着あり・窓外フォールバック・複数候補から最寄り選択・末尾端数・既存無指定互換）
  - `tests/unit/postTranscription.test.ts`（可変長チャンクのセッション清書で境界吸着が効くこと）

### SD-5: 最終検証＆実機チューニング確認
- **自動検証**:
  - `npm run verify`（`typecheck` + 全ユニット・統合テスト）exit 0
  - `npm run build`（main / preload / renderer）exit 0
- **実機確認（`npm run dev`）チェックリスト**:
  1. マイク録音で 4〜5 秒話して黙る → 約 0.5 秒以内にチャンクが切れてライブ文字起こしが返る（単語の途中切れが減っている）
  2. 15 秒間連続で話し続ける → 10 秒で強制切断され、録音・文字起こしが途切れない
  3. 20 秒間黙り続ける → 無音チャンクが 10 秒間隔に抑えられ、再生時の音声欠落がない
  4. 「両方（separate）」録音 → マイクとデスクトップが独立して無音切りされ、録音後の 2 トラック同期再生がズレない
  5. 録音停止後 → 末尾チャンクが `auto session-fill` で補完され、「再文字起こし」でもズレなく清書される

---

## 5. 実機で違和感が出た場合の調整ノブ

実機テスト後に感触が合わなかった場合、構造変更なしで `DEFAULT_SILENCE_DETECT_CONFIG` のみで調整できる：

| 現象 | 調整ノブ |
|---|---|
| 話の途中でブツ切れになりやすい | `silenceDurationSeconds` を `0.4` → `0.5〜0.6` に増やす、または `silenceMultiplier` を `2.5` → `2.0` に下げる |
| 発話終了後になかなか切れない（10 秒まで引っ張られる） | `silenceMultiplier` を `2.5` → `3.0〜3.5` に上げる、または `minSilenceThreshold` を `0.003` → `0.005` に上げる |
| 騒音環境で誤判定が多発する | `ChunkBoundaryDetector` インターフェースのまま WebRTC VAD（wasm）実装へ差し替える |

---

## 6. 作業ログ（2026-12-17 実装完了）

- SD-1 `035cdb8`: silenceDetect.ts 新設。合成波形 12 件（9 ケース網羅）一発通過
- SD-2 `6576912`: AudioWorkletRecordingService 統合。`processPcmData` の分岐は
  エンコード後・`processedSamples` 加算後に配置（モードによらずエンコード経路は同一）
- SD-3 `a22a0d3`: 既定化＋可変長ライブ時刻。実装上の注意:
  - `tests/helpers/conversationPaneHarness.tsx` にも独自モックがあるため
    `setChunkingConfig` の追加は mocks/audioWorklet.ts と両方に必要
  - 可変長チャンクの回帰テストは quickmark の印範囲（10 秒チャンク → 印長 10 秒）で
    ライブ行タイムスタンプを間接検証する方式にした（行の start/end は DOM に出ないため）
- SD-4 `7532f55`: ブロック境界吸着。`splitIntoBlocks` は固定 step ループから
  while ループ（pos 再計算方式）へ書き換えたが、候補なし時は切り位置が
  blockLen の整数倍と数学的に同一になるため後方互換テストで一致を確認済み
- 検証: verify exit 0（typecheck エラー 0、54 files / 682 tests passed）
- 未実施: 実機チェックリスト（§SD-5 の 1〜5）は人間による `npm run dev` 確認が必要
