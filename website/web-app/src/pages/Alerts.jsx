import React, { useState, useEffect, useCallback } from 'react'
import { PlusIcon } from '@heroicons/react/24/outline'
import ConfirmDialog from '../components/ConfirmDialog'
import Toast from '../components/Toast'
import { btnPrimary, btnSecondary, checkbox, heading, input, list, note } from '../components/styles'
import { EditDelete, EmptyState, Field, LoadingRows, Modal, ModalActions, Page, PageHeader, Tabs } from '../components/ui'
import useGatewayRole from '../components/useGatewayRole'
import { getActiveGateway, devicesAPI } from '../api/client'
import { alertsAPI, alertRulesAPI, toList } from '../api/alerts'
import { formatPoint } from '../utils/chart'
import { nameOfDevice } from '../utils/telemetry'

const TYPE_LABELS = {
  threshold: 'Vượt ngưỡng',
  sensor_offline: 'Cảm biến mất kết nối',
  gateway_offline: 'Gateway mất kết nối',
  login_failures: 'Đăng nhập sai nhiều lần',
}
const SEVERITY_STYLES = { info: 'text-zinc-400', warning: 'text-amber-400', critical: 'text-rose-400' }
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

const fmt = (iso) => (iso ? formatPoint(new Date(iso).getTime()) : '—')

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
      setNotification({ type: 'error', message: err.message || 'Không thể tải ngưỡng cảnh báo' })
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
      setNotification({ type: 'success', message: 'Đã lưu ngưỡng cảnh báo' })
      await loadRules()
    } catch (err) {
      setNotification({ type: 'error', message: err.message || 'Không thể lưu ngưỡng cảnh báo' })
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async () => {
    const r = deleteRule
    setDeleteRule(null)
    try {
      await alertRulesAPI.delete(gatewayId, r.id)
      setNotification({ type: 'success', message: 'Đã xóa ngưỡng cảnh báo' })
      await loadRules()
    } catch (err) {
      setNotification({ type: 'error', message: err.message || 'Không thể xóa ngưỡng cảnh báo' })
    }
  }

  const setField = (k) => (e) => setForm({ ...form, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value })

  const describeAlert = (a) => {
    // `devices` are those of the selected gateway; another gateway may use the same id for another sensor
    const name = a.device_id ? nameOfDevice(a.device_id, a.gateway_id === gatewayId ? devices : []) : ''
    // Known messages only repeat the type in English; the others carry details worth showing
    const message =
      a.type === 'threshold' && a.message
        ? a.message.replace(a.device_id, '').replace('temperature', 'nhiệt độ').replace('humidity', 'độ ẩm').replace(/(\d)\.(\d)/g, '$1,$2').trim()
        : TYPE_LABELS[a.type] && a.type !== 'login_failures'
          ? ''
          : a.message
    return [name, message, a.gateway_id && `gateway ${a.gateway_id}`]
      .filter(Boolean)
      .join(' · ')
  }

  const describeRule = (r) => {
    const unit = r.metric === 'humidity' ? '%' : '°C'
    const metric = r.metric === 'humidity' ? 'độ ẩm' : 'nhiệt độ'
    const compare = r.condition === 'lt' ? 'dưới' : 'trên'
    return `${nameOfDevice(r.device_id, devices)}: ${metric} ${compare} ${Number(r.threshold).toLocaleString('vi-VN')} ${unit}`
  }

  return (
    <Page>
      {notification && (
        <Toast message={notification.message} type={notification.type} onClose={() => setNotification(null)} />
      )}

      <PageHeader
        title="Cảnh báo"
        summary="Gồm mọi gateway trong tài khoản của bạn."
        readOnly={isViewer}
        onRefresh={() => {
          loadAlerts()
          loadRules()
        }}
        refreshing={loading}
      />

      <div className="mb-4">
        <Tabs
          label="Trạng thái cảnh báo"
          value={status}
          onChange={setStatus}
          options={[
            { id: 'open', label: 'Đang mở' },
            { id: 'closed', label: 'Đã đóng' },
            { id: 'all', label: 'Tất cả' },
          ]}
        />
      </div>

      {loading && alerts.length === 0 ? (
        <LoadingRows count={2} />
      ) : alerts.length === 0 ? (
        <EmptyState title={status === 'open' ? 'Không có cảnh báo nào đang mở' : 'Không có cảnh báo'}>
          Cảnh báo tự mở khi cảm biến hoặc gateway mất kết nối, hoặc khi số đo vượt ngưỡng bạn đặt bên dưới.
        </EmptyState>
      ) : (
        <ul className={list}>
          {alerts.map((a) => (
            <li
              key={a.id}
              className="grid grid-cols-[minmax(0,1fr)_auto] md:grid-cols-[minmax(0,1fr)_16rem_7rem] items-baseline gap-x-6 gap-y-1 py-3.5"
            >
              <div className="min-w-0">
                <h2 className="font-medium text-zinc-100">{TYPE_LABELS[a.type] || a.type}</h2>
                <p className={note}>{describeAlert(a)}</p>
              </div>
              <p className="row-start-2 md:row-start-auto text-sm text-zinc-400">
                {a.status === 'open' ? `Mở từ ${fmt(a.opened_at)}` : `${fmt(a.opened_at)} đến ${fmt(a.closed_at)}`}
              </p>
              <span className={`text-sm font-medium text-right ${SEVERITY_STYLES[a.severity] || 'text-zinc-400'}`}>
                {SEVERITY_LABELS[a.severity] || a.severity}
              </span>
            </li>
          ))}
        </ul>
      )}

      {gatewayId && (
        <section className="mt-12">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
            <h2 className={heading}>Ngưỡng cảnh báo của gateway này</h2>
            {isOwner && (
              <button type="button" onClick={openAdd} className={btnPrimary}>
                <PlusIcon className="w-5 h-5" />
                Thêm ngưỡng
              </button>
            )}
          </div>
          {isViewer && <p className={`${note} mb-3`}>Chỉ chủ sở hữu gateway được thay đổi ngưỡng cảnh báo.</p>}
          {rules.length === 0 ? (
            <p className="border-t border-zinc-800 py-4 text-zinc-400">
              Chưa đặt ngưỡng nào. Thêm ngưỡng để được báo khi nhiệt độ hoặc độ ẩm quá cao hay quá thấp.
            </p>
          ) : (
            <ul className={list}>
              {rules.map((r) => (
                <li key={r.id} className="flex items-center justify-between gap-4 py-3.5">
                  <div className="min-w-0">
                    <h3 className={`font-medium ${r.enabled === false ? 'text-zinc-400' : 'text-zinc-100'}`}>
                      {describeRule(r)}
                    </h3>
                    <p className={note}>
                      {[
                        r.enabled === false && 'Đang tắt',
                        `mức ${(SEVERITY_LABELS[r.severity] || r.severity).toLowerCase()}`,
                        `khoảng đệm ${Number(r.hysteresis).toLocaleString('vi-VN')}`,
                        `tự đóng sau ${r.close_delay_s} giây`,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  </div>
                  {isOwner && (
                    <EditDelete name={describeRule(r)} onEdit={() => openEdit(r)} onDelete={() => setDeleteRule(r)} />
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {showForm && (
        <Modal title={editRule ? 'Sửa ngưỡng cảnh báo' : 'Thêm ngưỡng cảnh báo'} onClose={() => setShowForm(false)}>
          <form onSubmit={handleSubmit} className="space-y-4">
            <Field label="Mã cảm biến" hint="Chọn trong danh sách gợi ý hoặc tự nhập.">
              <input
                className={input}
                list="alert-sensors"
                value={form.device_id}
                onChange={setField('device_id')}
                maxLength={32}
                required
              />
            </Field>
            <datalist id="alert-sensors">
              {devices.map((d) => (
                <option key={d.id ?? (d.device_id || d.deviceId)} value={d.device_id || d.deviceId}>
                  {d.name}
                </option>
              ))}
            </datalist>
            <div className="grid sm:grid-cols-3 gap-4">
              <Field label="Số đo">
                <select className={input} value={form.metric} onChange={setField('metric')}>
                  <option value="temperature">Nhiệt độ</option>
                  <option value="humidity">Độ ẩm</option>
                </select>
              </Field>
              <Field label="Báo khi">
                <select className={input} value={form.condition} onChange={setField('condition')}>
                  <option value="gt">Cao hơn</option>
                  <option value="lt">Thấp hơn</option>
                </select>
              </Field>
              <Field label={`Ngưỡng (${form.metric === 'humidity' ? '%' : '°C'})`}>
                <input
                  className={input}
                  type="number"
                  step="any"
                  value={form.threshold}
                  onChange={setField('threshold')}
                  required
                />
              </Field>
              <Field label="Khoảng đệm">
                <input
                  className={input}
                  type="number"
                  step="any"
                  min="0"
                  value={form.hysteresis}
                  onChange={setField('hysteresis')}
                />
              </Field>
              <Field label="Đóng sau (giây)">
                <input
                  className={input}
                  type="number"
                  min="0"
                  max="86400"
                  value={form.close_delay_s}
                  onChange={setField('close_delay_s')}
                />
              </Field>
              <Field label="Mức độ">
                <select className={input} value={form.severity} onChange={setField('severity')}>
                  <option value="info">Thông tin</option>
                  <option value="warning">Cảnh báo</option>
                  <option value="critical">Nghiêm trọng</option>
                </select>
              </Field>
            </div>
            <label className="flex items-center gap-2.5">
              <input type="checkbox" checked={form.enabled} onChange={setField('enabled')} className={checkbox} />
              Bật ngưỡng này
            </label>
            <ModalActions>
              <button type="button" onClick={() => setShowForm(false)} className={btnSecondary}>
                Hủy
              </button>
              <button type="submit" disabled={saving} className={btnPrimary}>
                {saving ? 'Đang lưu…' : editRule ? 'Lưu thay đổi' : 'Thêm ngưỡng'}
              </button>
            </ModalActions>
          </form>
        </Modal>
      )}

      <ConfirmDialog
        isOpen={Boolean(deleteRule)}
        message={deleteRule ? `Xóa ngưỡng "${describeRule(deleteRule)}"? Không thể hoàn tác.` : ''}
        confirmText="Xóa ngưỡng"
        onConfirm={handleDelete}
        onCancel={() => setDeleteRule(null)}
      />
    </Page>
  )
}

export default Alerts
