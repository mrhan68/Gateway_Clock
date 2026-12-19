import React, { useState, useEffect, useCallback } from 'react'
import { BellAlertIcon, ArrowPathIcon, PlusIcon, TrashIcon, PencilSquareIcon } from '@heroicons/react/24/outline'
import ConfirmDialog from '../components/ConfirmDialog'
import Toast from '../components/Toast'
import ReadOnlyBadge from '../components/ReadOnlyBadge'
import useGatewayRole from '../components/useGatewayRole'
import { getActiveGateway, devicesAPI } from '../api/client'
import { alertsAPI, alertRulesAPI, toList } from '../api/alerts'

const TYPE_LABELS = {
  threshold: 'Vượt ngưỡng',
  sensor_offline: 'Cảm biến mất kết nối',
  gateway_offline: 'Gateway mất kết nối',
  login_failures: 'Đăng nhập sai nhiều lần',
}
const SEVERITY_STYLES = {
  info: 'bg-sky-500/10 text-sky-300 border-sky-500/30',
  warning: 'bg-amber-500/10 text-amber-300 border-amber-500/30',
  critical: 'bg-rose-500/10 text-rose-300 border-rose-500/30',
}
const SEVERITY_LABELS = { info: 'Thông tin', warning: 'Cảnh báo', critical: 'Nghiêm trọng' }
const EMPTY_FORM = {
  device_id: '',
  metric: 'temperature',
  condition: 'gt',
  threshold: '',
  hysteresis: '0.5',
  close_delay_s: '60',
  severity: 'warning',
  enabled: true,
}
const inputCls =
  'w-full px-3 py-2 text-xs bg-zinc-950 border border-zinc-800 rounded-lg text-zinc-100 focus:outline-none focus:border-emerald-500'

const fmt = (iso) => (iso ? new Date(iso).toLocaleString('vi-VN') : '—')

function Alerts() {
  const gatewayId = getActiveGateway()
  const { isViewer, isOwner } = useGatewayRole()
  const [status, setStatus] = useState('open')
  const [alerts, setAlerts] = useState([])
  const [rules, setRules] = useState([])
  const [devices, setDevices] = useState([])
  const [loading, setLoading] = useState(true)
  const [notification, setNotification] = useState(null)
  const [showForm, setShowForm] = useState(false)
  const [editRule, setEditRule] = useState(null)
  const [form, setForm] = useState(EMPTY_FORM)
  const [saving, setSaving] = useState(false)
  const [deleteRule, setDeleteRule] = useState(null)

  const loadAlerts = useCallback(async () => {
    setLoading(true)
    try {
      const res = await alertsAPI.listAll(status === 'all' ? {} : { status })
      setAlerts(toList(res.data))
    } catch (err) {
      setNotification({ type: 'error', message: err.message || 'Không thể tải danh sách cảnh báo' })
    } finally {
      setLoading(false)
    }
  }, [status])

  const loadRules = useCallback(async () => {
    if (!gatewayId) return
    try {
      const [r, d] = await Promise.all([alertRulesAPI.list(gatewayId), devicesAPI.list(gatewayId)])
      setRules(toList(r.data?.rules ? r.data.rules : r.data))
      const dl = Array.isArray(d.data) ? d.data : d.data?.devices || []
      setDevices(dl.filter((x) => (x.device_type || x.deviceType) === 'sensor'))
    } catch (err) {
      setNotification({ type: 'error', message: err.message || 'Không thể tải quy tắc cảnh báo' })
    }
  }, [gatewayId])

  useEffect(() => {
    loadAlerts()
    const t = setInterval(loadAlerts, 30000)
    return () => clearInterval(t)
  }, [loadAlerts])

  useEffect(() => {
    loadRules()
  }, [loadRules])

  const openAdd = () => {
    setEditRule(null)
    setForm(EMPTY_FORM)
    setShowForm(true)
  }
  const openEdit = (r) => {
    setEditRule(r)
    setForm({
      device_id: r.device_id ?? '',
      metric: r.metric,
      condition: r.condition,
      threshold: String(r.threshold),
      hysteresis: String(r.hysteresis ?? 0.5),
      close_delay_s: String(r.close_delay_s ?? 60),
      severity: r.severity || 'warning',
      enabled: r.enabled !== false,
    })
    setShowForm(true)
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    const payload = {
      device_id: form.device_id.trim(),
      metric: form.metric,
      condition: form.condition,
      threshold: Number(form.threshold),
      hysteresis: Number(form.hysteresis),
      close_delay_s: Number(form.close_delay_s),
      severity: form.severity,
      enabled: form.enabled,
    }
    if (!payload.device_id || form.threshold === '' || !Number.isFinite(payload.threshold)) {
      setNotification({ type: 'error', message: 'Vui lòng chọn thiết bị và nhập ngưỡng hợp lệ' })
      return
    }
    setSaving(true)
    try {
      if (editRule) await alertRulesAPI.update(gatewayId, editRule.id, payload)
      else await alertRulesAPI.create(gatewayId, payload)
      setShowForm(false)
      setNotification({ type: 'success', message: 'Đã lưu quy tắc cảnh báo' })
      await loadRules()
    } catch (err) {
      setNotification({ type: 'error', message: err.message || 'Không thể lưu quy tắc cảnh báo' })
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async () => {
    const r = deleteRule
    setDeleteRule(null)
    try {
      await alertRulesAPI.delete(gatewayId, r.id)
      setNotification({ type: 'success', message: 'Đã xóa quy tắc cảnh báo' })
      await loadRules()
    } catch (err) {
      setNotification({ type: 'error', message: err.message || 'Không thể xóa quy tắc' })
    }
  }

  const setField = (k) => (e) => setForm({ ...form, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value })

  return (
    <div className="space-y-6 max-w-5xl">
      {notification && (
        <Toast message={notification.message} type={notification.type} onClose={() => setNotification(null)} />
      )}

      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <BellAlertIcon className="w-6 h-6 text-amber-400" />
          <h1 className="text-xl font-bold tracking-tight text-zinc-100">Cảnh báo</h1>
          {isViewer && <ReadOnlyBadge />}
        </div>
        <button
          onClick={() => {
            loadAlerts()
            loadRules()
          }}
          className="p-2 rounded-lg bg-dark-900 border border-zinc-800 text-zinc-400 hover:text-zinc-200"
          title="Tải lại"
        >
          <ArrowPathIcon className={`w-4 h-4 ${loading ? 'animate-spin text-emerald-400' : ''}`} />
        </button>
      </div>

      <div className="flex gap-2">
        {[
          ['open', 'Đang mở'],
          ['closed', 'Đã đóng'],
          ['all', 'Tất cả'],
        ].map(([id, label]) => (
          <button
            key={id}
            onClick={() => setStatus(id)}
            className={`px-3 py-1.5 text-xs rounded-lg border ${
              status === id
                ? 'bg-zinc-800 text-emerald-400 border-zinc-700'
                : 'text-zinc-400 border-zinc-800 hover:bg-zinc-800/50'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="bg-dark-900 border border-zinc-800 rounded-xl overflow-x-auto">
        {alerts.length === 0 ? (
          <p className="p-8 text-center text-xs text-zinc-400">
            {loading ? 'Đang tải…' : 'Không có cảnh báo nào.'}
          </p>
        ) : (
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-zinc-500 border-b border-zinc-800">
                <th className="p-3">Loại</th>
                <th className="p-3">Mức độ</th>
                <th className="p-3">Trạng thái</th>
                <th className="p-3">Gateway / Cảm biến</th>
                <th className="p-3">Giá trị</th>
                <th className="p-3">Mở lúc</th>
                <th className="p-3">Đóng lúc</th>
              </tr>
            </thead>
            <tbody>
              {alerts.map((a) => (
                <tr key={a.id} className="border-b border-zinc-800/60 text-zinc-300 align-top">
                  <td className="p-3">
                    <div className="font-medium text-zinc-200">{TYPE_LABELS[a.type] || a.type}</div>
                    {a.message && <div className="text-[11px] text-zinc-500 mt-0.5">{a.message}</div>}
                  </td>
                  <td className="p-3">
                    <span className={`px-2 py-0.5 rounded-full border text-[10px] ${SEVERITY_STYLES[a.severity] || ''}`}>
                      {SEVERITY_LABELS[a.severity] || a.severity}
                    </span>
                  </td>
                  <td className="p-3">{a.status === 'open' ? 'Đang mở' : 'Đã đóng'}</td>
                  <td className="p-3 font-mono">
                    {a.gateway_id || '—'}
                    {a.device_id ? ` / ${a.device_id}` : ''}
                  </td>
                  <td className="p-3 font-mono">{a.value ?? '—'}</td>
                  <td className="p-3 tabular-nums">{fmt(a.opened_at)}</td>
                  <td className="p-3 tabular-nums">{fmt(a.closed_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {gatewayId && (
        <div className="bg-dark-900 border border-zinc-800 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-zinc-100">Quy tắc cảnh báo của Gateway {gatewayId}</h2>
            {isOwner && (
              <button
                onClick={openAdd}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-500 hover:bg-emerald-400 text-dark-950 text-xs font-semibold rounded-lg"
              >
                <PlusIcon className="w-4 h-4" />
                Thêm quy tắc
              </button>
            )}
          </div>
          {isViewer && (
            <p className="text-xs text-zinc-500">Chỉ chủ sở hữu Gateway mới được thay đổi quy tắc cảnh báo.</p>
          )}
          {rules.length === 0 ? (
            <p className="text-xs text-zinc-400">Chưa có quy tắc cảnh báo.</p>
          ) : (
            <ul className="space-y-2">
              {rules.map((r) => (
                <li
                  key={r.id}
                  className="flex items-center justify-between gap-3 p-3 bg-zinc-950 border border-zinc-800 rounded-lg text-xs text-zinc-300"
                >
                  <div>
                    <span className="font-mono text-zinc-200">{r.device_id}</span>{' '}
                    {r.metric === 'humidity' ? 'độ ẩm' : 'nhiệt độ'} {r.condition === 'lt' ? '<' : '>'} {r.threshold}
                    <span className="text-zinc-500">
                      {' '}
                      · trễ {r.hysteresis} · đóng sau {r.close_delay_s}s ·{' '}
                      {SEVERITY_LABELS[r.severity] || r.severity} · {r.enabled === false ? 'tắt' : 'bật'}
                    </span>
                  </div>
                  {isOwner && (
                    <div className="flex gap-2">
                      <button onClick={() => openEdit(r)} className="p-1.5 text-zinc-400 hover:text-zinc-200" aria-label="Sửa">
                        <PencilSquareIcon className="w-4 h-4" />
                      </button>
                      <button onClick={() => setDeleteRule(r)} className="p-1.5 text-rose-400 hover:text-rose-300" aria-label="Xóa">
                        <TrashIcon className="w-4 h-4" />
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {showForm && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <form
            onSubmit={handleSubmit}
            className="bg-dark-900 border border-zinc-800 rounded-xl p-6 w-full max-w-md space-y-3 text-zinc-100"
          >
            <h2 className="text-base font-semibold">{editRule ? 'Sửa quy tắc cảnh báo' : 'Thêm quy tắc cảnh báo'}</h2>
            <label className="block text-xs text-zinc-300">
              Cảm biến
              <input
                className={inputCls}
                list="alert-sensors"
                value={form.device_id}
                onChange={setField('device_id')}
                maxLength={32}
                required
              />
              <datalist id="alert-sensors">
                {devices.map((d) => (
                  <option key={d.id ?? (d.device_id || d.deviceId)} value={d.device_id || d.deviceId}>
                    {d.name}
                  </option>
                ))}
              </datalist>
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-xs text-zinc-300">
                Đại lượng
                <select className={inputCls} value={form.metric} onChange={setField('metric')}>
                  <option value="temperature">Nhiệt độ</option>
                  <option value="humidity">Độ ẩm</option>
                </select>
              </label>
              <label className="block text-xs text-zinc-300">
                Điều kiện
                <select className={inputCls} value={form.condition} onChange={setField('condition')}>
                  <option value="gt">Lớn hơn</option>
                  <option value="lt">Nhỏ hơn</option>
                </select>
              </label>
              <label className="block text-xs text-zinc-300">
                Ngưỡng
                <input className={inputCls} type="number" step="any" value={form.threshold} onChange={setField('threshold')} required />
              </label>
              <label className="block text-xs text-zinc-300">
                Độ trễ (hysteresis)
                <input className={inputCls} type="number" step="any" min="0" value={form.hysteresis} onChange={setField('hysteresis')} />
              </label>
              <label className="block text-xs text-zinc-300">
                Đóng sau (giây)
                <input className={inputCls} type="number" min="0" max="86400" value={form.close_delay_s} onChange={setField('close_delay_s')} />
              </label>
              <label className="block text-xs text-zinc-300">
                Mức độ
                <select className={inputCls} value={form.severity} onChange={setField('severity')}>
                  <option value="info">Thông tin</option>
                  <option value="warning">Cảnh báo</option>
                  <option value="critical">Nghiêm trọng</option>
                </select>
              </label>
            </div>
            <label className="flex items-center gap-2 text-xs text-zinc-300">
              <input type="checkbox" checked={form.enabled} onChange={setField('enabled')} className="accent-emerald-500" />
              Bật quy tắc
            </label>
            <div className="flex gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="flex-1 px-4 py-2 bg-zinc-800 text-zinc-300 rounded-lg text-xs border border-zinc-700"
              >
                Hủy bỏ
              </button>
              <button
                type="submit"
                disabled={saving}
                className="flex-1 px-4 py-2 bg-emerald-500 text-dark-950 rounded-lg text-xs font-semibold disabled:opacity-50"
              >
                {saving ? 'Đang lưu…' : 'Lưu'}
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmDialog
        isOpen={Boolean(deleteRule)}
        message="Xóa quy tắc cảnh báo này?"
        confirmText="Xóa"
        onConfirm={handleDelete}
        onCancel={() => setDeleteRule(null)}
      />
    </div>
  )
}

export default Alerts
