import React, { useEffect, useState } from 'react'
import { Link, Navigate, useLocation } from 'react-router-dom'
import { authAPI } from '../api/client'
import { useSlow, WAKING_TEXT } from '../utils/useSlow'
import { btnSecondary, link } from './styles'

export default function ProtectedRoute({ children }) {
  const location = useLocation()
  // 'restoring' | 'done' | 'unreachable'
  const [state, setState] = useState(authAPI.isAuthenticated() ? 'done' : 'restoring')
  const slow = useSlow(state === 'restoring')

  useEffect(() => {
    if (state !== 'restoring') return undefined
    let cancelled = false
    authAPI.restore().then((result) => {
      if (!cancelled) setState(result === 'unreachable' ? 'unreachable' : 'done')
    })
    return () => {
      cancelled = true
    }
  }, [state])

  if (state === 'restoring') {
    return (
      <div
        role="status"
        className="min-h-screen bg-zinc-950 flex flex-col items-center justify-center gap-2 px-4 text-center text-sm text-zinc-400"
      >
        <p>Đang khôi phục phiên đăng nhập…</p>
        {slow && <p>{WAKING_TEXT}</p>}
      </div>
    )
  }

  if (state === 'unreachable') {
    return (
      <div className="min-h-screen bg-zinc-950 flex flex-col items-center justify-center gap-4 px-4 text-center text-sm text-zinc-400">
        <p role="alert">Không kết nối được máy chủ. Kiểm tra mạng rồi thử lại.</p>
        <button type="button" onClick={() => setState('restoring')} className={btnSecondary}>
          Thử lại
        </button>
        <Link to="/login" state={{ from: location }} className={link}>
          Đến trang đăng nhập
        </Link>
      </div>
    )
  }

  if (!authAPI.isAuthenticated()) {
    return <Navigate to="/login" state={{ from: location }} replace />
  }

  return children
}
