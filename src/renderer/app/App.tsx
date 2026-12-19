import React, { useEffect } from 'react'
import './styles/global.css'
import './styles/shell.css'
import TitleBar from './components/TitleBar/TitleBar'
import MainLayout from './components/MainLayout/MainLayout'
import StatusBar from './components/StatusBar/StatusBar'
import { SettingsProvider } from '@renderer/features/settings/SettingsContext'
import { WorkspaceProvider } from '@renderer/features/workspace/WorkspaceContext'
import { RecordingProvider } from '@renderer/features/recording/RecordingContext'
import { SettingsModalProvider } from '@renderer/features/settings/SettingsModalContext'
import { AudioImportProvider } from '@renderer/features/library/AudioImportContext'
import { LoggerFactory, LogCategories } from '@renderer/shared/utils/LoggerFactory'
import { initializeLogger, enableLoggerDebugMode } from '@renderer/shared/utils/LoggerInitializer'

/**
 * メインアプリケーションコンポーネント
 * VSCodeライクなレイアウトを提供
 *
 * 状態管理はドメイン別 Context に分離:
 *   SettingsContext  … ユーザー設定（localStorage 永続化）
 *   RecordingContext … 録音状態（録音中ファイル情報を含む）
 *   WorkspaceContext … 選択中の会話・音源選択（タブ廃止後の画面状態）
 */
const App: React.FC = () => {
  // ログシステム初期化
  useEffect(() => {
    const initializeLogging = async () => {
      const appLogger = LoggerFactory.getLogger(LogCategories.APP)
      try {
        // ログシステム初期化
        await initializeLogger()

        // アプリケーション開始ログ
        appLogger.info('KoeNoteアプリケーション開始', {
          userAgent: navigator.userAgent,
          url: window.location.href,
          timestamp: new Date().toISOString()
        })

        // 開発環境でデバッグモードを有効化
        if (process.env.NODE_ENV === 'development') {
          enableLoggerDebugMode()
          appLogger.debug('開発者向けログデバッグ機能を有効化 (window.koeNoteLogDebug)')
        }

      } catch (error) {
        appLogger.error('ログシステム初期化エラー:', error)
      }
    }

    initializeLogging()
  }, [])

  return (
    <SettingsProvider>
      <RecordingProvider>
        <WorkspaceProvider>
          <SettingsModalProvider>
            <AudioImportProvider>
              <div className="app">
                <TitleBar />
                <MainLayout />
                <StatusBar />
              </div>
            </AudioImportProvider>
          </SettingsModalProvider>
        </WorkspaceProvider>
      </RecordingProvider>
    </SettingsProvider>
  )
}

export default App
