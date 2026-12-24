import React, { useState, useEffect } from 'react'
import { PlusIcon } from '@heroicons/react/24/outline'
import ConfirmDialog from '../components/ConfirmDialog'
import useGatewayRole from '../components/useGatewayRole'
import Toast from '../components/Toast'
import { btnPrimary, btnSecondary, checkbox, input, link, list, note } from '../components/styles'
import { EditDelete, EmptyState, Field, LoadingRows, Modal, ModalActions, NoGateway, Page, PageHeader, Switch, Tabs } from '../components/ui'
import { commandLabel, formatRepeat, formatRunDay, nextRun } from '../utils/dashboard'
import { deviceOptions, nameOfDevice } from '../utils/telemetry'
import { getActiveGateway, schedulesAPI, devicesAPI } from '../api/client'

const TYPE_LABELS = { alarm: 'Báo thức', automation: 'Bật tắt thiết bị', personal_event: 'Sự kiện cá nhân' }

const ALL_DAYS = [
  { key: 'MON', label: 'T2' },
  { key: 'TUE', label: 'T3' },
  { key: 'WED', label: 'T4' },
  { key: 'THU', label: 'T5' },
  { key: 'FRI', label: 'T6' },
  { key: 'SAT', label: 'T7' },
  { key: 'SUN', label: 'CN' },
]

function Schedules() {
  const { isViewer } = useGatewayRole()
  const gatewayId = getActiveGateway()
  const [schedules, setSchedules] = useState([])
  const [devices, setDevices] = useState([])
  const [loading, setLoading] = useState(true)
  const [showModal, setShowModal] = useState(false)
  const [editSchedule, setEditSchedule] = useState(null)
  const [filterType, setFilterType] = useState('all')
  const [deleteSchedule, setDeleteSchedule] = useState(null)
  const [notification, setNotification] = useState(null)

  // Form modal state
  const [modalType, setModalType] = useState('alarm')
  const [selectedDays, setSelectedDays] = useState([])

  useEffect(() => {
    if (gatewayId) {
      loadSchedules()
      loadDevices()
    }
  }, [gatewayId, filterType])

  const loadSchedules = async () => {
    if (!gatewayId) return
    setLoading(true)
    try {
      const params = filterType !== 'all' ? { type: filterType } : {}
      const res = await schedulesAPI.list(gatewayId, params)
      setSchedules(res.data || [])
    } catch (err) {
      console.error('Failed to load schedules:', err)
      setNotification({ type: 'error', message: err.message || 'Không thể tải danh sách lịch' })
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

  const handleOpenAdd = () => {
    setEditSchedule(null)
    setModalType('alarm')
    setSelectedDays(['MON', 'TUE', 'WED', 'THU', 'FRI'])
    setShowModal(true)
  }

  const handleOpenEdit = (schedule) => {
    setEditSchedule(schedule)
    setModalType(schedule.type || 'alarm')
    setSelectedDays(schedule.repeat_days ? schedule.repeat_days.split(',') : [])
    setShowModal(true)
  }

  const toggleDaySelection = (dayKey) => {
    setSelectedDays((prev) =>
      prev.includes(dayKey) ? prev.filter((d) => d !== dayKey) : [...prev, dayKey]
    )
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    const type = modalType
    const [hour, minute] = e.target.time.value.split(':').map(Number)

    const repeatDays = selectedDays.length > 0 ? selectedDays.join(',') : null
    const oneTimeDate = e.target.one_time_date?.value || null

    const payload = {
      type,
      hour,
      minute,
      repeat_days: repeatDays,
      one_time_date: oneTimeDate,
      enabled: e.target.enabled.checked,
      target_device_id: type === 'automation' ? (e.target.target_device_id?.value.trim() || null) : null,
      action_command: type === 'automation' ? (e.target.action_command?.value.trim() || null) : null,
      title: e.target.title.value.trim() || null,
      buzzer: e.target.buzzer.checked,
    }

    try {
      if (editSchedule) {
        await schedulesAPI.update(gatewayId, editSchedule.id, payload)
        setNotification({ type: 'success', message: `Đã cập nhật lịch thành công` })
      } else {
        await schedulesAPI.create(gatewayId, payload)
        setNotification({ type: 'success', message: `Đã tạo lịch lúc ${formatTime(hour, minute)}` })
      }
      setShowModal(false)
      setEditSchedule(null)
      loadSchedules()
    } catch (err) {
      setNotification({ type: 'error', message: err.message || 'Không thể lưu lịch' })
    }
  }

  const handleToggle = async (schedule, enabled) => {
    try {
      await schedulesAPI.toggle(gatewayId, schedule.id, enabled)
      setSchedules((prev) =>
        prev.map((s) => (s.id === schedule.id ? { ...s, enabled } : s))
      )
      setNotification({
        type: 'success',
        message: `Lịch ${schedule.title || formatTime(schedule.hour, schedule.minute)}: ${enabled ? 'Đã bật' : 'Đã tắt'}`,
      })
    } catch (err) {
      setNotification({ type: 'error', message: err.message || 'Lỗi cập nhật trạng thái lịch' })
    }
  }

  const handleDelete = async () => {
    if (!deleteSchedule) return
    try {
      await schedulesAPI.delete(gatewayId, deleteSchedule.id)
      setNotification({ type: 'success', message: `Đã xóa lịch` })
      setDeleteSchedule(null)
      loadSchedules()
    } catch (err) {
      setNotification({ type: 'error', message: err.message || 'Không thể xóa lịch' })
    }
  }

  const actuators = devices.filter((d) => d.device_type === 'actuator')

  const formatTime = (h, m) =>
    `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`

  if (!gatewayId) return <NoGateway />

  const now = new Date()
  const sorted = [...schedules].sort((a, b) => a.hour * 60 + a.minute - (b.hour * 60 + b.minute))
  const enabledCount = schedules.filter((s) => s.enabled).length
  const closeForm = () => {
    setShowModal(false)
    setEditSchedule(null)
  }

  const renderSchedule = (s) => {
    const time = formatTime(s.hour, s.minute)
    const device = s.target_device_id && nameOfDevice(s.target_device_id, devices)
    const action = device && s.action_command ? `${commandLabel(s.action_command)} ${device.toLowerCase()}` : ''
    const title = s.title || action || TYPE_LABELS[s.type] || 'Lịch'
    const details = [TYPE_LABELS[s.type] || s.type, s.title && action, s.buzzer && 'có còi'].filter(Boolean)
    const run = nextRun(s, now)
    return (
      <li
        key={s.id}
        className="grid grid-cols-[4.5rem_minmax(0,1fr)_auto] md:grid-cols-[5.5rem_minmax(0,1fr)_12rem_auto] items-center gap-x-4 gap-y-1 py-3.5"
      >
        <span className={`text-2xl font-medium ${s.enabled ? 'text-zinc-100' : 'text-zinc-400'}`}>{time}</span>
        <div className="min-w-0">
          <h2 className={`font-medium ${s.enabled ? 'text-zinc-100' : 'text-zinc-400'}`}>{title}</h2>
          <p className={note}>{details.join(' · ')}</p>
        </div>
        <div className="col-start-2 row-start-2 md:col-start-auto md:row-start-auto">
          <p className="text-sm text-zinc-200">{formatRepeat(s)}</p>
          <p className={note}>
            {!s.enabled ? 'Đang tắt' : run ? `Lần tới: ${formatRunDay(run, now).toLowerCase()}` : 'Không còn lần chạy nào'}
          </p>
        </div>
        <div className="col-start-3 row-start-1 row-span-2 md:col-start-auto md:row-span-1 flex flex-col-reverse sm:flex-row items-center gap-x-3">
          {!isViewer && (
            <EditDelete name={title} onEdit={() => handleOpenEdit(s)} onDelete={() => setDeleteSchedule(s)} />
          )}
          <Switch name={`${title}, ${time}`} isOn={s.enabled} readOnly={isViewer} onToggle={() => handleToggle(s, !s.enabled)} />
        </div>
      </li>
    )
  }

  const addButton = !isViewer && (
    <button type="button" onClick={handleOpenAdd} className={btnPrimary}>
      <PlusIcon className="w-5 h-5" />
      Thêm lịch
    </button>
  )

  return (
    <Page>
      {notification && (
        <Toast message={notification.message} type={notification.type} onClose={() => setNotification(null)} />
      )}

      <PageHeader
        title="Lịch"
        summary={schedules.length > 0 && `${enabledCount}/${schedules.length} lịch đang bật`}
        readOnly={isViewer}
        onRefresh={loadSchedules}
        refreshing={loading}
      >
        {addButton}
      </PageHeader>

      <div className="mb-4">
        <Tabs
          label="Loại lịch"
          value={filterType}
          onChange={setFilterType}
          options={[
            { id: 'all', label: 'Tất cả' },
            { id: 'alarm', label: 'Báo thức' },
            { id: 'automation', label: 'Bật tắt thiết bị' },
            { id: 'personal_event', label: 'Sự kiện cá nhân' },
          ]}
        />
      </div>

      {loading && schedules.length === 0 ? (
        <LoadingRows />
      ) : schedules.length === 0 ? (
        <EmptyState title={filterType === 'all' ? 'Chưa có lịch' : 'Không có lịch loại này'}>
          {filterType === 'all'
            ? 'Tạo lịch để đặt báo thức hoặc tự bật tắt thiết bị theo giờ.'
            : 'Chọn Tất cả để xem các lịch khác.'}
        </EmptyState>
      ) : (
        <ul className={list}>{sorted.map(renderSchedule)}</ul>
      )}

      {showModal && (
        <Modal title={editSchedule ? 'Sửa lịch' : 'Thêm lịch'} onClose={closeForm}>
          <form onSubmit={handleSubmit} className="space-y-5">
            <div className="grid sm:grid-cols-2 gap-4">
              <Field label="Loại lịch">
                <select value={modalType} onChange={(e) => setModalType(e.target.value)} className={input}>
                  <option value="alarm">Báo thức</option>
                  <option value="automation">Bật tắt thiết bị</option>
                  <option value="personal_event">Sự kiện cá nhân</option>
                </select>
              </Field>
              <Field label="Giờ chạy">
                <input
                  name="time"
                  type="time"
                  defaultValue={formatTime(editSchedule?.hour ?? 7, editSchedule?.minute ?? 0)}
                  className={input}
                  required
                />
              </Field>
            </div>

            <Field label="Tên lịch">
              <input
                name="title"
                type="text"
                placeholder="Dậy tập thể dục"
                defaultValue={editSchedule?.title || ''}
                className={input}
              />
            </Field>

            {modalType === 'automation' && (
              <div className="grid sm:grid-cols-2 gap-4">
                <Field label="Thiết bị">
                  <select name="target_device_id" defaultValue={editSchedule?.target_device_id || ''} className={input}>
                    <option value="">Chọn thiết bị</option>
                    {deviceOptions(actuators, editSchedule?.target_device_id).map((id) => (
                      <option key={id} value={id}>
                        {nameOfDevice(id, devices)} ({id})
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Hành động">
                  <select name="action_command" defaultValue={editSchedule?.action_command || 'ON'} className={input}>
                    <option value="ON">Bật</option>
                    <option value="OFF">Tắt</option>
                    {editSchedule?.action_command && !['ON', 'OFF'].includes(editSchedule.action_command) && (
                      <option value={editSchedule.action_command}>{editSchedule.action_command}</option>
                    )}
                  </select>
                </Field>
              </div>
            )}

            <fieldset>
              <legend className="text-sm font-medium text-zinc-200 mb-1.5">Lặp lại</legend>
              <div className="grid grid-cols-7 gap-1.5">
                {ALL_DAYS.map((day) => {
                  const selected = selectedDays.includes(day.key)
                  return (
                    <button
                      key={day.key}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => toggleDaySelection(day.key)}
                      className={`min-h-[40px] rounded-lg border text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2 ${
                        selected
                          ? 'bg-emerald-500 border-emerald-500 text-white'
                          : 'border-zinc-600 text-zinc-300 hover:bg-dark-900'
                      }`}
                    >
                      {day.label}
                    </button>
                  )
                })}
              </div>
              <div className="flex gap-4 mt-2">
                <button type="button" onClick={() => setSelectedDays(ALL_DAYS.map((d) => d.key))} className={link}>
                  Hằng ngày
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedDays(['MON', 'TUE', 'WED', 'THU', 'FRI'])}
                  className={link}
                >
                  Thứ 2 đến thứ 6
                </button>
                <button type="button" onClick={() => setSelectedDays([])} className={link}>
                  Bỏ chọn
                </button>
              </div>
            </fieldset>

            <Field
              label="Chỉ chạy một lần vào ngày"
              hint="Để trống nếu lịch lặp lại. Khi có ngày, các thứ đã chọn ở trên không có tác dụng."
            >
              <input
                name="one_time_date"
                type="date"
                defaultValue={editSchedule?.one_time_date || ''}
                className={input}
              />
            </Field>

            <div className="flex flex-wrap gap-x-8 gap-y-3">
              <label className="flex items-center gap-2.5">
                <input type="checkbox" name="buzzer" defaultChecked={editSchedule?.buzzer || false} className={checkbox} />
                Kêu còi
              </label>
              <label className="flex items-center gap-2.5">
                <input
                  type="checkbox"
                  name="enabled"
                  defaultChecked={editSchedule?.enabled !== false}
                  className={checkbox}
                />
                Bật lịch này
              </label>
            </div>

            <ModalActions>
              <button type="button" onClick={closeForm} className={btnSecondary}>
                Hủy
              </button>
              <button type="submit" className={btnPrimary}>
                {editSchedule ? 'Lưu thay đổi' : 'Thêm lịch'}
              </button>
            </ModalActions>
          </form>
        </Modal>
      )}

      <ConfirmDialog
        isOpen={!!deleteSchedule}
        message={`Xóa lịch "${deleteSchedule?.title || formatTime(deleteSchedule?.hour, deleteSchedule?.minute)}"? Không thể hoàn tác.`}
        confirmText="Xóa lịch"
        onConfirm={handleDelete}
        onCancel={() => setDeleteSchedule(null)}
      />
    </Page>
  )
}

export default Schedules
