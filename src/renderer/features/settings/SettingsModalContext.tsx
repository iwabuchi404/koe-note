import React, { createContext, useCallback, useContext, useState } from 'react'
import SettingsModal from './SettingsModal'

export type SettingsTab = 'general' | 'models'

interface SettingsModalContextValue {
  /** 設定モーダルを開く（タブ省略時は general） */
  openSettings: (tab?: SettingsTab) => void
}

const SettingsModalContext = createContext<SettingsModalContextValue | null>(null)

/**
 * 設定モーダルの開閉をアプリ全体から行えるようにする
 *
 * モーダル本体はここで1つだけ描画し、ステータスバーの ⚙ ボタンや
 * タイトルバーのメニューなど複数の導線で共有する。
 */
export const SettingsModalProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [isOpen, setIsOpen] = useState(false)
  const [tab, setTab] = useState<SettingsTab>('general')

  const openSettings = useCallback((nextTab: SettingsTab = 'general') => {
    setTab(nextTab)
    setIsOpen(true)
  }, [])

  return (
    <SettingsModalContext.Provider value={{ openSettings }}>
      {children}
      {isOpen && (
        <SettingsModal
          isOpen={isOpen}
          onClose={() => setIsOpen(false)}
          initialTab={tab}
        />
      )}
    </SettingsModalContext.Provider>
  )
}

export const useSettingsModal = (): SettingsModalContextValue => {
  const context = useContext(SettingsModalContext)
  if (!context) {
    throw new Error('useSettingsModal must be used within a SettingsModalProvider')
  }
  return context
}
