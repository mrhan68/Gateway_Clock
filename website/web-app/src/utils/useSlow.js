import { useEffect, useState } from 'react'

export const WAKING_TEXT = 'Máy chủ có thể đang khởi động lại sau thời gian nghỉ, mất khoảng một phút.'

/** True once `active` has lasted longer than `ms`. */
export function useSlow(active, ms = 5000) {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (!active) return undefined
    const timer = setTimeout(() => setSlow(true), ms)
    return () => {
      clearTimeout(timer)
      setSlow(false)
    }
  }, [active, ms])
  return slow
}
