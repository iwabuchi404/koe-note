import React, { useEffect, useState } from 'react'

interface LoadingOverlayProps {
  loading: boolean
  message?: string
  delay?: number
  /** 複数ペインを同時に待機させる場合は主ペインだけで通知する */
  silent?: boolean
  children: React.ReactNode
}

/** 親要素は position: relative。処理開始時から操作を止め、表示だけを遅らせる。 */
const LoadingOverlay = ({
  loading, message = '読み込んでいます…', delay = 200, silent = false, children
}: LoadingOverlayProps) => {
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    if (!loading) {
      setVisible(false)
      return
    }
    const timer = window.setTimeout(() => setVisible(true), delay)
    return () => window.clearTimeout(timer)
  }, [loading, delay])

  return (
    <>
      <div className="loading-content" aria-busy={loading} {...(loading ? { inert: '' } : {})}>
        {children}
      </div>
      {loading && visible && (
        <div className="loading-overlay" aria-hidden={silent || undefined}>
          {!silent && <span className="loading-message" role="status">
            <span className="spin spin-lg" aria-hidden="true" />
            {message}
          </span>}
        </div>
      )}
    </>
  )
}

export default LoadingOverlay
