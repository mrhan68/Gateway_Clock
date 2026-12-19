import React from 'react'
import { EyeIcon } from '@heroicons/react/24/outline'

export default function ReadOnlyBadge({ className = '' }) {
  return (
    <span
      className={`inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-300 border border-amber-500/30 ${className}`}
      title="Bạn chỉ có quyền xem Gateway này (được chia sẻ)"
    >
      <EyeIcon className="w-3.5 h-3.5" />
      Chỉ xem
    </span>
  )
}
