import { LoggerFactory, LogCategories } from '@renderer/shared/utils/LoggerFactory'
import React, { useState, useEffect, useCallback, useRef } from 'react'
import { useRecordingContext } from '@renderer/features/recording/RecordingContext'
import { useWorkspace, SourceChoice, SOURCE_LABELS } from '@renderer/features/workspace/WorkspaceContext'
import { useStartConversation } from '@renderer/features/workspace/useStartConversation'
import { useSettingsModal } from '@renderer/features/settings/SettingsModalContext'
import { useAudioImportContext } from '@renderer/features/library/AudioImportContext'
import { filterSelectableAudioInputs } from '@renderer/shared/utils/audioDevices'
import PortalMenu from '@renderer/shared/PortalMenu'
import { IconMenu } from '@renderer/shared/icons'

const logger = LoggerFactory.getLogger(LogCategories.APP)

const SOURCE_OPTIONS: Array<{ value: SourceChoice; label: string }> = [
  { value: 'microphone', label: SOURCE_LABELS.microphone },
  { value: 'desktop', label: SOURCE_LABELS.desktop },
  { value: 'both', label: SOURCE_LABELS.both }
]

/**
 * アプリケーションのタイトルバー
 * 左: ロゴ + KoeNote / 右: 「● 新しい会話」＋ ▾（音源・マイクデバイス）＋ ウィンドウ操作
 */
const TitleBar: React.FC = () => {
  const [isMaximized, setIsMaximized] = useState<boolean>(false)
  const [isMenuOpen, setIsMenuOpen] = useState(false)
  const [appMenuAnchor, setAppMenuAnchor] = useState<HTMLElement | null>(null)
  const [micDevices, setMicDevices] = useState<MediaDeviceInfo[]>([])
  const menuRef = useRef<HTMLDivElement>(null)
  const { phase } = useRecordingContext()
  const { selection, sourceChoice, setSourceChoice, micDeviceId, setMicDeviceId } = useWorkspace()
  const startConversation = useStartConversation()
  const { openSettings } = useSettingsModal()
  const { importFiles } = useAudioImportContext()

  // アプリケーションメニュー: ファイルを開く（音声取り込み）
  const handleOpenFile = useCallback(async (): Promise<void> => {
    setAppMenuAnchor(null)
    try {
      const result = await window.electronAPI.selectAudioFile()
      if (!result) return
      await importFiles([new File([result.data], result.name)])
    } catch (error) {
      logger.error('ファイルを開くエラー:', error)
    }
  }, [importFiles])

  const handleOpenSettings = useCallback((): void => {
    setAppMenuAnchor(null)
    openSettings('general')
  }, [openSettings])

  const handleQuit = useCallback(async (): Promise<void> => {
    setAppMenuAnchor(null)
    try {
      await window.electronAPI.windowClose()
    } catch (error) {
      logger.error('アプリ終了エラー:', error)
    }
  }, [])

  // 最大化状態を取得
  useEffect(() => {
    const checkMaximized = async () => {
      try {
        const maximized = await window.electronAPI.windowIsMaximized()
        setIsMaximized(maximized)
      } catch (error) {
        logger.error('最大化状態取得エラー:', error)
      }
    }
    checkMaximized()
  }, [])

  // ▾ メニューを開いたときにマイクデバイスを列挙する
  useEffect(() => {
    if (!isMenuOpen) return
    let cancelled = false
    const load = async () => {
      try {
        const devices = await navigator.mediaDevices.enumerateDevices()
        if (!cancelled) {
          // UP-3: default/communications 仮想デバイスは除外（設定画面と共通フィルタ）
          setMicDevices(filterSelectableAudioInputs(devices))
        }
      } catch (error) {
        logger.error('マイクデバイス列挙エラー:', error)
      }
    }
    void load()
    return () => { cancelled = true }
  }, [isMenuOpen])

  // メニュー外クリックで閉じる
  useEffect(() => {
    if (!isMenuOpen) return
    const onMouseDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setIsMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', onMouseDown)
    return () => document.removeEventListener('mousedown', onMouseDown)
  }, [isMenuOpen])

  // ウィンドウ操作ハンドラー
  const handleMinimize = useCallback(async () => {
    try {
      await window.electronAPI.windowMinimize()
    } catch (error) {
      logger.error('最小化エラー:', error)
    }
  }, [])

  const handleMaximize = useCallback(async () => {
    try {
      await window.electronAPI.windowMaximize()
      const maximized = await window.electronAPI.windowIsMaximized()
      setIsMaximized(maximized)
    } catch (error) {
      logger.error('最大化エラー:', error)
    }
  }, [])

  const handleClose = useCallback(async () => {
    try {
      await window.electronAPI.windowClose()
    } catch (error) {
      logger.error('ウィンドウ閉じるエラー:', error)
    }
  }, [])

  return (
    <div className="titlebar">
      <div className="logo">
        <i />
        KoeNote
      </div>
      <button
        className="appmenu-btn"
        data-testid="app-menu"
        aria-label="アプリケーションメニュー"
        aria-expanded={appMenuAnchor !== null}
        onClick={(e) => {
          // currentTarget はイベントディスパッチ後に null 化されるため先に捕捉する
          const el = e.currentTarget
          setAppMenuAnchor((prev) => (prev ? null : el))
        }}
      >
        <IconMenu size={14} />
      </button>
      {appMenuAnchor && (
        <PortalMenu
          anchor={appMenuAnchor}
          onClose={() => setAppMenuAnchor(null)}
          className="itemmenu"
          testId="app-menu-popup"
        >
          <button className="itemmenu-item" data-testid="app-menu-open-file" role="menuitem" onClick={() => { void handleOpenFile() }}>
            ファイルを開く
          </button>
          <button className="itemmenu-item" data-testid="app-menu-open-settings" role="menuitem" onClick={handleOpenSettings}>
            設定を開く
          </button>
          <div className="itemmenu-sep" />
          <button className="itemmenu-item" data-testid="app-menu-quit" role="menuitem" onClick={() => { void handleQuit() }}>
            アプリを終了する
          </button>
        </PortalMenu>
      )}
      <span className="sp" />
      {phase !== 'recording' && Boolean(selection) && (
        <div className="newbtn-wrap" ref={menuRef}>
          <button
            className="newbtn"
            data-testid="new-conversation"
            disabled={phase !== 'idle'}
            title={phase === 'stopping' || phase === 'finalizing' ? '録音の停止・保存処理が完了するまで開始できません' : undefined}
            onClick={() => { void startConversation() }}
          >
            {phase === 'starting' ? (
              <>
                <span className="spin" /> 開始中…
              </>
            ) : (
              `● 新しい会話 · ${SOURCE_LABELS[sourceChoice]}`
            )}
          </button>
          <button
            className="newbtn-caret"
            data-testid="new-conversation-menu"
            aria-label="音源を選択"
            aria-expanded={isMenuOpen}
            disabled={phase !== 'idle'}
            onClick={() => setIsMenuOpen((v) => !v)}
          >
            ▾
          </button>
          {isMenuOpen && (
            <div className="srcmenu" role="menu">
              <div className="srcmenu-label">音源</div>
              {SOURCE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  className="srcmenu-item"
                  role="menuitemradio"
                  aria-checked={sourceChoice === opt.value}
                  onClick={() => { setSourceChoice(opt.value); setIsMenuOpen(false) }}
                >
                  <span className="srcmenu-check">{sourceChoice === opt.value ? '✓' : ''}</span>
                  {opt.label}
                </button>
              ))}
              <div className="srcmenu-sep" />
              <div className="srcmenu-label">マイク</div>
              {/* 未選択（null）は設定の「デフォルトのマイク」を使う状態として選択中に見せる */}
              <button
                className="srcmenu-item"
                role="menuitemradio"
                aria-checked={micDeviceId === null}
                data-testid="mic-default"
                onClick={() => { setMicDeviceId(null); setIsMenuOpen(false) }}
              >
                <span className="srcmenu-check">{micDeviceId === null ? '✓' : ''}</span>
                既定のマイク
              </button>
              {micDevices.map((d) => (
                <button
                  key={d.deviceId}
                  className="srcmenu-item"
                  role="menuitemradio"
                  aria-checked={micDeviceId === d.deviceId}
                  onClick={() => { setMicDeviceId(d.deviceId); setIsMenuOpen(false) }}
                >
                  <span className="srcmenu-check">{micDeviceId === d.deviceId ? '✓' : ''}</span>
                  {d.label || 'マイク'}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      <div className="titlebar__controls">
        <button
          className="titlebar__button titlebar__button--minimize"
          onClick={handleMinimize}
          title="最小化"
        >
          ─
        </button>
        <button
          className="titlebar__button titlebar__button--maximize"
          onClick={handleMaximize}
          title={isMaximized ? '元のサイズに戻す' : '最大化'}
        >
          {isMaximized ? '❐' : '□'}
        </button>
        <button
          className="titlebar__button titlebar__button--close"
          onClick={handleClose}
          title="閉じる"
        >
          ✕
        </button>
      </div>
    </div>
  )
}

export default TitleBar
