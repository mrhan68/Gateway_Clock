import React, { useEffect, useState } from 'react'
import { Navigate, useLocation } from 'react-router-dom'
import { authAPI } from '../api/client'

export default function ProtectedRoute({ children }) {
  const location = useLocation()
  const [restoring, setRestoring] = useState(!authAPI.isAuthenticated())
  const [, setTick] = useState(0)

  useEffect(() => {
    if (!restoring) return undefined
    let cancelled = false
    authAPI.restore().finally(() => {
      if (!cancelled) {
        setRestoring(false)
        setTick((t) => t + 1)
      }
    })
    return () => {
      cancelled = true
    }
  }, [restoring])

  if (restoring) {
    return (
      <div className="min-h-screen bg-zinc-950 flex items-center justify-center text-xs text-zinc-400">
        Đang khôi phục phiên đăng nhập...
      </div>
    )
  }

  if (!authAPI.isAuthenticated()) {
    return <Navigate to="/login" state={{ from: location }} replace />
  }

  return children
}
