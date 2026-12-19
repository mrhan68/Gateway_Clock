import React, { useState, useEffect, useCallback } from 'react'
import { UserGroupIcon, TrashIcon } from '@heroicons/react/24/outline'
import ConfirmDialog from './ConfirmDialog'
import { membersAPI } from '../api/members'

const ERROR_MESSAGES = {
  404: 'Không tìm thấy người dùng với tên này.',
  400: 'Không thể chia sẻ cho chính chủ sở hữu hoặc tên không hợp lệ.',
  409: 'Người dùng này đã được chia sẻ Gateway.',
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
    <div className="bg-dark-900 border border-zinc-800 rounded-xl p-6 shadow-sm space-y-4">
      <h3 className="text-sm font-semibold text-zinc-100 flex items-center gap-2 pb-3 border-b border-zinc-800/80">
        <UserGroupIcon className="w-4 h-4 text-sky-400" />
        Chia sẻ Gateway (quyền chỉ xem)
      </h3>
      <form onSubmit={handleAdd} className="flex flex-col sm:flex-row gap-3">
        <input
          type="text"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          placeholder="Tên đăng nhập người xem"
          className="flex-1 px-3.5 py-2 text-xs bg-zinc-950 border border-zinc-800 rounded-lg text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-emerald-500"
        />
        <button
          type="submit"
          disabled={busy || !username.trim()}
          className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-xs font-medium disabled:opacity-50"
        >
          Thêm người xem
        </button>
      </form>
      {error && (
        <p role="alert" className="text-xs text-rose-400">
          {error}
        </p>
      )}
      {members.length === 0 ? (
        <p className="text-xs text-zinc-400">Chưa chia sẻ cho ai.</p>
      ) : (
        <ul className="space-y-2">
          {members.map((m) => (
            <li
              key={m.user_id}
              className="flex items-center justify-between p-2.5 bg-zinc-950 border border-zinc-800 rounded-lg text-xs text-zinc-300"
            >
              <span>
                <span className="font-medium text-zinc-200">{m.username}</span>{' '}
                <span className="text-zinc-500">· {m.role === 'viewer' ? 'chỉ xem' : m.role}</span>
              </span>
              <button
                onClick={() => setRemoveTarget(m)}
                className="p-1.5 text-rose-400 hover:text-rose-300"
                aria-label={`Thu hồi quyền của ${m.username}`}
              >
                <TrashIcon className="w-4 h-4" />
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
    </div>
  )
}
