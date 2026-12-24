import React, { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { authAPI } from '../api/client'
import { accountAPI } from '../api/account'
import SettingsSection from './SettingsSection'
import { btnDanger, btnDangerOutline, btnSecondary, input } from './styles'
import { Field, Modal, ModalActions } from './ui'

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
    <SettingsSection
      title="Xóa tài khoản"
      text="Xóa vĩnh viễn tài khoản cùng mọi gateway, thiết bị, số đo, quy tắc và cảnh báo."
    >
      <button type="button" onClick={() => setOpen(true)} className={btnDangerOutline}>
        Xóa tài khoản
      </button>

      {open && (
        <Modal title="Xóa tài khoản" onClose={busy ? () => {} : close}>
          <form onSubmit={handleDelete} className="space-y-4">
            <p className="text-zinc-300">Toàn bộ dữ liệu của bạn sẽ bị xóa và không thể khôi phục.</p>
            <Field label="Mật khẩu hiện tại">
              <input
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className={input}
              />
            </Field>
            {error && (
              <p role="alert" className="text-sm text-rose-400">
                {error}
              </p>
            )}
            <ModalActions>
              <button type="button" onClick={close} disabled={busy} className={btnSecondary}>
                Hủy
              </button>
              <button type="submit" disabled={busy} className={btnDanger}>
                {busy ? 'Đang xóa…' : 'Xóa vĩnh viễn'}
              </button>
            </ModalActions>
          </form>
        </Modal>
      )}
    </SettingsSection>
  )
}
