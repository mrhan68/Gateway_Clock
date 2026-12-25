import React, { useEffect, useId, useRef } from 'react'
import { ArrowPathIcon, PencilSquareIcon, TrashIcon, XMarkIcon } from '@heroicons/react/24/outline'
import ReadOnlyBadge from './ReadOnlyBadge'
import { heading, iconBtn, note } from './styles'

export function Page({ children }) {
  return <div className="max-w-6xl mx-auto text-[15px] leading-normal">{children}</div>
}

export function PageHeader({ title, summary, readOnly, onRefresh, refreshing, children }) {
  return (
    <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 mb-7">
      <div className="min-w-0">
        <h1 className="text-2xl font-semibold text-zinc-100">{title}</h1>
        {summary && <p className="mt-1 text-sm text-zinc-400">{summary}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {readOnly && <ReadOnlyBadge />}
        <button
          type="button"
          onClick={onRefresh}
          disabled={refreshing}
          className={`${iconBtn} border border-zinc-700`}
          aria-label="Làm mới dữ liệu"
          title="Làm mới dữ liệu"
        >
          <ArrowPathIcon className={`w-5 h-5 ${refreshing ? 'animate-spin motion-reduce:animate-none' : ''}`} />
        </button>
        {children}
      </div>
    </header>
  )
}

/** Row of mutually exclusive choices. `options` is [{ id, label }]. */
export function Tabs({ label, options, value, onChange }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1 -ml-2.5">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          aria-pressed={value === o.id}
          onClick={() => onChange(o.id)}
          className={`px-2.5 py-2 rounded-md text-sm whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${
            value === o.id
              ? 'bg-dark-900 text-zinc-100 font-medium'
              : 'text-zinc-400 hover:text-zinc-100 hover:bg-dark-900/60'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** Label and hint around one form control, passed as the only child. */
export function Field({ label, hint, children }) {
  const id = useId()
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="block text-sm font-medium text-zinc-200 mb-1.5">
        {label}
      </label>
      {React.cloneElement(children, { id, 'aria-describedby': hint ? `${id}-hint` : undefined })}
      {hint && (
        <p id={`${id}-hint`} className={`${note} mt-1.5`}>
          {hint}
        </p>
      )}
    </div>
  )
}

const FOCUSABLE = 'input:not([disabled]), select:not([disabled]), button:not([disabled]), textarea, a[href], [tabindex="0"]'

export function Modal({ title, onClose, wide, children }) {
  const id = useId()
  const ref = useRef(null)

  useEffect(() => {
    const opener = document.activeElement
    const target = ref.current.querySelector('[data-body] :is(input, select, button):not([disabled])')
    if (!ref.current.contains(document.activeElement)) (target || ref.current).focus()
    return () => opener?.focus?.()
  }, [])

  const handleKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      onClose()
    }
    if (e.key !== 'Tab') return
    // Keep the keyboard focus inside the dialog
    const items = ref.current.querySelectorAll(FOCUSABLE)
    const first = items[0]
    const last = items[items.length - 1]
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault()
      first.focus()
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-zinc-100/50">
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
        tabIndex={-1}
        onKeyDown={handleKeyDown}
        className={`w-full ${wide ? 'max-w-2xl' : 'max-w-lg'} max-h-[90vh] overflow-y-auto rounded-xl bg-white p-6 text-[15px] text-zinc-100 shadow-xl focus:outline-none`}
      >
        <div className="flex items-start justify-between gap-4 mb-5">
          <h2 id={id} className="text-lg font-semibold">
            {title}
          </h2>
          <button type="button" onClick={onClose} className={`${iconBtn} -mt-1.5 -mr-2`} aria-label="Đóng">
            <XMarkIcon className="w-5 h-5" />
          </button>
        </div>
        <div data-body>{children}</div>
      </div>
    </div>
  )
}

export function ModalActions({ children }) {
  return <div className="flex flex-wrap justify-end gap-2 pt-2">{children}</div>
}

export function Switch({ name, isOn, isPending = false, readOnly, onToggle }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={isOn}
      aria-label={name}
      aria-busy={isPending}
      disabled={isPending || readOnly}
      title={readOnly ? 'Chỉ xem: không thể điều khiển' : undefined}
      onClick={onToggle}
      className="h-11 flex-shrink-0 flex items-center rounded-lg disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2"
    >
      <span
        className={`w-[50px] h-[30px] p-[3px] rounded-full transition-colors duration-200 ${
          isOn ? 'bg-emerald-500' : 'bg-zinc-600'
        }`}
      >
        <span
          className={`block w-6 h-6 rounded-full bg-white transition-transform duration-200 motion-reduce:transition-none ${
            isOn ? 'translate-x-5' : ''
          }`}
        />
      </span>
    </button>
  )
}

/** Leave out onDelete for something that can only be edited. */
export function EditDelete({ name, onEdit, onDelete }) {
  return (
    <div className="flex">
      <button type="button" onClick={onEdit} className={iconBtn} aria-label={`Sửa ${name}`} title="Sửa">
        <PencilSquareIcon className="w-5 h-5" />
      </button>
      {onDelete && (
        <button
          type="button"
          onClick={onDelete}
          className={`${iconBtn} hover:!text-rose-400 hover:!bg-rose-500/10`}
          aria-label={`Xóa ${name}`}
          title="Xóa"
        >
          <TrashIcon className="w-5 h-5" />
        </button>
      )}
    </div>
  )
}

export function EmptyState({ title, children, action }) {
  return (
    <div className="border-y border-zinc-800 py-10">
      <h2 className={heading}>{title}</h2>
      <p className="mt-1.5 max-w-xl text-zinc-400">{children}</p>
      {action && <div className="mt-5">{action}</div>}
    </div>
  )
}

export function NoGateway() {
  return (
    <Page>
      <h1 className="text-2xl font-semibold text-zinc-100">Chưa chọn gateway</h1>
      <p className="mt-2 text-zinc-400">Chọn hoặc ghép nối một gateway ở menu để xem dữ liệu.</p>
    </Page>
  )
}

export function LoadingRows({ count = 4 }) {
  return (
    <div role="status" aria-label="Đang tải" className="divide-y divide-zinc-800 border-y border-zinc-800 animate-pulse">
      {[...Array(count)].map((_, i) => (
        <div key={i} className="py-5">
          <div className="h-4 w-52 rounded bg-dark-900" />
          <div className="h-3 w-80 max-w-full rounded bg-dark-900 mt-2.5" />
        </div>
      ))}
    </div>
  )
}
