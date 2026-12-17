import { LoggerFactory, LogCategories } from '@renderer/shared/utils/LoggerFactory'
import React, { useState, useEffect, useCallback, useRef } from 'react'
import { useRecordingContext } from '@renderer/features/recording/RecordingContext'
import { useWorkspace, SourceChoice, SOURCE_LABELS } from '@renderer/features/workspace/WorkspaceContext'
import { useStartConversation } from '@renderer/features/workspace/useStartConversation'
import { filterSelectableAudioInputs } from '@renderer/shared/utils/audioDevices'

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
  const [micDevices, setMicDevices] = useState<MediaDeviceInfo[]>([])
  const menuRef = useRef<HTMLDivElement>(null)
  const { isRecording, isStarting } = useRecordingContext()
  const { selection, sourceChoice, setSourceChoice, micDeviceId, setMicDeviceId } = useWorkspace()
  const startConversation = useStartConversation()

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
      <span className="sp" />
      {!isRecording && Boolean(selection) && (
        <div className="newbtn-wrap" ref={menuRef}>
          <button
            className="newbtn"
            data-testid="new-conversation"
            disabled={isStarting}
            onClick={() => { void startConversation() }}
          >
            {isStarting ? (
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
            disabled={isStarting}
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
