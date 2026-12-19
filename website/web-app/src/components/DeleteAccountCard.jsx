import React, { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ExclamationTriangleIcon } from '@heroicons/react/24/outline'
import { authAPI } from '../api/client'
import { accountAPI } from '../api/account'

// Account deletion: password + explicit confirmation, then logout and back to login.
export default function DeleteAccountCard() {
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const close = () => {
    setOpen(false)
    setPassword('')
    setError('')
  }

  const handleDelete = async (e) => {
    e.preventDefault()
    if (!password) {
      setError('Vui lòng nhập mật khẩu để xác nhận.')
      return
    }
    setBusy(true)
    setError('')
    try {
      await accountAPI.remove(password)
      await authAPI.logout()
      navigate('/login', { replace: true })
    } catch (err) {
      setError(
        err.status === 401 || err.status === 403
          ? 'Mật khẩu không đúng.'
          : err.message || 'Không thể xóa tài khoản.',
      )
      setBusy(false)
    }
  }

  return (
    <div className="bg-dark-900 border border-rose-500/30 rounded-xl p-6 shadow-sm">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="p-2 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-400 flex-shrink-0">
            <ExclamationTriangleIcon className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-zinc-100">Xóa tài khoản</h3>
            <p className="text-xs text-zinc-400 mt-1">
              Xóa vĩnh viễn tài khoản cùng mọi Gateway, thiết bị, dữ liệu đo, quy tắc và cảnh báo của bạn. Không thể hoàn tác.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="self-start sm:self-center px-4 py-2 bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 border border-rose-500/40 rounded-lg text-xs font-semibold whitespace-nowrap"
        >
          Xóa tài khoản
        </button>
      </div>

      {open && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <form
            onSubmit={handleDelete}
            className="bg-dark-900 border border-zinc-800 rounded-xl p-6 w-full max-w-sm shadow-2xl text-zinc-100"
          >
            <h2 className="text-base font-semibold mb-2">Xác nhận xóa tài khoản</h2>
            <p className="text-xs text-zinc-400 mb-4 leading-relaxed">
              Thao tác này xóa vĩnh viễn toàn bộ dữ liệu của bạn. Nhập mật khẩu hiện tại để xác nhận.
            </p>
            <input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Mật khẩu hiện tại"
              className="w-full px-3.5 py-2 text-xs bg-zinc-950 border border-zinc-800 rounded-lg text-zinc-100 focus:outline-none focus:border-rose-500"
              autoFocus
            />
            {error && (
              <p role="alert" className="text-xs text-rose-400 mt-2">
                {error}
              </p>
            )}
            <div className="flex gap-2.5 mt-5">
              <button
                type="button"
                onClick={close}
                disabled={busy}
                className="flex-1 px-4 py-2 bg-zinc-800 text-zinc-300 rounded-lg text-xs border border-zinc-700"
              >
                Hủy bỏ
              </button>
              <button
                type="submit"
                disabled={busy}
                className="flex-1 px-4 py-2 bg-rose-600 hover:bg-rose-500 text-white rounded-lg text-xs font-semibold disabled:opacity-50"
              >
                {busy ? 'Đang xóa…' : 'Xóa vĩnh viễn'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  )
}
