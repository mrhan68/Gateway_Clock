import React, { useState, useEffect } from 'react'
import StatusBadge from '../components/StatusBadge'
import ConfirmDialog from '../components/ConfirmDialog'
import SettingsSection from '../components/SettingsSection'
import Toast from '../components/Toast'
import { btnDangerOutline, btnPrimary, btnSecondary, input, link, note } from '../components/styles'
import { Field, LoadingRows, Page, PageHeader } from '../components/ui'
import SharingPanel from '../components/SharingPanel'
import DeleteAccountCard from '../components/DeleteAccountCard'
import useGatewayRole from '../components/useGatewayRole'
import { getActiveGateway, setActiveGateway, gatewaysAPI } from '../api/client'

const COMMON_TIMEZONES = [
  ['Asia/Ho_Chi_Minh', 'Việt Nam'],
  ['Asia/Bangkok', 'Bangkok'],
  ['Asia/Singapore', 'Singapore'],
  ['Asia/Tokyo', 'Tokyo'],
  ['UTC', 'UTC'],
]

const HARDWARE = [
  ['Vi điều khiển', 'ESP32-S3, hai nhân 240 MHz'],
  ['Bộ nhớ firmware', 'Hai phân vùng, mỗi phân vùng 2 MB'],
  ['Kết nối', 'Wi-Fi 802.11 b/g/n và Bluetooth 5.0 (BLE)'],
  ['Lưu trữ', 'NVS và SPIFFS, giữ lịch khi mất điện'],
]

function Settings() {
  const gatewayId = getActiveGateway()
  const { isViewer, isOwner } = useGatewayRole()
  const [gateway, setGateway] = useState(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [unclaiming, setUnclaiming] = useState(false)
  const [confirmUnclaim, setConfirmUnclaim] = useState(false)
  const [notification, setNotification] = useState(null)
  const [form, setForm] = useState({
    name: '',
    timezone: '',
  })

  useEffect(() => {
    if (gatewayId) loadGateway()
  }, [gatewayId])

  const loadGateway = async () => {
    if (!gatewayId) return
    setLoading(true)
    try {
      const res = await gatewaysAPI.get(gatewayId)
      setGateway(res.data)
      setForm({
        name: res.data.name || '',
        timezone: res.data.timezone || 'Asia/Ho_Chi_Minh',
      })
    } catch (err) {
      console.error('Failed to load gateway:', err)
      setNotification({ type: 'error', message: err.message || 'Không thể tải cài đặt gateway' })
    } finally {
      setLoading(false)
    }
  }

  const handleChange = (e) => {
    setForm({ ...form, [e.target.name]: e.target.value })
  }

  const handleSave = async (e) => {
    e.preventDefault()
    setSaving(true)
    try {
      const res = await gatewaysAPI.update(gatewayId, {
        name: form.name.trim(),
        timezone: form.timezone.trim(),
      })
      setGateway(res.data)
      setNotification({ type: 'success', message: 'Đã lưu cài đặt gateway' })
    } catch (err) {
      setNotification({ type: 'error', message: err.message || 'Không thể lưu cài đặt gateway' })
    } finally {
      setSaving(false)
    }
  }

  const handleUnclaim = async () => {
    setUnclaiming(true)
    try {
      await gatewaysAPI.unclaim(gatewayId)
      try {
        const listRes = await gatewaysAPI.list()
        const remaining = listRes.data || []
        if (remaining.length > 0) {
          setActiveGateway(remaining[0].id)
        } else {
          setActiveGateway('')
        }
      } catch {
        setActiveGateway('')
      }
      window.location.reload()
    } catch (err) {
      setNotification({ type: 'error', message: err.message || 'Không thể hủy liên kết gateway' })
      setUnclaiming(false)
    }
  }

  const [backendUrl, setBackendUrl] = useState(localStorage.getItem('apiBaseUrl') || 'https://smartclock-backend.onrender.com')

  const handleSaveBackendUrl = (e) => {
    e.preventDefault()
    localStorage.setItem('apiBaseUrl', backendUrl.trim().replace(/\/+$/, ''))
    setNotification({ type: 'success', message: 'Đã lưu địa chỉ máy chủ, đang kết nối lại…' })
    setTimeout(() => {
      window.location.reload()
    }, 700)
  }

  const serverSection = (
    <SettingsSection title="Máy chủ" text="Địa chỉ máy chủ mà trang web này kết nối tới.">
      <form onSubmit={handleSaveBackendUrl} className="space-y-4">
        <Field label="Địa chỉ">
          <input
            type="url"
            value={backendUrl}
            onChange={(e) => setBackendUrl(e.target.value)}
            placeholder="https://smartclock-backend.onrender.com"
            className={input}
          />
        </Field>
        <button type="submit" className={btnSecondary}>
          Lưu và kết nối lại
        </button>
      </form>
    </SettingsSection>
  )
  const toast = notification && (
    <Toast message={notification.message} type={notification.type} onClose={() => setNotification(null)} />
  )

  if (!gatewayId) {
    return (
      <Page>
        {toast}
        <h1 className="text-2xl font-semibold text-zinc-100">Cài đặt</h1>
        <p className="mt-1 mb-7 text-sm text-zinc-400">Chưa chọn gateway. Chọn một gateway ở menu để cấu hình.</p>
        {serverSection}
        <DeleteAccountCard />
      </Page>
    )
  }

  const lastSeen = gateway?.last_seen || gateway?.lastSeen
  const isOnline = gateway?.status === 'online' && (!lastSeen || Date.now() - new Date(lastSeen).getTime() <= 300_000)
  const facts = [
    ['Mã gateway', gateway?.id || gatewayId],
    ['IMEI', gateway?.imei],
    ['Địa chỉ MAC', gateway?.mac_address || gateway?.macAddress],
    ['Firmware', gateway?.firmware_version || gateway?.firmwareVersion || 'Chưa rõ'],
    ['Liên lạc gần nhất', lastSeen ? new Date(lastSeen).toLocaleString('vi-VN') : 'Chưa rõ'],
  ].filter(([, value]) => value)

  return (
    <Page>
      {toast}
      <PageHeader
        title="Cài đặt"
        summary={gateway?.name || gatewayId}
        readOnly={isViewer}
        onRefresh={loadGateway}
        refreshing={loading}
      />

      {loading && !gateway ? (
        <LoadingRows />
      ) : (
        <>
          <SettingsSection title="Thông tin gateway" text={<StatusBadge status={isOnline ? 'online' : 'offline'} />}>
            <dl className="grid sm:grid-cols-2 gap-x-8 gap-y-4">
              {facts.map(([label, value]) => (
                <div key={label}>
                  <dt className={note}>{label}</dt>
                  <dd className="text-zinc-100 break-words">{value}</dd>
                </div>
              ))}
            </dl>
          </SettingsSection>

          <SettingsSection title="Tên và múi giờ" text="Múi giờ dùng cho đồng hồ và lịch trên gateway.">
            <form onSubmit={handleSave}>
              <fieldset disabled={isViewer} className="space-y-4">
                <Field label="Tên gateway">
                  <input
                    name="name"
                    type="text"
                    value={form.name}
                    onChange={handleChange}
                    placeholder="Nhà của tôi"
                    className={input}
                    required
                  />
                </Field>
                <div>
                  <Field label="Múi giờ">
                    <input
                      name="timezone"
                      type="text"
                      value={form.timezone}
                      onChange={handleChange}
                      placeholder="Asia/Ho_Chi_Minh"
                      className={input}
                      spellCheck={false}
                    />
                  </Field>
                  {!isViewer && (
                    <div className="flex flex-wrap gap-x-4 gap-y-1 mt-2">
                      {COMMON_TIMEZONES.map(([tz, label]) => (
                        <button key={tz} type="button" onClick={() => setForm({ ...form, timezone: tz })} className={link}>
                          {label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                {!isViewer && (
                  <button type="submit" disabled={saving} className={btnPrimary}>
                    {saving ? 'Đang lưu…' : 'Lưu thay đổi'}
                  </button>
                )}
              </fieldset>
            </form>
          </SettingsSection>

          {isOwner && <SharingPanel gatewayId={gatewayId} onNotify={setNotification} />}

          <SettingsSection title="Phần cứng và cập nhật" text="Thông tin tham khảo, không chỉnh được ở đây.">
            <dl className="grid sm:grid-cols-2 gap-x-8 gap-y-4">
              {HARDWARE.map(([label, value]) => (
                <div key={label}>
                  <dt className={note}>{label}</dt>
                  <dd className="text-zinc-100">{value}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-4 text-sm text-zinc-400">
              Gateway giữ hai bản firmware. Nếu bản mới cập nhật từ xa không khởi động được, gateway tự quay về bản cũ.
            </p>
          </SettingsSection>

          {serverSection}

          {!isViewer && (
            <SettingsSection
              title="Hủy liên kết gateway"
              text="Gỡ gateway này khỏi tài khoản để ghép nối với tài khoản khác."
            >
              <button
                type="button"
                onClick={() => setConfirmUnclaim(true)}
                disabled={unclaiming}
                className={btnDangerOutline}
              >
                {unclaiming ? 'Đang hủy liên kết…' : 'Hủy liên kết'}
              </button>
            </SettingsSection>
          )}

          <DeleteAccountCard />
        </>
      )}

      <ConfirmDialog
        isOpen={confirmUnclaim}
        message={`Hủy liên kết gateway "${gateway?.name || gatewayId}"? Gateway sẽ trở về trạng thái chưa ghép nối.`}
        confirmText="Hủy liên kết"
        cancelText="Giữ lại"
        onConfirm={() => {
          setConfirmUnclaim(false)
          handleUnclaim()
        }}
        onCancel={() => setConfirmUnclaim(false)}
      />
    </Page>
  )
}

export default Settings
