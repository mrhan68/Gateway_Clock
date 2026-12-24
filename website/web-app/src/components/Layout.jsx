import React, { useState, useEffect } from 'react'
import { NavLink, useNavigate } from 'react-router-dom'
import {
  ChartBarIcon,
  CpuChipIcon,
  ClockIcon,
  AdjustmentsHorizontalIcon,
  QueueListIcon,
  Cog6ToothIcon,
  ChevronUpDownIcon,
  XMarkIcon,
  Bars3Icon,
  UserCircleIcon,
  ArrowRightOnRectangleIcon,
  BellAlertIcon,
} from '@heroicons/react/24/outline'
import { getActiveGateway, setActiveGateway, healthCheck, gatewaysAPI, authAPI } from '../api/client'
import StatusBadge from './StatusBadge'
import { btnPrimary, heading, input, list, note } from './styles'
import { Field, Modal, Tabs } from './ui'

const navItems = [
  { name: 'Tổng quan', icon: ChartBarIcon, path: '/dashboard' },
  { name: 'Thiết bị', icon: CpuChipIcon, path: '/devices' },
  { name: 'Lịch', icon: ClockIcon, path: '/schedules' },
  { name: 'Quy tắc', icon: AdjustmentsHorizontalIcon, path: '/rules' },
  { name: 'Cảnh báo', icon: BellAlertIcon, path: '/alerts' },
  { name: 'Sự kiện', icon: QueueListIcon, path: '/events' },
  { name: 'Cài đặt', icon: Cog6ToothIcon, path: '/settings' },
]

const CLAIM_ERROR_MESSAGES = {
  GATEWAY_ALREADY_CLAIMED: 'Gateway này đã thuộc một tài khoản. Hãy hủy liên kết ở tài khoản đó trước.',
  CLAIM_PIN_INVALID: 'Mã PIN không đúng. Xem lại mã 6 ký tự ở màn hình thứ 3 của đồng hồ.',
  GATEWAY_NOT_FOUND: 'Không tìm thấy gateway có IMEI này. Kiểm tra gateway đã bật và có mạng.',
}

const isValidImei = (imei) => {
  if (!/^\d{15}$/.test(imei)) return false
  let sum = 0
  for (let i = 0; i < 15; i++) {
    let d = Number(imei[i])
    if (i % 2 === 1) {
      d *= 2
      if (d >= 10) d -= 9
    }
    sum += d
  }
  return sum % 10 === 0
}

function Layout({ children }) {
  const navigate = useNavigate()
  const currentUser = authAPI.getUser()
  const [backendHealthy, setBackendHealthy] = useState(false)
  const [gateways, setGateways] = useState([])
  const [showGatewayModal, setShowGatewayModal] = useState(false)
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)

  const currentGateway = getActiveGateway()
  const gatewayName = gateways.find((g) => g.id === currentGateway)?.name || currentGateway

  const handleLogout = async () => {
    await authAPI.logout()
    navigate('/login', { replace: true })
  }

  useEffect(() => {
    checkHealth()
    loadGateways()
    const interval = setInterval(checkHealth, 30000)
    return () => clearInterval(interval)
  }, [])

  const checkHealth = async () => {
    try {
      await healthCheck()
      setBackendHealthy(true)
    } catch {
      setBackendHealthy(false)
    }
  }

  const loadGateways = async () => {
    try {
      const res = await gatewaysAPI.list()
      const gwList = res.data || []
      setGateways(gwList)
      if (gwList.length > 0 && (!currentGateway || !gwList.some((g) => g.id === currentGateway))) {
        setActiveGateway(gwList[0].id)
        window.location.reload()
      } else if (gwList.length === 0 && authAPI.isAuthenticated() && currentGateway) {
        setActiveGateway('')
        window.location.reload()
      }
    } catch (err) {
      console.error('Failed to load gateways:', err)
    }
  }

  const handleGatewaySelect = (gatewayId) => {
    setActiveGateway(gatewayId)
    setShowGatewayModal(false)
    window.location.reload()
  }

  const [modalTab, setModalTab] = useState('claim') // 'claim' | 'direct'
  const [claimLoading, setClaimLoading] = useState(false)
  const [claimError, setClaimError] = useState('')

  const handleClaimGateway = async (e) => {
    e.preventDefault()
    setClaimError('')
    const imei = e.target.imei.value.trim()
    const claimPin = e.target.claim_pin.value.trim().toUpperCase()
    const name = e.target.gateway_name.value.trim()
    if (!isValidImei(imei)) {
      setClaimError('IMEI không hợp lệ. Kiểm tra lại đủ 15 chữ số.')
      return
    }
    if (claimPin.length !== 6 || !name) {
      setClaimError('Nhập đủ mã PIN 6 ký tự và tên gateway.')
      return
    }
    setClaimLoading(true)
    try {
      const res = await gatewaysAPI.claim({ imei, claim_pin: claimPin, name })
      const newGwId = res.data?.gateway_id || res.data?.id
      setShowGatewayModal(false)
      if (newGwId) {
        setActiveGateway(newGwId)
      }
      e.target.reset()
      await loadGateways()
      window.location.reload()
    } catch (err) {
      setClaimError(
        CLAIM_ERROR_MESSAGES[err.code] ||
          err.message ||
          'Không ghép nối được. Kiểm tra lại IMEI và mã PIN.',
      )
    } finally {
      setClaimLoading(false)
    }
  }

  const handleAddGateway = async (e) => {
    e.preventDefault()
    setClaimError('')
    const id = e.target.gateway_id.value.trim()
    const name = e.target.gateway_name.value.trim()
    if (!id || !name) return
    setClaimLoading(true)
    try {
      await gatewaysAPI.create({ id, name })
      setShowGatewayModal(false)
      setActiveGateway(id)
      e.target.reset()
      await loadGateways()
      window.location.reload()
    } catch (err) {
      setClaimError(err.message || 'Không thêm được gateway')
    } finally {
      setClaimLoading(false)
    }
  }

  return (
    <div
      className="flex h-screen bg-dark-950 text-zinc-100 overflow-hidden font-sans"
    >
      {/* Mobile Menu Backdrop */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 bg-zinc-100/50 z-40 md:hidden"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      {/* Sidebar Navigation */}
      <aside
        className={`fixed md:static inset-y-0 left-0 z-50 w-64 bg-dark-900 border-r border-zinc-800 flex flex-col transform transition-transform duration-200 ease-in-out md:translate-x-0 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        {/* App Brand Header */}
        <div className="p-4 border-b border-zinc-800">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
                <ClockIcon className="w-4 h-4" />
              </div>
              <div>
                <h1 className="text-sm font-semibold tracking-tight text-zinc-100">
                  Smart Clock
                </h1>
              </div>
            </div>
            <button
              onClick={() => setMobileMenuOpen(false)}
              className="md:hidden text-zinc-400 hover:text-zinc-200 p-1"
              aria-label="Đóng menu"
            >
              <XMarkIcon className="w-5 h-5" />
            </button>
          </div>

          {/* Gateway Selector Widget */}
          <div className="mt-4">
            <button
              onClick={() => setShowGatewayModal(true)}
              className="w-full px-3 py-2 text-xs bg-zinc-950/80 hover:bg-zinc-850 border border-zinc-800 rounded-lg flex items-center justify-between transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50"
              aria-label="Chọn gateway"
            >
              <div className="flex items-center gap-2 truncate">
                <span className="truncate font-medium text-zinc-300">
                  {gatewayName || 'Chọn gateway'}
                </span>
              </div>
              <ChevronUpDownIcon className="w-4 h-4 text-zinc-500 flex-shrink-0" />
            </button>
          </div>
        </div>

        {/* Navigation Items */}
        <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
          {navItems.map((item) => {
            const Icon = item.icon
            return (
              <NavLink
                key={item.path}
                to={item.path}
                onClick={() => setMobileMenuOpen(false)}
                className={({ isActive }) =>
                  `flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-colors ${
                    isActive
                      ? 'bg-zinc-800/90 text-emerald-400 border border-zinc-700/60 shadow-sm'
                      : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/40'
                  } focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50`
                }
              >
                <Icon className="w-4 h-4 flex-shrink-0" />
                <span>{item.name}</span>
              </NavLink>
            )
          })}
        </nav>

        {/* Sidebar Footer: User Account & Health Status */}
        <div className="p-3 border-t border-zinc-800/80 bg-zinc-950/40 space-y-2">
          {currentUser && (
            <div className="flex items-center justify-between px-1 text-xs">
              <div className="flex items-center gap-2 truncate">
                <UserCircleIcon className="w-4 h-4 text-emerald-400 flex-shrink-0" />
                <span className="truncate font-medium text-zinc-300">
                  {currentUser.username || 'Admin'}
                </span>
              </div>
              <button
                onClick={handleLogout}
                className="text-zinc-500 hover:text-rose-400 transition-colors p-1 rounded"
                title="Đăng xuất"
                aria-label="Đăng xuất"
              >
                <ArrowRightOnRectangleIcon className="w-4 h-4" />
              </button>
            </div>
          )}

          <div className="flex items-center justify-between text-xs px-1 pt-1 border-t border-zinc-800/40">
            <div className="flex items-center gap-2">
              <span
                className={`w-2 h-2 rounded-full ${
                  backendHealthy
                    ? 'bg-emerald-400'
                    : 'bg-rose-500'
                }`}
              />
              <span className="text-zinc-400">
                {backendHealthy ? 'Máy chủ đang hoạt động' : 'Mất kết nối máy chủ'}
              </span>
            </div>
            <span className="text-zinc-500">v1.6</span>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {/* Top bar on Mobile */}
        <header className="md:hidden flex items-center justify-between px-4 py-3 border-b border-zinc-800 bg-dark-900">
          <div className="flex items-center gap-2">
            <button
              onClick={() => setMobileMenuOpen(true)}
              className="p-1.5 rounded-md text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800"
              aria-label="Mở menu"
            >
              <Bars3Icon className="w-5 h-5" />
            </button>
            <span className="text-sm font-semibold text-zinc-100">Smart Clock</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setShowGatewayModal(true)}
              className="text-xs px-2.5 py-1 rounded bg-zinc-800 border border-zinc-700 text-zinc-300 max-w-[10rem] truncate"
            >
              {gatewayName || 'Chọn gateway'}
            </button>
            {currentUser && (
              <button
                onClick={handleLogout}
                className="p-1 text-zinc-400 hover:text-rose-400 transition-colors"
                title="Đăng xuất"
                aria-label="Đăng xuất"
              >
                <ArrowRightOnRectangleIcon className="w-4 h-4" />
              </button>
            )}
          </div>
        </header>

        {/* Backend disconnected warning banner */}
        {!backendHealthy && (
          <div className="bg-amber-500/10 border-b border-amber-500/20 px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-300">
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse flex-shrink-0" />
              <span>
                Không kết nối được máy chủ. Dữ liệu trên trang có thể đã cũ.
              </span>
            </div>
            <button
              onClick={() => {
                const current = localStorage.getItem('apiBaseUrl') || 'https://smartclock-backend.onrender.com'
                const url = window.prompt('Địa chỉ máy chủ (ví dụ https://smartclock-backend.onrender.com):', current)
                if (url !== null) {
                  localStorage.setItem('apiBaseUrl', url.trim().replace(/\/+$/, ''))
                  window.location.reload()
                }
              }}
              className="px-2.5 py-1 bg-amber-500/20 hover:bg-amber-500/30 rounded border border-amber-500/40 text-[13px] font-medium transition-colors"
            >
              Đổi địa chỉ máy chủ
            </button>
          </div>
        )}

        {/* Dynamic Page Content */}
        <main className="flex-1 overflow-y-auto p-4 sm:p-6 lg:p-8 bg-dark-950">
          {children}
        </main>
      </div>

      {showGatewayModal && (
        <Modal title="Gateway" onClose={() => setShowGatewayModal(false)}>
          {gateways.length > 0 ? (
            <ul className={`${list} max-h-60 overflow-y-auto`}>
              {gateways.map((gw) => {
                const lastSeen = gw.lastSeen || gw.last_seen
                const isOnline =
                  gw.status === 'online' && (!lastSeen || Date.now() - new Date(lastSeen).getTime() <= 300_000)
                const isCurrent = gw.id === currentGateway
                return (
                  <li key={gw.id}>
                    <button
                      type="button"
                      aria-current={isCurrent || undefined}
                      onClick={() => handleGatewaySelect(gw.id)}
                      className="w-full flex items-center justify-between gap-4 px-2 py-3 text-left hover:bg-dark-900 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-emerald-500"
                    >
                      <span className="min-w-0">
                        <span className={`block font-medium ${isCurrent ? 'text-emerald-400' : 'text-zinc-100'}`}>
                          {gw.name}
                          {isCurrent && ' (đang xem)'}
                        </span>
                        <span className={`${note} block break-words`}>
                          {gw.id}
                          {gw.imei && ` · IMEI ${gw.imei}`}
                        </span>
                      </span>
                      <StatusBadge status={isOnline ? 'online' : 'offline'} />
                    </button>
                  </li>
                )
              })}
            </ul>
          ) : (
            <p className="text-zinc-400">Chưa có gateway nào trong tài khoản.</p>
          )}

          <h3 className={`${heading} mt-7 mb-2`}>Thêm gateway</h3>
          <Tabs
            label="Cách thêm gateway"
            value={modalTab}
            onChange={setModalTab}
            options={[
              { id: 'claim', label: 'Bằng IMEI và mã PIN' },
              { id: 'direct', label: 'Bằng mã gateway' },
            ]}
          />
          {claimError && (
            <p role="alert" className="mt-3 rounded-lg bg-rose-500/10 px-4 py-2.5 text-sm text-rose-300">
              {claimError}
            </p>
          )}
          {modalTab === 'claim' ? (
            <form onSubmit={handleClaimGateway} className="mt-4 space-y-4">
              <p className="text-sm text-zinc-400">
                Xem IMEI và mã PIN ở màn hình thứ 3 của đồng hồ, hoặc trên trang web nội bộ của gateway.
              </p>
              <div className="grid sm:grid-cols-2 gap-4">
                <Field label="IMEI (15 chữ số)">
                  <input
                    name="imei"
                    type="text"
                    inputMode="numeric"
                    maxLength={15}
                    placeholder="869868958201881"
                    spellCheck={false}
                    className={input}
                    required
                  />
                </Field>
                <Field label="Mã PIN (6 ký tự)">
                  <input
                    name="claim_pin"
                    type="text"
                    maxLength={6}
                    placeholder="K7P9M2"
                    spellCheck={false}
                    className={`${input} uppercase`}
                    required
                  />
                </Field>
              </div>
              <Field label="Tên gateway">
                <input name="gateway_name" type="text" placeholder="Nhà của tôi" className={input} required />
              </Field>
              <button type="submit" disabled={claimLoading} className={btnPrimary}>
                {claimLoading ? 'Đang ghép nối…' : 'Ghép nối'}
              </button>
            </form>
          ) : (
            <form onSubmit={handleAddGateway} className="mt-4 space-y-4">
              <Field label="Mã gateway">
                <input
                  name="gateway_id"
                  type="text"
                  placeholder="gateway_001"
                  spellCheck={false}
                  className={input}
                  required
                />
              </Field>
              <Field label="Tên gateway">
                <input name="gateway_name" type="text" placeholder="Nhà của tôi" className={input} required />
              </Field>
              <button type="submit" disabled={claimLoading} className={btnPrimary}>
                {claimLoading ? 'Đang thêm…' : 'Thêm gateway'}
              </button>
            </form>
          )}
        </Modal>
      )}
    </div>
  )
}

export default Layout
