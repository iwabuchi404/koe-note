# 話者分離 実装プラン（実装担当エージェント向け）

作成日: 2026-12-26 / 状態: **プラン確定待ち（ユーザー承認後に実装着手）**

この文書だけで実装できるように、方針・データ形式・変更ファイル・関数の形・テスト・完了条件を書いている。
迷う点や、この文書と実際のコードが合わない点が出たら、自己判断で仕様を広げずにユーザーへ確認すること。

参照:
- Context Mixer `decisions > 2026-12-15 多言語ローカル文字起こし…` の「2026-12-25 追記 日本語会議の話者分離と検証方針」（精度・ライセンスの調査）
- Context Mixer `research > speech.cpp スパイク調査（v2 Phase 0）`

---

## 0. 実装担当への作業ルール

- ブランチ: `main` から `feat/speaker-diarization` を切る。push・マージはユーザーの指示があるまでしない。
- 1 ステップ（DZ-n）ごとにコミットする。`dist/`・`.claude/settings.local.json`・`release*/` はコミットしない。
- 各ステップの終わりに `npm run test:unit` と `npx tsc --noEmit` を通す。UI を変えたステップは `npm run build` も通す。
- ステップを終えるたびに §9 の進捗表を更新する（途中で止まっても再開できるように）。
- **UI に説明文・ガイド文・手順番号・オンボーディング・ペイン連動の演出を入れない**（ユーザーの明確な方針）。必要な情報はボタン名・状態表示・エラー表示で伝える。
- コーディング規約はリポジトリの `CLAUDE.md` に従う（2 スペース、シングルクォート、セミコロンは既存に合わせる、コメントは日本語、`any` 禁止）。
- 新しいライブラリは追加しない。

---

## 1. 目的と範囲

会話本文の各発言に「誰が話したか」を付け、会話画面と AI 用コピーに反映する。

| 区分 | 内容 |
|---|---|
| 今回やる | 録音後の話者分離（セッション単位で手動実行・再実行）、発言への話者割り当て、話者名の変更、AI 用コピーへの反映 |
| 今回やらない | リアルタイム話者分離、録音直後の自動実行、発言単位の話者手動付け替え、長い発言の単語単位分割、別録音をまたぐ人物照合、話者分離結果の削除 UI（§10） |

---

## 2. 現状（2026-12-26 時点で確認済み）

### 2.1 speech.cpp
- 同梱版は `speech.cpp 0.18.1, C API 4.6`（`speech-bin/speech.exe`）。`speech diarize` サブコマンドがある。
- カタログに `nemotron-3-diarization`（kind=`diarization`、Q8_0 約 106MB）がある。
- 使い方: `speech diarize MODEL [options] AUDIO.wav...`
  - `--format json`: ファイルごとに 1 行の JSON `{"file": "...", "segments": [{"start": 秒, "end": 秒, "speaker": 整数}]}`
  - speaker は 0 始まり。そのファイルで話し始めた順の番号。
  - 同時発話は、2 人の区間が時間的に重なって出る。
  - 既定は offline モード（27.2 秒単位）。`--device auto|gpu|cpu`、`--threads N` がある。
  - MODEL に NAME を渡すと、未取得なら初回に自動取得する（ただし進捗が見えないため、本実装では事前に `pull` する。§5.4）。
- バイナリの場所は `src/main/services/speechCppServer.ts` の `defaultResolveSpeechCppBinary(projectRoot)` で解決できる（環境変数 `SPEECH_CPP_PATH` → `resources/speech-bin` → `<projectRoot>/speech-bin` → PATH）。

### 2.2 データとコード
- セッション: `sessions/<id>/session.json`（型 `Session`、`src/shared/session.ts`）。`parseSession` は未知のキーを拒否しないので、任意フィールドの追加で version を上げる必要はない。
- 文字起こし結果: `transcripts/<id>.json`（型 `TranscriptResult`、`src/shared/transcript.ts`）。`TranscriptSegment.speakerId` は型だけあり未使用。**今回も使わない**（話者は表示時に計算する。§3.4）。
- 時刻の座標系: transcript の segment の `start/end` も、チャンクの `audioOffsetSeconds` も「セッション開始からの秒」。ソース（microphone / desktop）間で共通。
- 連続音声の復元: `src/main/services/audioContinuous.ts` の `loadContinuousAudio(sessionDirPath, chunks)` が 16kHz モノラル `Float32Array` を返す（t=0 がセッション開始）。`src/shared/audioFormat.ts` の `float32ToWav16(samples, rate)` で WAV にできる。post 文字起こし（`postTranscription.ts` の `transcribeSessionSource`）と同じ手順。
- ジョブキュー: `src/main/services/transcriptionQueue.ts` の `TranscriptionQueue`（直列実行・状態を `transcription:jobUpdate` で push）。executor は `src/main/ipc/transcriptionJobs.ts` で組み立てている。
- 会話表示:
  - `src/shared/conversation.ts` の `mergeConversation(transcripts, sources)` が `ConversationLine[]` を作る。`speaker: 'me' | 'other' | null` はソースの kind から決まる（microphone=自分、desktop=相手、それ以外=null）。
  - `src/renderer/features/conversation/useConversationData.ts` が session と transcript を読み、`mergeConversation` を呼ぶ。完了したジョブ（`session` / `session-fill`）を購読して自動で再読込している。
  - `src/renderer/features/conversation/ConversationBody.tsx` が連続する同じ話者の行を `.turn` にまとめ、見出し `.who`（「自分」/「相手」）を出す。
  - `src/renderer/features/conversation/ConversationMenu.tsx` が ⋯ メニュー（再文字起こし・欠け補完・書き出し・コピー・削除）。
  - ライブ表示は `ActiveConversationContext.tsx` の `sourceSpeaker` で同様に決めている（今回は変更しない）。
- AI 用コピー: `src/shared/prompts.ts` の `formatLineTimePrefix`（`[HH:mm 自分]`）と `headerLines`（「話者: 自分 / 相手」）。
- モデル取得: IPC `speechCpp:pullModel` / `speechCpp:cancelPull`、進捗 push `speechCpp:pullProgress`、一覧 `speechCpp:listModels`（`SpeechCppModelInfo` に取得済みかどうかの情報がある）。

---

## 3. 設計

### 3.1 解析対象の音声（ソースごとの扱い）

話者分離はソース（`SessionSource`）単位で実行する。どのソースを解析するかは次の規則で自動的に決め、ユーザーには選ばせない。

| セッションのソース構成 | 解析するソース | 表示ラベル |
|---|---|---|
| microphone ＋ desktop（「両方」録音） | desktop のみ | マイク=「自分」（固定）、desktop=「相手 1」「相手 2」… |
| desktop のみ | desktop | 「相手 1」「相手 2」… |
| microphone のみ（対面会議など） | microphone | 「話者 1」「話者 2」… |
| mixed / imported | そのソース | 「話者 1」「話者 2」… |

- 関数 `diarizationTargetSourceIds(sources: SessionSource[]): string[]` を `src/shared/diarization.ts` に置く（`enabled` が false のソースは除外。チャンクが 0 のソースも除外）。
- 解析の結果、話者が 1 人だけのソースは番号を付けずに従来どおりのラベル（「相手」/ 番号なし）を使う。

### 3.2 保存形式

ASR 結果とは別のファイルに保存する。ASR をやり直しても話者分離の結果は残り、話者分離だけをやり直すこともできる。

```
sessions/<id>/
├── session.json                … diarizations[] を追加（任意フィールド）
├── transcripts/…
└── diarization/dia-NNN.json    … 新規
```

`src/shared/diarization.ts`（新規・純粋関数のみ）:

```ts
export const DIARIZATION_VERSION = 1
export const DIARIZATION_DIR = 'diarization'
export const DEFAULT_DIARIZATION_MODEL = 'nemotron-3-diarization'

export interface DiarizationSegment {
  /** セッション開始からの秒 */
  start: number
  end: number
  /** モデルの話者番号（0 始まり、ソース内で話し始めた順） */
  speaker: number
}

export interface DiarizationResult {
  version: number
  /** 'dia-001' 形式 */
  id: string
  sessionId: string
  sourceId: string
  model: string
  status: 'completed' | 'failed'
  createdAt: string
  segments: DiarizationSegment[]
  error?: string
}

/** session.json 側のインデックス */
export interface SessionDiarizationRef {
  id: string
  /** session 相対パス（例: diarization/dia-001.json） */
  file: string
  sourceId: string
  model: string
  status: 'completed' | 'failed'
  createdAt: string
  /** 検出された話者数（表示・判定用の派生値だが一覧で使うため保持） */
  speakerCount: number
  error?: string
}
```

ほかに置く関数:
- `diarizationFilePath(id)` → `diarization/<id>.json`
- `nextDiarizationId(session)` → 既存参照数 + 1 で `dia-NNN`
- `parseSpeechDiarizeJson(stdout: string): DiarizationSegment[]` — CLI の 1 行 JSON をパース。複数行のうち最初の有効な行を使う。数値でない値・`end <= start` の区間は捨てる。並びは start 昇順に正規化。
- `formatDiarization` / `parseDiarization` / `validateDiarization`（`transcript.ts` の同名関数と同じ流儀）
- `latestDiarizationBySource(refs): Map<sourceId, SessionDiarizationRef>` — `status==='completed'` の中で createdAt が最新のものをソースごとに 1 つ選ぶ。

`src/shared/session.ts` の変更:
- `Session` に `diarizations?: SessionDiarizationRef[]` を追加（旧セッションは undefined＝話者分離なし）。
- `SessionMeta` に `speakerNames?: Record<string, Record<string, string>>` を追加。形は `{ [diarizationId]: { [speaker番号の文字列]: 名前 } }`。キーに diarizationId を含めるので、再解析で番号が変わっても古い名前が誤って付くことはない（再解析後は名前が自動的にリセットされる）。
- `addDiarizationRef(session, ref)`（イミュータブル）を追加。

### 3.3 実行（main プロセス）

新規 `src/main/services/speechCppDiarize.ts`:

```ts
export interface DiarizeDeps {
  sessionsRoot: () => string
  resolveBinary: () => string | null
  /** テストで差し替え（既定は child_process.execFile 相当の Promise 版） */
  runCli?: (binary: string, args: string[]) => Promise<{ stdout: string; stderr: string }>
  loadContinuous?: LoadContinuousFn
  log?: (message: string) => void
}

/** 1 ソースを話者分離して diarization/dia-NNN.json と session.json の参照を保存する */
export async function diarizeSessionSource(
  deps: DiarizeDeps,
  sessionId: string,
  sourceId: string,
  model: string
): Promise<DiarizationResult>
```

処理の流れ:
1. `loadSession` でソースを取得。チャンクが 0 なら `NOT_FOUND`。
2. `loadContinuousAudio` で連続 PCM を復元し、`os.tmpdir()` 配下の一時ディレクトリに `source.wav`（`float32ToWav16`）を書く。
3. `speech diarize <model> --format json <wav>` を実行する。
   - `windowsHide: true`、`maxBuffer` は十分大きく（16MB）。
   - タイムアウトは音声長に比例させる（目安: `max(120秒, 音声秒 × 2)`。DZ-0 の実測で調整）。
   - 終了コードが 0 以外なら stderr の末尾 20 行をエラーに含めて失敗にする。
4. `parseSpeechDiarizeJson` で区間を得る。時刻は WAV の先頭＝セッション開始なのでそのまま使う。
5. `diarization/dia-NNN.json` を書き、`session.json` に参照を追加する（下記 sessionStore 関数）。
6. 一時ディレクトリは `finally` で必ず消す。
7. 失敗時も `status: 'failed'` と `error` を付けて参照を保存し、例外を投げる（UI で失敗が分かるように）。

`src/main/services/sessionStore.ts` に追加:
- `saveSessionDiarization(rootDir, sessionId, result): Session` — ファイルを `writeJsonAtomic` で書き、参照を upsert（`saveSessionTranscript` と同じ流儀。`assertSafeId` で id を検証）。
- `loadSessionDiarization(rootDir, sessionId, diarizationId): DiarizationResult`

### 3.4 ジョブキューへの統合

ASR と CPU/GPU を取り合わないよう、既存の `TranscriptionQueue` に載せて直列実行する。

`src/shared/transcriptionJob.ts`:
```ts
export interface DiarizeJobTarget {
  type: 'diarize'
  sessionId: string
  sourceId: string
}
// TranscriptionJobTarget の union に DiarizeJobTarget を追加
// TranscriptionJob に diarizationId?: string を追加
```
- `EnqueueTranscriptionJobRequest.model` には話者分離モデル名（既定 `nemotron-3-diarization`）を入れる。`engine` は `'speech.cpp'`。
- `TranscriptionJobOutput` に `diarizationId?: string` を追加し、キューが job に反映するようにする。

`src/main/ipc/transcriptionJobs.ts`:
- executor を「`job.target.type === 'diarize'` なら `diarizeSessionSource`、それ以外は既存の post executor」に振り分けるラッパーにする。
- 話者分離は CLI 子プロセスで、serve への HTTP は使わないため `enqueueSpeechCppRequest` は通さない。

**`target.type` で分岐している既存箇所をすべて確認すること**（`grep -rn "target.type" src`）。とくに:
- `useConversationData.ts` の完了購読: `'diarize'` も再読込の対象に加える。
- `ConversationMenu.tsx` の `watchJob` / `jobStatus` の扱い。
- `useTranscriptionStatus.ts`（ステータスバーの表示）: 話者分離ジョブを「文字起こし中」と表示しないよう区別する。

### 3.5 IPC

`src/shared/ipcContract.ts` に追加し、main は `src/main/ipc/sessions.ts`、preload は `src/preload/api.ts`、型は `src/shared/types.ts` の `ElectronAPI`、モックは `tests/mocks/electronAPI.ts` と `tests/mocks/mockElectronAPI.ts` に足す（既存の IPC 追加と同じ手順）。

| チャンネル | req | res | 用途 |
|---|---|---|---|
| `sessions:loadDiarization` | `[sessionId: string, diarizationId: string]` | `DiarizationResult` | 表示用に結果を読む |

実行は既存の `transcription:enqueueJob` に `{ target: { type: 'diarize', sessionId, sourceId }, engine: 'speech.cpp', model: 'nemotron-3-diarization' }` を渡す。新しい実行用 IPC は作らない。

`SessionUpdateRequest.meta`（ipcContract）と `useConversationData.updateSessionMeta` の許可キーに `speakerNames` を追加する。

### 3.6 発言への割り当て（表示時に計算）

新規 `src/shared/speakerAssign.ts`（純粋関数）:

```ts
export interface SpeakerTrack {
  sourceId: string
  diarizationId: string
  segments: DiarizationSegment[]
  speakerCount: number
}

/**
 * 会話行に話者キーと表示名を付ける。
 * - 行と同じ sourceId のトラックの区間のうち、行の [start, end) と重なる時間が最長の speaker を採用
 * - 重なりが 0 の行、トラックがないソースの行は従来の speaker（自分/相手/null）のまま
 * - 重なり時間が同じ場合は番号の小さい speaker
 */
export function applySpeakers(
  lines: ConversationLine[],
  tracks: SpeakerTrack[],
  sources: SessionSource[],
  speakerNames: SessionMeta['speakerNames']
): ConversationLine[]
```

`ConversationLine`（`src/shared/conversation.ts`）に任意フィールドを足す。既存の `speaker` は**変えない**（ライブ表示・色分けで使っているため）:

```ts
/** 話者分離の話者キー（例: 'desktop#dia-001#1'）。話者分離なしは undefined */
speakerKey?: string
/** 表示名（ユーザーが付けた名前 or 「相手 2」「話者 1」）。話者分離なしは undefined */
speakerName?: string
```

既定の表示名:
- microphone ＋ desktop 構成の desktop: `相手 ${speaker + 1}`（話者 1 人なら「相手」）
- それ以外: `話者 ${speaker + 1}`（話者 1 人なら speakerName を付けない）
- `speakerNames[diarizationId][String(speaker)]` があればそれを優先

共通のラベル決定関数 `lineSpeakerLabel(line): string | null` を `conversation.ts` に置き、`speakerName ?? (speaker==='me' ? '自分' : speaker==='other' ? '相手' : null)` を返す。`ConversationBody` と `prompts.ts` の両方がこれを使う（ラベルの決め方を 1 か所にまとめる）。

`useConversationData.ts`:
- session 読み込み時に `latestDiarizationBySource(session.diarizations ?? [])` の分だけ `sessions:loadDiarization` で結果を読み、`loadedSession` に `diarizations` として保持する。
- `data.lines` を `applySpeakers(mergeConversation(shown, session.sources), tracks, session.sources, session.meta?.speakerNames)` にする。

### 3.7 UI

**⋯ メニュー（`ConversationMenu.tsx`）**
- 「再文字起こし…」の下に項目「話者を分ける」を追加する（`data-testid="menu-diarize"`）。
  - 表示条件: セッションであり、`diarizationTargetSourceIds` が 1 つ以上ある。
  - 録音中のセッション（`state === 'recording'`）と、そのセッションでジョブ実行中の間は `disabled`。
  - 実行済み（対象ソースすべてに completed の話者分離がある）なら、ラベルを「話者を分け直す」にする。
- 押したときの流れ:
  1. `speechCpp:listModels` で `nemotron-3-diarization` が取得済みか確認する。
  2. 未取得ならメニュー内のパネルに切り替え、ボタン「モデルをダウンロードして実行」（`data-testid="diarize-download-go"`）とキャンセルを出す。サイズはボタン横に「約 110MB」とだけ表示する（説明文は書かない）。ダウンロード中は進捗 % をボタンに表示し、キャンセルできる（`speechCpp:cancelPull`）。
  3. 取得済みになったら、対象ソースごとに `diarize` ジョブを投入してメニューを閉じる。
- 実行中の状態は、既存の再文字起こしと同様にメニュー項目のラベル（「話者を分けています…」）で示す。
- 失敗時は既存のトースト（`showToast`）でエラーメッセージを出す。

**会話本文（`ConversationBody.tsx`）**
- turn のまとめ方: 「表示ラベル（`lineSpeakerLabel`）が変わったら新しい turn」にする。同じ名前を付けた話者は自動的に 1 つの turn にまとまる（＝同一人物として扱う）。
- 見出し `.who` の色クラスは従来どおり `speaker === 'me' ? 'me' : 'other'`。話者ごとの色分けは今回しない。
- 見出しの話者名をクリックすると、その場で名前を編集できる（`speakerKey` がある turn のみ）。
  - `<input>` に置き換え、Enter で確定、Escape で取り消し、blur で確定。
  - **日本語 IME の確定中（`e.nativeEvent.isComposing`）は Enter で確定しない**（既存のタイトル編集と同じガード）。
  - 空文字で確定したら、その話者の名前を削除して既定名に戻す。
  - 確定時は `updateSessionMeta({ speakerNames })` で保存する（diarizationId と speaker 番号は `speakerKey` から取る）。
- props の追加は `onSpeakerRename?: (speakerKey: string, name: string) => void` のみとし、編集状態は `ConversationBody` 内に閉じる。肥大化する場合は `SpeakerLabel.tsx` に切り出す。

**ライブ表示** は変更しない（録音中は話者分離しないため）。

### 3.8 AI 用コピー（`src/shared/prompts.ts`）
- `formatLineTimePrefix` の話者部分を `lineSpeakerLabel(line)` に置き換える。
- `headerLines` の話者一覧も `lineSpeakerLabel` から作る。並びは「自分」を先頭、残りは初登場順。
- これでコンテキストノートのコピー（`buildContextPackPrompt` 等）にも反映される。既存テストの期待値（「自分 / 相手」）は話者分離なしの場合に変わらないこと。

### 3.9 ライセンス表記
- `THIRD-PARTY-NOTICES.md` のダウンロード式モデル一覧（現在 104 行目付近の Nemotron の行の近く）に `nemotron-3-diarization | NVIDIA | OpenMDW License Agreement 1.1` を追加する。
- 同梱物は増えない（同じ `speech.exe` を使う）ので、配布物の変更はない。

---

## 4. 実装ステップ

| ID | 内容 | 主な変更ファイル | 完了条件 |
|---|---|---|---|
| DZ-0 | スパイク（実機での精度・速度確認）。§5 の手順 | なし（結果は §9 に記録） | 結果を記録し、ユーザーが採用可と判断 |
| DZ-1 | 型・保存・IPC | `shared/diarization.ts`（新）、`shared/session.ts`、`main/services/sessionStore.ts`、`shared/ipcContract.ts`、`main/ipc/sessions.ts`、`preload/api.ts`、`shared/types.ts`、モック 2 つ | §6 の DZ-1 テストが通る |
| DZ-2 | 実行とジョブ統合 | `main/services/speechCppDiarize.ts`（新）、`shared/transcriptionJob.ts`、`main/services/transcriptionQueue.ts`、`main/ipc/transcriptionJobs.ts` | §6 の DZ-2 テストが通り、実機で 1 セッションの `dia-001.json` ができる |
| DZ-3 | 発言への割り当て・データ読込 | `shared/speakerAssign.ts`（新）、`shared/conversation.ts`、`renderer/features/conversation/useConversationData.ts` | §6 の DZ-3 テストが通る |
| DZ-4 | UI（メニュー・モデル取得・本文ラベル・名前変更） | `ConversationMenu.tsx`、`ConversationBody.tsx`（必要なら `SpeakerLabel.tsx` 新規）、`shell.css`、`useTranscriptionStatus.ts` | §6 の DZ-4 テストが通り、§7 の実機確認が済む |
| DZ-5 | AI 用コピー | `shared/prompts.ts` | §6 の DZ-5 テストが通る |
| DZ-6 | ライセンス表記・ドキュメント | `THIRD-PARTY-NOTICES.md`、本書 §9 | 表記を追加し、進捗表を完了にする |

依存関係: DZ-1 → DZ-2 → DZ-3 → DZ-4。DZ-5 は DZ-3 の後ならいつでもよい。DZ-0 の結果次第で DZ-1 以降の着手を止めることがある。

---

## 5. DZ-0 スパイク手順

目的: 日本語の実録音で実用になるか、Windows で処理時間が許容できるかを、実装前に確かめる。

1. モデル取得: `speech-bin/speech.exe pull nemotron-3-diarization`
2. 録音の用意（**ユーザーに提供を依頼する**。提供がない種類は、`tests/fixtures/tts-audio/` の TTS 音声を声の違う 2〜3 人分つないだ合成音声で代用し、その旨を記録する）
   - A: 1 対 1 のオンライン通話（「両方」録音の desktop ソース）
   - B: 3 人以上のオンライン会議（desktop ソース）
   - C: 対面会議（マイクのみ）
   - 加えて、30 分〜1 時間の長い録音を 1 本（処理時間・メモリ用）
3. 各録音について、KoeNote のセッションから連続 WAV を作る（「音声を書き出す…」で WAV 書き出し）。
4. 実行と計測（PowerShell）:
   ```powershell
   Measure-Command { .\speech-bin\speech.exe diarize nemotron-3-diarization --format json --device cpu A.wav > A.cpu.json }
   Measure-Command { .\speech-bin\speech.exe diarize nemotron-3-diarization --format json --device gpu A.wav > A.gpu.json }
   ```
   ピークメモリはタスクマネージャーか `Get-Process speech | Select PeakWorkingSet64` で記録する。
5. 精度の確認（目視）: 出力の区間を録音と聞き比べ、次を記録する。
   - 話者数が合っているか
   - 短い相槌（「はい」「うん」）の扱い
   - 長い沈黙の後で同じ人の番号が保たれるか
   - 同時発話の扱い
   - 既存の post 文字起こし結果と重ねたとき、誤った話者が付く発言の数（おおよそ）
6. ASR と同時実行したときの影響: 録音中に別セッションの話者分離を実行して、ライブ文字起こしの遅れを確認する。遅れが大きければ「録音中は話者分離ジョブを開始しない」制約を DZ-4 に追加する（ユーザーに確認の上）。
7. 結果を §9 の DZ-0 欄に表でまとめ、§3.3 のタイムアウト値を実測に合わせて決める。

---

## 6. テスト（vitest、追加するもの）

既存のテスト配置と命名（`tests/unit/*.test.ts`、DOM は `*.test.tsx`）に合わせる。

**DZ-1**
- `diarization.test.ts`
  - `parseSpeechDiarizeJson`: 正常な 1 行、重なり区間、`end <= start` の除外、不正 JSON で例外、空 segments
  - `nextDiarizationId`、`latestDiarizationBySource`（failed を除外・最新を選ぶ）
  - `diarizationTargetSourceIds`: §3.1 の 4 パターン、disabled・チャンク 0 の除外
  - `formatDiarization` → `parseDiarization` の往復
- `sessionStore` のテストに追加: `saveSessionDiarization` が ファイルと参照を書く・同じ id で upsert・不正 id を拒否、`loadSessionDiarization` が読める／ない場合に例外、`diarizations` がない旧 session.json を読めること

**DZ-2**
- `speechCppDiarize.test.ts`（`runCli`・`loadContinuous` を注入）
  - 正常: CLI 引数が `['diarize', model, '--format', 'json', <wav>]` であること、結果が保存されること、一時ディレクトリが消えること
  - CLI が非 0 終了: `status: 'failed'` の参照が保存され、例外になる
  - バイナリが見つからない: 分かるエラーで失敗
- `transcriptionQueue` / executor 振り分けのテスト: `diarize` ジョブが diarize 側に渡り、`diarizationId` が job に反映される

**DZ-3**
- `speakerAssign.test.ts`
  - 最長重なりで割り当て、同じ長さは番号の小さい方
  - 重なり 0 の行は従来の speaker のまま・`speakerKey` なし
  - 別ソースのトラックは影響しない（マイク行は「自分」のまま）
  - 話者 1 人のトラックは名前を付けない／「両方」構成の desktop は「相手 n」、それ以外は「話者 n」
  - `speakerNames` の名前が優先される・別の diarizationId の名前は使われない
- `conversation.test.ts`: `lineSpeakerLabel`

**DZ-4**
- `ConversationMenu` のテスト: 項目の表示条件（対象ソースなし・録音中・実行中で非表示／無効）、モデル未取得でダウンロードパネルに切り替わる、取得済みなら対象ソース分の `enqueueTranscriptionJob` が呼ばれる、実行済みでラベルが「話者を分け直す」
- `ConversationBody` のテスト: ラベルが変わる位置で turn が分かれる、同名の話者が 1 つの turn にまとまる、名前クリック → 入力 → Enter で `onSpeakerRename`、IME 確定中の Enter では確定しない、Escape で取り消し

**DZ-5**
- `prompts` のテスト: 話者分離ありで `[HH:mm 田中さん]`、ヘッダーの話者一覧（自分が先頭・初登場順）、話者分離なしの既存期待値が変わらない

---

## 7. 実機確認（DZ-4 完了時。`npm run dev` か KamoX、ポートは 3010 を使う）

1. 「両方」で録音したセッションを開き、⋯ →「話者を分ける」。初回はモデルのダウンロードパネルが出て、進捗が見える。
2. 完了後、PC 音声側の発言に「相手 1」「相手 2」が付き、マイク側は「自分」のまま。
3. 「相手 1」をクリックして「田中さん」に変更 → 再読込しても残る。
4. 2 人の話者に同じ名前を付けると、連続する発言が 1 つの見出しにまとまる。
5. ノートの「AI 用にコピー」の結果に名前が出る。
6. 「話者を分け直す」を実行すると、名前がリセットされて新しい結果で表示される。
7. 再文字起こしをしても、話者の表示が残る。
8. 話者分離をしていない既存セッションの表示が変わらない。

KamoX の自動 E2E にはモデル取得が必要なので、今回は追加しない（手動確認の結果を §9 に記録する）。

---

## 8. リスクと対応

| リスク | 対応 |
|---|---|
| 日本語での精度が不十分（公式の日本語評価なし） | DZ-0 で判断。不十分なら実装を止めてユーザーに報告 |
| 長時間録音での処理時間・メモリ | DZ-0 で 1 時間相当を測る。タイムアウトを実測に合わせる |
| ASR の 1 発言（post は最大 30 秒ブロック内のセグメント）に複数人が含まれる | 今回は最長重なりで割り当てる。単語単位の分割は §10 |
| 録音中の CPU 競合でライブ文字起こしが遅れる | DZ-0 の手順 6 で確認し、必要なら録音中は開始不可にする |
| 再解析で話者番号が変わる | 名前は diarizationId ごとに保存するため、古い名前が誤って付かない（再解析で名前はリセットされる） |

---

## 9. 進捗・記録

| ID | 状態 | メモ（コミット、検証結果、判断） |
|---|---|---|
| DZ-0 | 完了 | 合成音声で代用して計測（実録音の提供なし・ユーザーの選択）。精度・速度とも実用範囲。詳細は下記「DZ-0 結果」 |
| DZ-1 | 完了 | 型・保存・IPC。diarization.test.ts 25 件・sessionStore 追加 6 件を含む全 726 件 pass、tsc 通過 |
| DZ-2 | 完了 | 実行とジョブ統合。speechCppDiarize.test.ts 9 件を含む全 735 件 pass、tsc 通過。実機検証: A_1on1.wav（53 秒）で dia-001.json 生成・8 区間 2 話者を確認（tmp/dz0/verifyRealDiarize.test.ts、gitignore 済み領域） |
| DZ-3 | 完了 | 発言への割り当て・データ読込。speakerAssign.test.ts 16 件を含む全 751 件 pass、tsc 通過 |
| DZ-4 | 完了 | UI（メニュー・モデル取得・本文ラベル・名前変更・ステータスバー区別）。ConversationBody.test.tsx 10 件・ConversationPane.diarize.test.tsx 8 件を含む全 769 件 pass、tsc・build 通過。プランとの相違 1 件をユーザー確認の上で対応: `speechCpp:listModels` は recognition のみ返す設計だったため、任意引数でタスク指定を追加（既定は従来どおり。モデル管理 UI の一覧は変わらない） |
| DZ-5 | 完了 | AI 用コピー。formatLineTimePrefix / headerLines を lineSpeakerLabel ベースに変更。prompts.test.ts に 4 件追加、全 773 件 pass、tsc 通過 |
| DZ-6 | 完了 | THIRD-PARTY-NOTICES に nemotron-3-diarization（OpenMDW 1.1）を追加。§7 実機確認を KamoX で実施し結果を下記に記録 |

### §7 実機確認の結果（2026-12-26、KamoX + 実セッションのコピーで実施）

実録音セッション 20261218_000557_beff（344 秒・マイク＋PC音声）を `20261218_000557_dz7x` としてコピーし、KamoX（ポート 3010。3000 は別プロジェクトが使用中）経由で本物の Electron アプリを操作して検証。検証後にコピーは削除済み。

| 項目 | 結果 |
|---|---|
| 1. ⋯ →「話者を分ける」 | PASS。モデル取得済みのため即ジョブ投入（ダウンロードパネルの分岐は ConversationPane.diarize.test.tsx で検証済み） |
| 2. PC 音声に話者・マイクは「自分」 | PASS。話者ラベルが本文に出た。この録音は 1 話者と判定（speakerCount=1）されたため既定名はフォールバック表示だが、割当・表示の機構は動作 |
| 3. リネーム → 再読込で残る | PASS。「検証太郎」に変更し、本文反映・session.json の speakerNames（dia-001）永続化・開き直し後の保持を確認 |
| 4. 同名で 1 つの見出しにまとまる | ConversationBody.test.tsx で検証（実機では 1 話者のため未検証） |
| 5. AI 用コピーに名前が出る | prompts.test.ts で検証（formatLineTimePrefix / headerLines は同一コードパス） |
| 6. 「話者を分け直す」 | 実行済みラベルの表示を実機確認。再実行による名前リセットは diarizationId ごとの保存設計とユニットテストで担保 |
| 7. 再文字起こし後も話者表示が残る | 設計どおり表示時計算のため影響なし（未実測） |
| 8. 話者分離なし既存セッションの表示 | PASS。元セッション beff（話者分離なし）を開いた際の表示に異常なし |

補足: vitest ワーカー内では mpg123-decoder のワーカー生成が衝突するため、UI 実機確認は KamoX 駆動で行った（tmp/dz0/dz7-drive.py、gitignore 済み領域）。

### DZ-0 結果（2026-12-26 計測）

**計測環境**: Windows / Ryzen 7 7840HS + Radeon 780M（Vulkan0。`--device auto` は Vulkan0＝GPU を選択）、speech.cpp 0.18.1、モデル `nemotron-3-diarization`（Q8_0, 106MB, OpenMDW 1.1）。

**録音データ**: 実録音の提供がなかったため合成音声で代用（§5-2 の代用ルール）。話者は Windows OneCore TTS（Microsoft Ichiro 男 / Ayumi 女 / Sayaka 女、pwsh の System.Speech で生成）と、tests/fixtures の ja-JP-NanamiNeural 音源（計 4 話者）をタイムライン配置して結合。TTS 合成音声は実人声より分離しやすい可能性がある点に注意（限界は後述）。

| 録音 | 長さ | 実話者数 | 検出話者数 | CPU 時間 | GPU 時間 | ピークメモリ | 所見 |
|---|---|---|---|---|---|---|---|
| A0 desktop 単独話者 | 45.7s | 1 | 1 | 1.84s | 0.73s | ~190MB | 単独話者は1人と正しく検出（§3.1「話者 1 人なら番号なし」が成立） |
| A 1 対 1（desktop 2 人・長沈黙 18s・同時発話 1.2s あり） | 53.2s | 2 | 2 | 2.22s | 0.85s | ~197MB | 発言単位 8/8 正解。0.26s「はい」等の短い相槌も正しい話者に。18s 沈黙後も話者番号維持。同時発話は 2 話者の重複区間として出力 |
| B 複数人会議（4 人・長沈黙 20s・同時発話 2s あり） | 81.0s | 4 | 4 | 3.28s | 1.05s | ~207MB | 発言単位 12/13（非相槌は 9/9 全正解）。唯一のミスは 0.24s「うん」に区間自体が出ず未割当（誤割当ではない）。20s 沈黙後も番号維持 |
| C 対面（3 人・残響+ノイズ・音量差あり合成） | 68.3s | 3 | 3 | 3.04s | 0.85s | ~204MB | 発言単位 10/10 全正解。簡易残響（25/55ms エコー）と -50dBFS ノイズ床・0.35〜1.0 の音量差でも正しく分離 |
| 長時間（45 分・4 人会議の繰り返し） | 2700s | 4 | 4 | 124.33s | 18.26s | CPU 848MB / GPU 857MB | 0〜2 分と 43〜45 分で話者番号マッピング一致 5/5。長時間でも同一人物の番号が保たれる |

速度まとめ: GPU（Vulkan0 iGPU）で RTFx 約 148〜155 倍速（45 分音声が 18 秒）。CPU で RTFx 約 22 倍速（45 分が 124 秒、1 時間なら約 166 秒）。短時間ファイルはモデルロード 0.3〜0.5s を含めても 1〜3 秒。

**精度の詳細所見**:
- 話者数は全ケースで正確（過検出・不足なし。最大 4 人で検証、仕様上限は 8 人）
- 短い相槌は 0.24s でも検出され正しい話者に付くことが多い。まれに区間自体が出ない（B の 1 件）が、誤った話者に付くのではなく未割当になる＝表示は従来ラベルにフォールバックする設計と整合
- 長い沈黙（15〜20 秒）を挟んでも同じ人の番号は保たれる（全ケースで確認）
- 同時発話は 2 人の区間が時間的に重なって出力される（ドキュメント通り）。§3.6 の最長重なり割当と整合
- post 文字起こし（30 秒ブロック・kanaria-v1.0）との重ね合わせ: A/B/C いずれも誤話者 0 件。ただし発言切れ目をまたぐ ASR セグメント（A: 1 件・B: 4 件）は多数決で代表話者に寄るため、実運用ではここが誤りの主犯になりうる（§8 の既知リスク通り）

**タイムアウト値の決定（§3.3）**: CPU 実測は音声長の約 4.6%（RTFx 22）。低速マシン（実測の 5 倍遅い）でも音声長の 25% 程度と見積もり、`max(120秒, 音声秒 × 1)` とする。これでもこのマシンの CPU 実測の約 20 倍の余裕がある。GPU 環境ではさらに 1〜2 桁速い。

**メモリ**: ピークは音声長に比例し約 19MB/分（45 分で約 850MB、1 時間なら約 1.1GB 見込み）。短い録音では約 200MB。Q8_0 モデル自体は 106MB。

**ASR 同時実行の影響（§5-6）**: `speech serve kanaria-v1.0`（Vulkan0）へ 3.5 秒チャンクを連続 POST しながら、45 分音声の話者分離を実行。
- ベースライン: 中央値 106ms / p95 122ms / 最大 123ms（15 回）
- GPU（--device auto）話者分離 45 分実行中（18.0s）: 中央値 120ms / p95 180ms / 最大 180ms（16 回・エラー 0）。**影響は軽微**（+15〜60ms 程度）
- CPU 話者分離 10 分実行中（34.0s）: 中央値 132ms / p95 581ms / **最大 1121ms**（28 回・エラー 0）。CPU 全コアを食う時間帯にスパイクが出る。ただし最大でも 3 秒チャンク間隔を大きく下回るため、ライブ文字起こしが恒久的に遅延蓄積するほどではない
- 判断材料: GPU 環境では録音中の実行を禁止しなくてよいレベル。CPU 環境では一瞬の遅延スパイクがありうるが、ユーザー体験を壊すほどではないと考えられる（要ユーザー判断）

**合成音声による代用の限界**（正直な注意点）:
- TTS 声は平坦で安定しており、実人声（抑揚・嗄れ・距離変動）より分離しやすい可能性がある
- 残響・ノイズは簡易合成（固定エコー + 一様ノイズ）で、実際の会議室の残響とは異なる
- 同じ話者の音量・距離が時間で変わるケース（立ち歩き等）は未検証
- 女声 3 人（Ayumi/Sayaka/Nanami）は十分分離できたが、声質の近い同性話者が多い実会議ではより難しい可能性がある

**DZ-0 の結論（エージェント所見）**: 合成音声の範囲では精度・速度とも実用十分。日本語での話者数検出・話者番号の安定性・相槌・同時発話のいずれも仕様通りに動いた。採用可の判断材料は揃ったが、最終判断はユーザーに委ねる（特に CPU 環境での録音中実行を許すかどうか）。

---

## 10. 今回やらないもの（今後の候補）

- 発言単位での話者の手動付け替え（再解析時に手動修正を保護する仕組みを含む）
- 単語タイムスタンプ（`timestamp_granularities[]=word`）を使った長い発言の分割
- 録音直後の自動実行（設定でオン・オフ）
- リアルタイム話者分離（`--streaming-mode` / C API）
- 話者ごとの色分け、話者分離結果の削除
- 「自分」「相手」（話者分離なし）の名前変更
