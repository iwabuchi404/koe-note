import React, { createContext, useContext } from 'react'
import { useAudioImport, type ImportStatus } from './useAudioImport'

interface AudioImportContextValue {
  status: ImportStatus
  acceptsFile: (name: string) => boolean
  importFiles: (files: Iterable<File>) => Promise<void>
}

const AudioImportContext = createContext<AudioImportContextValue | null>(null)

/**
 * 音声ファイル取り込みをアプリ全体で共有する
 *
 * D&D（会話一覧）とタイトルバーの「ファイルを開く」の両方から同じ
 * パイプラインを使い、取り込み中のステータス表示も一元化する。
 */
export const AudioImportProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const value = useAudioImport()
  return <AudioImportContext.Provider value={value}>{children}</AudioImportContext.Provider>
}

export const useAudioImportContext = (): AudioImportContextValue => {
  const context = useContext(AudioImportContext)
  if (!context) {
    throw new Error('useAudioImportContext must be used within an AudioImportProvider')
  }
  return context
}
