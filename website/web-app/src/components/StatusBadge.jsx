import React from 'react'

const STATUS = {
  online: { label: 'Trực tuyến', text: 'text-zinc-300', dot: 'bg-emerald-500' },
  offline: { label: 'Mất kết nối', text: 'text-rose-400', dot: 'bg-rose-400' },
  unknown: { label: 'Chưa rõ', text: 'text-zinc-400', dot: 'bg-zinc-600' },
}

/** @param {'online'|'offline'|'unknown'} status - device or gateway status */
function StatusBadge({ status }) {
  const { label, text, dot } = STATUS[status] || STATUS.unknown
  return (
    <span className={`inline-flex items-center gap-2 text-sm font-medium whitespace-nowrap ${text}`}>
      <span className={`w-2 h-2 rounded-full ${dot}`} />
      {label}
    </span>
  )
}

export default StatusBadge
