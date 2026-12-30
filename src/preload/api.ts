/**
 * preload の IPC 実装
 *
 * ワイヤ契約は src/shared/ipcContract.ts。invoke/subscribe ヘルパが
 * チャンネル名・引数・戻り値を契約どおりに検査するため、ここで
 * チャンネル名を間違えてもコンパイルエラーになる。
 *
 * preload の役割は「wire 型 ⇔ renderer 向け型」の変換のみ
 * （ArrayBuffer/Blob → Uint8Array、Uint8Array 戻り値のラップなど）。
 */
import { ipcRenderer } from 'electron'
import type { ElectronAPI } from '@shared/types'
import type { FileFilter, IpcContract, IpcEvents, RecordingLifecycleSyncState } from '@shared/ipcContract'

const invoke = <C extends keyof IpcContract>(
  channel: C,
  ...args: IpcContract[C]['req']
): Promise<IpcContract[C]['res']> => ipcRenderer.invoke(channel, ...args)

/** push イベントを購読し、解除関数を返す */
const subscribe = <E extends keyof IpcEvents>(
  channel: E,
  callback: (payload: IpcEvents[E]) => void
): (() => void) => {
  const listener = (_event: unknown, payload: IpcEvents[E]) => callback(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

/**
 * ArrayBuffer | Blob を Uint8Array に変換する
 *
 * contextBridge の realm 境界を越えると instanceof Blob が機能しないため、
 * arrayBuffer() の有無で Blob を判定する（duck-typing）。
 */
const toUint8Array = async (data: ArrayBuffer | Blob): Promise<Uint8Array> => {
  const arrayBuffer =
    typeof (data as Blob).arrayBuffer === 'function'
      ? await (data as Blob).arrayBuffer()
      : (data as ArrayBuffer)
  return new Uint8Array(arrayBuffer)
}

export const api: ElectronAPI = {
  // ---- ダイアログ ----
  selectFolder: () => invoke('dialog:selectFolder'),

  selectFile: (filters) => invoke('dialog:selectFile', filters),

  selectAudioFile: () => invoke('dialog:selectAudioFile'),

  saveFileDialog: (defaultName?: string, filters?: FileFilter[]) =>
    invoke('dialog:saveFile', defaultName, filters),

  // ---- ファイル操作 ----
  saveFile: (buffer: ArrayBuffer, filename: string, subfolder?: string) =>
    invoke('file:save', new Uint8Array(buffer), filename, subfolder),

  saveFileToPath: async (filePath: string, data: ArrayBuffer | Blob) =>
    invoke('file:saveToPath', filePath, await toUint8Array(data)),

  saveTextFile: (filePath: string, content: string) =>
    invoke('file:saveText', filePath, content),

  getFileList: (folderPath: string) => invoke('file:getList', folderPath),

  deleteFile: (filePath: string) => invoke('file:delete', filePath),

  revealPath: (filePath: string) => invoke('file:reveal', filePath),

  loadAudioFile: (filePath: string, sourceId?: string) => invoke('file:loadAudio', filePath, sourceId),

  readFile: async (filePath: string): Promise<Uint8Array> => {
    const buffer = await invoke('file:read', filePath)
    return new Uint8Array(buffer)
  },

  getWorkingDirectory: () => invoke('file:getWorkingDirectory'),

  // ---- 設定 ----
  loadSettings: () => invoke('settings:load'),

  saveSettings: (settings) => invoke('settings:save', settings),
  openThirdPartyNotices: () => invoke('notices:open'),

  // ---- 文字起こしサーバー ----
  // ---- 文字起こしファイル ----
  loadTranscriptionFile: (transFilePath: string) =>
    invoke('transcription:load', transFilePath),

  checkTranscriptionExists: (audioFilePath: string) =>
    invoke('transcription:exists', audioFilePath),

  getTranscriptionPath: (audioFilePath: string) =>
    invoke('transcription:getPath', audioFilePath),

  // ---- モデル管理 ----
  // 実引数はモデルIDではなく削除対象のディレクトリパス（ipcContract の注記参照）
  // ---- speech.cpp モデル管理（Phase 3: `speech` CLI 経由） ----
  speechCppListModels: (tasks?: string[]) => invoke('speechCpp:listModels', tasks),

  speechCppPullModel: (model: string) => invoke('speechCpp:pullModel', model),

  speechCppCancelPull: (model: string) => invoke('speechCpp:cancelPull', model),

  speechCppRemoveModel: (model: string) => invoke('speechCpp:removeModel', model),

  onSpeechCppPullProgress: (callback) => subscribe('speechCpp:pullProgress', callback),
  onQuitAction: (callback) => subscribe('app:quitAction', callback),

  // ---- セッション（v2 録音保存形式） ----
  sessionCreate: (meta) => invoke('sessions:create', meta),

  sessionAppendChunk: async (req) =>
    invoke('sessions:appendChunk', { ...req, data: await toUint8Array(req.data) }),

  sessionUpdate: (sessionId, patch) => invoke('sessions:update', sessionId, patch),

  sessionSaveTranscript: (sessionId, transcript) =>
    invoke('sessions:saveTranscript', sessionId, transcript),

  sessionList: () => invoke('sessions:list'),

  sessionLoad: (sessionId) => invoke('sessions:load', sessionId),

  sessionLoadTranscript: (sessionId, transcriptId) =>
    invoke('sessions:loadTranscript', sessionId, transcriptId),

  sessionLoadDiarization: (sessionId, diarizationId) =>
    invoke('sessions:loadDiarization', sessionId, diarizationId),

  sessionDelete: (sessionId) => invoke('sessions:delete', sessionId),

  sessionExportAudio: (sessionId: string, sourceId: string | undefined, destPath: string) =>
    invoke('sessions:exportAudio', sessionId, sourceId, destPath),

  searchConversations: (query: string) => invoke('sessions:search', query),

  // ---- ライブ文字起こし（WS は main が保持） ----
  transcriptionConnect: (serverUrl, language, connectionId, options) =>
    invoke('transcription:connect', serverUrl, language, connectionId, options),

  transcriptionSendChunk: async (chunk, connectionId) =>
    invoke('transcription:sendChunk', { ...chunk, data: await toUint8Array(chunk.data) }, connectionId),

  transcriptionDisconnect: (connectionId) =>
    invoke('transcription:disconnect', connectionId),

  onTranscriptionConnection: (callback) => subscribe('transcription:connection', callback),

  onTranscriptionResult: (callback) => subscribe('transcription:result', callback),

  onTranscriptionProgress: (callback) => subscribe('transcription:progress', callback),

  onTranscriptionError: (callback) => subscribe('transcription:error', callback),

  // ---- post 文字起こしキュー ----
  transcriptionEnqueueJob: (req) => invoke('transcription:enqueueJob', req),

  transcriptionListJobs: () => invoke('transcription:listJobs'),

  transcriptionCancelJob: (jobId) => invoke('transcription:cancelJob', jobId),

  onTranscriptionJobUpdate: (callback) => subscribe('transcription:jobUpdate', callback),

  // ---- ウィンドウ操作 ----
  windowMinimize: () => invoke('window:minimize'),

  windowMaximize: () => invoke('window:maximize'),

  windowClose: () => invoke('window:close'),

  setUnsavedAudioState: (state: RecordingLifecycleSyncState) => invoke('app:setUnsavedAudioState', state),

  windowIsMaximized: () => invoke('window:isMaximized'),

  // ---- OS のプライバシー設定 ----
  getMicrophoneAccess: () => invoke('system:getMicrophoneAccess'),

  openMicrophoneSettings: () => invoke('system:openMicrophoneSettings'),

  // ---- ログ ----
  logWrite: (message: string) => invoke('log:write', message)
}
