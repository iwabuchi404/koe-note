/**
 * 録音ライフサイクルの状態と遷移・操作可能条件（純粋関数）
 *
 * RecordingContext が所有する録音 phase の正本。状態遷移の可否と
 * 操作の可否をここに集約し、UI の無効化と処理入口の両方が
 * 同じ判定を使えるようにする（A3/A5）。
 *
 * - ディスク上の SessionState（completed/interrupted 等）とは別物で、
 *   実行中の録音ライフサイクルのみを表す
 * - 保存障害の状態（saveHealth）や文字起こし状態は独立して管理し、
 *   ここには組み合わせ状態を追加しない。ただし新規録音の可否には
 *   未保存データの有無を入力として渡す（Phase 1A の保護条件を優先）
 */

/** 録音ライフサイクルの状態 */
export type RecordingPhase =
  /** 録音サービスが稼働しておらず、新規録音を開始できる状態 */
  | 'idle'
  /** 音源取得・サービス起動・セッション作成などの開始処理中 */
  | 'starting'
  /** 録音が成立し音声を取り込んでいる状態 */
  | 'recording'
  /** 停止要求を受け付け、音源の停止・残余チャンクを処理中 */
  | 'stopping'
  /** 音声取り込み終了後、未保存データの保存やセッション確定を行っている状態。
   *  保存障害で利用者の対応を待っている間もここに留まる（idle と誤認させない） */
  | 'finalizing'

/** 許可される状態遷移 */
const TRANSITIONS: Readonly<Record<RecordingPhase, readonly RecordingPhase[]>> = {
  idle: ['starting'],
  // 開始失敗は idle へ、開始中の停止要求は stopping へ
  starting: ['recording', 'idle', 'stopping'],
  recording: ['stopping'],
  // 取り込み停止後は確定処理へ。確定が要らない異常系のみ idle に戻りうる
  stopping: ['finalizing', 'idle'],
  // 確定完了または破棄完了で idle へ戻る
  finalizing: ['idle']
}

/** 状態遷移が許可されるか */
export function canTransition(from: RecordingPhase, to: RecordingPhase): boolean {
  return TRANSITIONS[from].includes(to)
}

/**
 * 状態遷移を実行する。不正な遷移は Error を投げる。
 * 遷移漏れや二重遷移のバグをテストと実行時の両方で検出するための防御
 */
export function assertTransition(from: RecordingPhase, to: RecordingPhase): void {
  if (!canTransition(from, to)) {
    throw new Error(`不正な録音状態遷移: ${from} -> ${to}`)
  }
}

/** 新規録音を開始できるか。phase と未保存データの有無の両方で判断する（A1/A2） */
export function canStartRecording(phase: RecordingPhase, hasUnsavedData: boolean): boolean {
  return phase === 'idle' && !hasUnsavedData
}

/**
 * 停止要求を受け付けられるか。
 * - recording: 通常の停止
 * - starting: 開始中の停止要求（開始完了後に停止へ移行する）
 * - stopping/finalizing: 進行中の処理を共有する（二重停止しない）
 */
export function canRequestStop(phase: RecordingPhase): boolean {
  return phase !== 'idle'
}

/** 実際にキャプチャが動いているか（マイクインジケータ等の表示用） */
export function isCapturing(phase: RecordingPhase): boolean {
  return phase === 'recording'
}

/** 録音系の処理が進行中で新規開始を受け付けられないか（UI の無効化用） */
export function isLifecycleBusy(phase: RecordingPhase): boolean {
  return phase !== 'idle'
}

/** 利用者向けの状態表示テキスト */
export function phaseLabel(phase: RecordingPhase): string {
  switch (phase) {
    case 'idle':
      return ''
    case 'starting':
      return '録音を開始しています'
    case 'recording':
      return '録音中'
    case 'stopping':
      return '録音を停止しています'
    case 'finalizing':
      return '音声を保存しています'
  }
}
