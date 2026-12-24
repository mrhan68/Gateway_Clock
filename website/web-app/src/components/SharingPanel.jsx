import React, { useState, useEffect, useCallback } from 'react'
import ConfirmDialog from './ConfirmDialog'
import SettingsSection from './SettingsSection'
import { btnSecondary, input, list, note } from './styles'
import { Field } from './ui'
import { membersAPI } from '../api/members'

const ERROR_MESSAGES = {
  404: 'Không tìm thấy người dùng với tên này.',
  400: 'Không thể chia sẻ cho chính chủ sở hữu hoặc tên không hợp lệ.',
  409: 'Người dùng này đã được chia sẻ gateway.',
}

// Owner-only panel: add a viewer by username, list and remove members.
export default function SharingPanel({ gatewayId, onNotify }) {
  const [members, setMembers] = useState([])
  const [username, setUsername] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [removeTarget, setRemoveTarget] = useState(null)

  const load = useCallback(async () => {
    try {
      const res = await membersAPI.list(gatewayId)
      setMembers(Array.isArray(res.data) ? res.data : res.data?.members || [])
    } catch (err) {
      setError(err.message || 'Không thể tải danh sách chia sẻ')
    }
  }, [gatewayId])

  useEffect(() => {
    load()
  }, [load])

  const handleAdd = async (e) => {
    e.preventDefault()
    const name = username.trim()
    if (!name) return
    setBusy(true)
    setError('')
    try {
      await membersAPI.add(gatewayId, name)
      setUsername('')
      onNotify?.({ type: 'success', message: `Đã chia sẻ (chỉ xem) cho "${name}"` })
      await load()
    } catch (err) {
      setError(ERROR_MESSAGES[err.status] || err.message || 'Không thể thêm người xem')
    } finally {
      setBusy(false)
    }
  }

  const handleRemove = async () => {
    const m = removeTarget
    setRemoveTarget(null)
    try {
      await membersAPI.remove(gatewayId, m.user_id)
      onNotify?.({ type: 'success', message: `Đã thu hồi quyền của "${m.username}"` })
      await load()
    } catch (err) {
      setError(ERROR_MESSAGES[err.status] || err.message || 'Không thể xóa người xem')
    }
  }

  return (
    <SettingsSection title="Chia sẻ" text="Người được chia sẻ chỉ xem được, không điều khiển được thiết bị.">
      <form onSubmit={handleAdd} className="flex flex-col sm:flex-row sm:items-end gap-3">
        <div className="flex-1">
          <Field label="Tên đăng nhập của người xem">
            <input type="text" value={username} onChange={(e) => setUsername(e.target.value)} className={input} />
          </Field>
        </div>
        <button type="submit" disabled={busy || !username.trim()} className={btnSecondary}>
          Thêm người xem
        </button>
      </form>
      {error && (
        <p role="alert" className="mt-2 text-sm text-rose-400">
          {error}
        </p>
      )}
      {members.length === 0 ? (
        <p className={`${note} mt-3`}>Chưa chia sẻ cho ai.</p>
      ) : (
        <ul className={`${list} mt-4`}>
          {members.map((m) => (
            <li key={m.user_id} className="flex items-center justify-between gap-4 py-2">
              <span className="min-w-0 text-zinc-100 break-words">
                {m.username} <span className={note}>{m.role === 'viewer' ? 'chỉ xem' : m.role}</span>
              </span>
              <button
                type="button"
                onClick={() => setRemoveTarget(m)}
                className="px-2.5 min-h-[40px] rounded-lg text-sm text-rose-400 hover:bg-rose-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
                aria-label={`Thu hồi quyền của ${m.username}`}
              >
                Thu hồi
              </button>
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog
        isOpen={Boolean(removeTarget)}
        message={`Thu hồi quyền xem của "${removeTarget?.username}"? Người này sẽ mất truy cập ngay.`}
        confirmText="Thu hồi"
        onConfirm={handleRemove}
        onCancel={() => setRemoveTarget(null)}
      />
    </SettingsSection>
  )
}
