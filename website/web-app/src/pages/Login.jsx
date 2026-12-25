import React, { useState } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import { ClockIcon } from '@heroicons/react/24/outline'
import { authAPI } from '../api/client'
import Toast from '../components/Toast'
import { btnPrimary, btnSecondary, checkbox, input, link } from '../components/styles'
import { Field } from '../components/ui'
import { useSlow, WAKING_TEXT } from '../utils/useSlow'

export default function Login() {
  const navigate = useNavigate()
  const location = useLocation()
  const [isRegister, setIsRegister] = useState(false)
  const [loading, setLoading] = useState(false)
  const slow = useSlow(loading)
  const [notification, setNotification] = useState(null)
  const [showConfig, setShowConfig] = useState(false)

  const [backendUrl, setBackendUrl] = useState(
    localStorage.getItem('apiBaseUrl') || 'https://smartclock-backend.onrender.com'
  )

  const [form, setForm] = useState({
    username: '',
    password: '',
    email: '',
    consent: false,
  })

  const handleSaveBackendUrl = (e) => {
    e.preventDefault()
    const cleanUrl = backendUrl.trim().replace(/\/+$/, '')
    localStorage.setItem('apiBaseUrl', cleanUrl)
    setNotification({ type: 'success', message: 'Đã cập nhật địa chỉ máy chủ' })
    setShowConfig(false)
  }

  const handleChange = (e) => {
    setForm({ ...form, [e.target.name]: e.target.type === 'checkbox' ? e.target.checked : e.target.value })
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    setLoading(true)
    setNotification(null)

    try {
      if (isRegister) {
        await authAPI.register(form.username, form.password, form.email, form.consent)
        setNotification({ type: 'success', message: 'Tạo tài khoản thành công, đang chuyển trang…' })
      } else {
        await authAPI.login(form.username, form.password)
        setNotification({ type: 'success', message: 'Đăng nhập thành công, đang mở trang tổng quan…' })
      }

      setTimeout(() => {
        const dest = location.state?.from?.pathname || '/dashboard'
        navigate(dest, { replace: true })
      }, 500)
    } catch (err) {
      setNotification({
        type: 'error',
        message: err.message || (isRegister ? 'Đăng ký thất bại' : 'Đăng nhập thất bại. Vui lòng kiểm tra lại tài khoản.'),
      })
    } finally {
      setLoading(false)
    }
  }

  const switchTo = (register) => {
    setIsRegister(register)
    setNotification(null)
  }

  return (
    <div className="min-h-screen bg-dark-900 flex flex-col items-center justify-center px-4 py-10 text-[15px]">
      {notification && (
        <Toast message={notification.message} type={notification.type} onClose={() => setNotification(null)} />
      )}

      <main className="w-full max-w-sm">
        <div className="flex items-center gap-2.5 mb-5 text-zinc-100">
          <ClockIcon className="w-7 h-7 text-emerald-400" />
          <span className="text-lg font-semibold">Smart Clock</span>
        </div>

        <div className="rounded-xl bg-white p-6">
          <h1 className="text-2xl font-semibold text-zinc-100 mb-5">{isRegister ? 'Tạo tài khoản' : 'Đăng nhập'}</h1>
          <form onSubmit={handleSubmit} className="space-y-4">
            <Field label="Tên đăng nhập">
              <input
                type="text"
                name="username"
                required
                value={form.username}
                onChange={handleChange}
                autoComplete="username"
                className={input}
              />
            </Field>
            {isRegister && (
              <Field label="Email (không bắt buộc)">
                <input
                  type="email"
                  name="email"
                  value={form.email}
                  onChange={handleChange}
                  autoComplete="email"
                  className={input}
                />
              </Field>
            )}
            <Field label="Mật khẩu" hint={isRegister ? 'Ít nhất 6 ký tự.' : undefined}>
              <input
                type="password"
                name="password"
                required
                value={form.password}
                onChange={handleChange}
                autoComplete={isRegister ? 'new-password' : 'current-password'}
                className={input}
              />
            </Field>
            {isRegister && (
              <label className="flex items-start gap-2.5 text-sm text-zinc-300">
                <input
                  type="checkbox"
                  name="consent"
                  required
                  checked={form.consent}
                  onChange={handleChange}
                  className={`${checkbox} mt-0.5`}
                />
                <span>Tôi đồng ý với chính sách quyền riêng tư và việc xử lý dữ liệu cá nhân của tôi.</span>
              </label>
            )}
            <button type="submit" disabled={loading} className={`${btnPrimary} w-full`}>
              {loading ? 'Đang xử lý…' : isRegister ? 'Tạo tài khoản' : 'Đăng nhập'}
            </button>
            {slow && (
              <p role="status" className="text-sm text-zinc-400">
                {WAKING_TEXT}
              </p>
            )}
          </form>
          <p className="mt-5 text-sm text-zinc-400">
            {isRegister ? 'Đã có tài khoản?' : 'Chưa có tài khoản?'}{' '}
            <button type="button" onClick={() => switchTo(!isRegister)} className={link}>
              {isRegister ? 'Đăng nhập' : 'Tạo tài khoản'}
            </button>
          </p>
        </div>

        <div className="mt-5">
          <button type="button" aria-expanded={showConfig} onClick={() => setShowConfig(!showConfig)} className={link}>
            Đổi địa chỉ máy chủ
          </button>
          {showConfig && (
            <form onSubmit={handleSaveBackendUrl} className="mt-3 space-y-3">
              <Field label="Địa chỉ máy chủ">
                <input
                  type="url"
                  value={backendUrl}
                  onChange={(e) => setBackendUrl(e.target.value)}
                  placeholder="https://smartclock-backend.onrender.com"
                  className={input}
                />
              </Field>
              <button type="submit" className={btnSecondary}>
                Lưu địa chỉ
              </button>
            </form>
          )}
        </div>
      </main>
    </div>
  )
}
