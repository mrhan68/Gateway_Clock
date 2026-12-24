import React from 'react'
import { heading } from './styles'

/** Settings row: what it is on the left, its controls on the right. */
export default function SettingsSection({ title, text, children }) {
  return (
    <section className="grid md:grid-cols-[16rem_minmax(0,1fr)] gap-x-12 gap-y-4 border-t border-zinc-800 py-7">
      <div>
        <h2 className={heading}>{title}</h2>
        {text && <div className="mt-1 text-sm text-zinc-400">{text}</div>}
      </div>
      <div className="max-w-xl">{children}</div>
    </section>
  )
}
