import React, { useEffect } from 'react'
import { XMarkIcon } from '@heroicons/react/24/outline'

/** Result of the last action; stays above an open dialog. */
export default function Toast({ message, type = 'success', onClose, duration = 4000 }) {
  useEffect(() => {
    if (!message || !duration) return
    const timer = setTimeout(() => {
      onClose?.()
    }, duration)
    return () => clearTimeout(timer)
  }, [message, duration, onClose])

  if (!message) return null

  return (
    <div
      role={type === 'error' ? 'alert' : 'status'}
      className={`fixed bottom-6 inset-x-4 sm:left-auto sm:right-6 z-[60] sm:max-w-sm flex items-start gap-3 rounded-lg py-3 pl-4 pr-2 text-sm font-medium text-white shadow-lg ${
        type === 'error' ? 'bg-rose-400' : 'bg-zinc-200'
      }`}
    >
      <span className="flex-1">{message}</span>
      <button
        type="button"
        onClick={onClose}
        className="p-0.5 rounded hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
        aria-label="Đóng thông báo"
      >
        <XMarkIcon className="w-5 h-5" />
      </button>
    </div>
  )
}
