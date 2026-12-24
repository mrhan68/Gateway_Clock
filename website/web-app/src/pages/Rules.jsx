import React, { useState, useEffect } from 'react'
import { PlusIcon } from '@heroicons/react/24/outline'
import ConfirmDialog from '../components/ConfirmDialog'
import useGatewayRole from '../components/useGatewayRole'
import Toast from '../components/Toast'
import { btnPrimary, btnSecondary, checkbox, heading, input, list, note } from '../components/styles'
import { EditDelete, EmptyState, Field, LoadingRows, Modal, ModalActions, NoGateway, Page, PageHeader, Switch } from '../components/ui'
import { commandLabel, conditionText, releaseText } from '../utils/dashboard'
import { deviceOptions, nameOfDevice } from '../utils/telemetry'
import { getActiveGateway, rulesAPI, devicesAPI } from '../api/client'

const METRICS = {
  temperature: { unit: '°C', hysteresis: 1.5 },
  humidity: { unit: '%', hysteresis: 2.0 },
}

const getDefaultHysteresis = (metric) => (METRICS[metric]?.hysteresis ?? 1.5)

const getSensorUnit = (metric) => METRICS[metric]?.unit || ''

function Rules() {
  const { isViewer } = useGatewayRole()
  const gatewayId = getActiveGateway()
  const [rules, setRules] = useState([])
  const [devices, setDevices] = useState([])
  const [loading, setLoading] = useState(true)
  const [showModal, setShowModal] = useState(false)
  const [editRule, setEditRule] = useState(null)
  const [deleteRule, setDeleteRule] = useState(null)
  const [notification, setNotification] = useState(null)
  const [formState, setFormState] = useState({
    sensor_device_id: '',
    metric: '',
    condition_type: 'gt',
    threshold: '',
    hysteresis: '1.5',
    cooldown_s: '60',
    target_device_id: '',
    action_command: 'ON',
    enabled: true,
  })

  useEffect(() => {
    if (gatewayId) {
      loadRules()
      loadDevices()
    }
  }, [gatewayId])

  const loadRules = async () => {
    if (!gatewayId) return
    setLoading(true)
    try {
      const res = await rulesAPI.list(gatewayId)
      setRules(res.data || [])
    } catch (err) {
      console.error('Failed to load rules:', err)
      setNotification({ type: 'error', message: err.message || 'Không thể tải danh sách quy tắc' })
    } finally {
      setLoading(false)
    }
  }

  const loadDevices = async () => {
    if (!gatewayId) return
    try {
      const res = await devicesAPI.list(gatewayId)
      setDevices(res.data || [])
    } catch (err) {
      console.error('Failed to load devices:', err)
    }
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    if (!METRICS[formState.metric]) {
      setNotification({ type: 'error', message: 'Vui lòng chọn số đo (nhiệt độ hoặc độ ẩm)' })
      return
    }
    const sensorId = formState.sensor_device_id.trim()
    const parsedHysteresis = parseFloat(formState.hysteresis)
    const parsedCooldown = parseInt(formState.cooldown_s, 10)
    const payload = {
      sensor_device_id: sensorId,
      metric: formState.metric,
      condition_type: formState.condition_type,
      threshold: parseFloat(formState.threshold),
      hysteresis: Number.isFinite(parsedHysteresis) && parsedHysteresis >= 0
        ? parsedHysteresis
        : getDefaultHysteresis(formState.metric),
      cooldown_s: Number.isInteger(parsedCooldown) && parsedCooldown >= 0
        ? parsedCooldown
        : 60,
      target_device_id: formState.target_device_id.trim(),
      action_command: formState.action_command.trim(),
      enabled: Boolean(formState.enabled),
    }

    try {
      if (editRule) {
        await rulesAPI.update(gatewayId, editRule.id, payload)
        setNotification({ type: 'success', message: 'Đã cập nhật quy tắc' })
      } else {
        await rulesAPI.create(gatewayId, payload)
        setNotification({ type: 'success', message: 'Đã tạo mới quy tắc' })
      }
      setShowModal(false)
      setEditRule(null)
      loadRules()
    } catch (err) {
      setNotification({ type: 'error', message: err.message || 'Không thể lưu quy tắc' })
    }
  }

  const handleToggleRule = async (rule, enabled) => {
    try {
      await rulesAPI.update(gatewayId, rule.id, {
        ...rule,
        hysteresis: rule.hysteresis ?? getDefaultHysteresis(rule.metric),
        cooldown_s: rule.cooldown_s ?? 60,
        enabled,
      })
      setRules((prev) =>
        prev.map((r) => (r.id === rule.id ? { ...r, enabled } : r))
      )
      setNotification({
        type: 'success',
        message: enabled ? 'Đã bật quy tắc' : 'Đã tắt quy tắc',
      })
    } catch (err) {
      setNotification({ type: 'error', message: err.message || 'Không thể chuyển trạng thái quy tắc' })
    }
  }

  const handleDelete = async () => {
    if (!deleteRule) return
    try {
      await rulesAPI.delete(gatewayId, deleteRule.id)
      setNotification({ type: 'success', message: 'Đã xóa quy tắc' })
      setDeleteRule(null)
      loadRules()
    } catch (err) {
      setNotification({ type: 'error', message: err.message || 'Không thể xóa quy tắc' })
    }
  }

  const openEdit = (rule) => {
    setEditRule(rule)
    setFormState({
      sensor_device_id: rule.sensor_device_id || '',
      metric: METRICS[rule.metric] ? rule.metric : '',
      condition_type: rule.condition_type || 'gt',
      threshold: rule.threshold !== undefined && rule.threshold !== null ? String(rule.threshold) : '',
      hysteresis: String(rule.hysteresis ?? getDefaultHysteresis(rule.metric)),
      cooldown_s: String(rule.cooldown_s ?? 60),
      target_device_id: rule.target_device_id || '',
      action_command: rule.action_command || 'ON',
      enabled: rule.enabled !== false,
    })
    setShowModal(true)
  }
  const openAdd = () => {
    setEditRule(null)
    const defaultSensor = sensorDevices[0]?.device_id || ''
    setFormState({
      sensor_device_id: defaultSensor,
      metric: 'temperature',
      condition_type: 'gt',
      threshold: '',
      hysteresis: String(getDefaultHysteresis('temperature')),
      cooldown_s: '60',
      target_device_id: actuatorDevices[0]?.device_id || '',
      action_command: 'ON',
      enabled: true,
    })
    setShowModal(true)
  }

  const actuatorDevices = devices.filter((d) => d.device_type === 'actuator')
  const sensorDevices = devices.filter((d) => d.device_type === 'sensor')

  if (!gatewayId) return <NoGateway />

  const enabledCount = rules.filter((r) => r.enabled).length
  const setField = (key) => (e) => setFormState((prev) => ({ ...prev, [key]: e.target.value }))
  const closeForm = () => {
    setShowModal(false)
    setEditRule(null)
  }

  const describe = (rule) => {
    const sensor = nameOfDevice(rule.sensor_device_id, devices)
    const target = nameOfDevice(rule.target_device_id, devices).toLowerCase()
    return {
      condition: `${sensor}: ${conditionText(rule)}`,
      action: `${commandLabel(rule.action_command)} ${target}`,
    }
  }

  const renderRule = (rule) => {
    const { condition, action } = describe(rule)
    const release = releaseText({ ...rule, hysteresis: rule.hysteresis ?? getDefaultHysteresis(rule.metric) })
    return (
      <li key={rule.id} className="flex items-center gap-4 py-4">
        <div className="flex-1 min-w-0">
          <h2 className={`font-medium ${rule.enabled ? 'text-zinc-100' : 'text-zinc-400'}`}>{action}</h2>
          <p className={rule.enabled ? 'text-zinc-200' : 'text-zinc-400'}>khi {condition}</p>
          <p className={`${note} mt-0.5`}>
            {[!rule.enabled && 'Đang tắt', release, `cách nhau ít nhất ${rule.cooldown_s ?? 60} giây`]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
        <div className="flex flex-col-reverse sm:flex-row items-center gap-x-3">
          {!isViewer && <EditDelete name={action} onEdit={() => openEdit(rule)} onDelete={() => setDeleteRule(rule)} />}
          <Switch
            name={`${action} khi ${condition}`}
            isOn={rule.enabled}
            readOnly={isViewer}
            onToggle={() => handleToggleRule(rule, !rule.enabled)}
          />
        </div>
      </li>
    )
  }

  const unit = getSensorUnit(formState.metric)

  return (
    <Page>
      {notification && (
        <Toast message={notification.message} type={notification.type} onClose={() => setNotification(null)} />
      )}

      <PageHeader
        title="Quy tắc"
        summary={
          rules.length > 0
            ? `${enabledCount}/${rules.length} quy tắc đang bật. Gateway tự chạy quy tắc, kể cả khi mất mạng.`
            : ''
        }
        readOnly={isViewer}
        onRefresh={() => {
          loadRules()
          loadDevices()
        }}
        refreshing={loading}
      >
        {!isViewer && (
          <button type="button" onClick={openAdd} className={btnPrimary}>
            <PlusIcon className="w-5 h-5" />
            Thêm quy tắc
          </button>
        )}
      </PageHeader>

      {loading && rules.length === 0 ? (
        <LoadingRows count={3} />
      ) : rules.length === 0 ? (
        <EmptyState title="Chưa có quy tắc">
          Tạo quy tắc để thiết bị tự bật tắt theo số đo, ví dụ bật quạt khi phòng nóng trên 30 °C.
        </EmptyState>
      ) : (
        <ul className={list}>{rules.map(renderRule)}</ul>
      )}

      {showModal && (
        <Modal title={editRule ? 'Sửa quy tắc' : 'Thêm quy tắc'} onClose={closeForm}>
          <form onSubmit={handleSubmit} className="space-y-6">
            <fieldset className="space-y-4">
              <legend className={`${heading} mb-3`}>Khi</legend>
              <Field label="Cảm biến">
                <select value={formState.sensor_device_id} onChange={setField('sensor_device_id')} className={input} required>
                  <option value="">Chọn cảm biến</option>
                  {deviceOptions(sensorDevices, formState.sensor_device_id).map((id) => (
                    <option key={id} value={id}>
                      {nameOfDevice(id, devices)} ({id})
                    </option>
                  ))}
                </select>
              </Field>
              <div className="grid sm:grid-cols-[1fr_1.7fr_1fr] gap-4">
                <Field label="Số đo">
                  <select
                    value={formState.metric}
                    onChange={(e) => {
                      const nextMetric = e.target.value
                      setFormState((prev) => ({
                        ...prev,
                        metric: nextMetric,
                        hysteresis: editRule ? prev.hysteresis : String(getDefaultHysteresis(nextMetric)),
                      }))
                    }}
                    className={input}
                    required
                  >
                    <option value="">Chọn số đo</option>
                    <option value="temperature">Nhiệt độ</option>
                    <option value="humidity">Độ ẩm</option>
                  </select>
                </Field>
                <Field label="Điều kiện">
                  <select value={formState.condition_type} onChange={setField('condition_type')} className={input}>
                    <option value="gt">Từ mức này trở lên</option>
                    <option value="lt">Từ mức này trở xuống</option>
                    <option value="eq">Bằng</option>
                  </select>
                </Field>
                <Field label={`Mức${unit ? ` (${unit})` : ''}`}>
                  <input
                    type="number"
                    step="0.1"
                    placeholder="30"
                    value={formState.threshold}
                    onChange={setField('threshold')}
                    className={input}
                    required
                  />
                </Field>
              </div>
            </fieldset>

            <fieldset className="space-y-4">
              <legend className={`${heading} mb-3`}>Thì</legend>
              <div className="grid sm:grid-cols-2 gap-4">
                <Field label="Thiết bị">
                  <select
                    value={formState.target_device_id}
                    onChange={setField('target_device_id')}
                    className={input}
                    required
                  >
                    <option value="">Chọn thiết bị</option>
                    {deviceOptions(
                      actuatorDevices.length > 0
                        ? actuatorDevices
                        : ['fan_01', 'heater_01', 'dehumidifier_01', 'aux_01'].map((id) => ({ device_id: id })),
                      formState.target_device_id
                    ).map((id) => (
                      <option key={id} value={id}>
                        {nameOfDevice(id, devices)} ({id})
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Hành động">
                  <select value={formState.action_command} onChange={setField('action_command')} className={input}>
                    <option value="ON">Bật</option>
                    <option value="OFF">Tắt</option>
                    {!['ON', 'OFF'].includes(formState.action_command) && (
                      <option value={formState.action_command}>{formState.action_command}</option>
                    )}
                  </select>
                </Field>
              </div>
            </fieldset>

            <fieldset className="space-y-4">
              <legend className={`${heading} mb-3`}>Tránh bật tắt liên tục</legend>
              <div className="grid sm:grid-cols-2 gap-4">
                <Field label={`Khoảng đệm${unit ? ` (${unit})` : ''}`}>
                  <input
                    type="number"
                    min="0"
                    step="0.1"
                    value={formState.hysteresis}
                    onChange={setField('hysteresis')}
                    className={input}
                    required
                  />
                </Field>
                <Field label="Nghỉ giữa hai lần chạy (giây)">
                  <input
                    type="number"
                    min="0"
                    step="1"
                    value={formState.cooldown_s}
                    onChange={setField('cooldown_s')}
                    className={input}
                    required
                  />
                </Field>
              </div>
              {formState.threshold !== '' && METRICS[formState.metric] && (
                <p className="rounded-lg bg-dark-900 px-4 py-3 text-sm text-zinc-200">
                  Chạy khi {conditionText(formState)}
                  {releaseText(formState) && `; ${releaseText(formState)}`}.
                </p>
              )}
            </fieldset>

            <label className="flex items-center gap-2.5">
              <input
                type="checkbox"
                checked={formState.enabled}
                onChange={(e) => setFormState((prev) => ({ ...prev, enabled: e.target.checked }))}
                className={checkbox}
              />
              Bật quy tắc này
            </label>

            <ModalActions>
              <button type="button" onClick={closeForm} className={btnSecondary}>
                Hủy
              </button>
              <button type="submit" className={btnPrimary}>
                {editRule ? 'Lưu thay đổi' : 'Thêm quy tắc'}
              </button>
            </ModalActions>
          </form>
        </Modal>
      )}

      <ConfirmDialog
        isOpen={!!deleteRule}
        message={deleteRule ? `Xóa quy tắc "${describe(deleteRule).action} khi ${describe(deleteRule).condition}"? Không thể hoàn tác.` : ''}
        confirmText="Xóa quy tắc"
        onConfirm={handleDelete}
        onCancel={() => setDeleteRule(null)}
      />
    </Page>
  )
}

export default Rules
