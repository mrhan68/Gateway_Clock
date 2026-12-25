import React, { useState, useEffect } from 'react'
import { ArrowPathIcon, PlusIcon } from '@heroicons/react/24/outline'
import StatusBadge from '../components/StatusBadge'
import useGatewayRole from '../components/useGatewayRole'
import ConfirmDialog from '../components/ConfirmDialog'
import TelemetryChart from '../components/TelemetryChart'
import { normalizeTelemetry, relayOf, withoutRelayAliases, lastValueUnit } from '../utils/telemetry'
import Toast from '../components/Toast'
import { btnPrimary, btnSecondary, heading, iconBtn, input, list, note } from '../components/styles'
import { EditDelete, EmptyState, Field, LoadingRows, Modal, ModalActions, NoGateway, Page, PageHeader, Switch, Tabs } from '../components/ui'
import { formatPoint } from '../utils/chart'
import {
  getActiveGateway,
  devicesAPI,
  telemetryAPI,
} from '../api/client'

const DISCOVERY_REFRESH_MS = 20000

const normalizeMac = (mac) => String(mac || '').toUpperCase()

const deviceIdFromMac = (mac) =>
  `ble_${String(mac || '').replace(/[^0-9A-Fa-f]/g, '').toLowerCase()}`.slice(0, 32)

const isRelayOn = (device) =>
  String(device.last_value).toUpperCase() === 'ON' || Number(device.last_value) === 1

function Devices() {
  const gatewayId = getActiveGateway()
  const { isViewer } = useGatewayRole()
  const [devices, setDevices] = useState([])
  const [loading, setLoading] = useState(true)
  const [filterType, setFilterType] = useState('all')
  const [searchQuery, setSearchQuery] = useState('')
  const [showModal, setShowModal] = useState(false)
  const [editDevice, setEditDevice] = useState(null)
  const [deleteDevice, setDeleteDevice] = useState(null)
  const [commandDevice, setCommandDevice] = useState(null)
  const [commandText, setCommandText] = useState('')
  const [togglingDevices, setTogglingDevices] = useState({})
  const [notification, setNotification] = useState(null)
  const [telemetryDevice, setTelemetryDevice] = useState(null)
  const [telemetryData, setTelemetryData] = useState([])
  const [loadingTelemetry, setLoadingTelemetry] = useState(false)
  const [discovered, setDiscovered] = useState([])
  const [loadingDiscovered, setLoadingDiscovered] = useState(false)
  const [discoveredError, setDiscoveredError] = useState(null)
  const [addingMac, setAddingMac] = useState(null)

  useEffect(() => {
    if (gatewayId) {
      loadDevices()
      const interval = setInterval(loadDevices, 15000)
      return () => clearInterval(interval)
    }
  }, [gatewayId])

  useEffect(() => {
    if (gatewayId) {
      loadDiscovered()
      const interval = setInterval(loadDiscovered, DISCOVERY_REFRESH_MS)
      return () => clearInterval(interval)
    }
  }, [gatewayId])

  const loadDiscovered = async () => {
    if (!gatewayId) return
    setLoadingDiscovered(true)
    try {
      const res = await devicesAPI.listDiscovered(gatewayId)
      setDiscovered(Array.isArray(res.data) ? res.data : [])
      setDiscoveredError(null)
    } catch (err) {
      console.error('Failed to load discovered sensors:', err)
      setDiscoveredError(err.message || 'Không thể tải danh sách cảm biến phát hiện')
    } finally {
      setLoadingDiscovered(false)
    }
  }

  const handleAddDiscovered = async (entry) => {
    const mac = normalizeMac(entry.mac_address)
    const payload = {
      device_id: deviceIdFromMac(mac),
      name: (entry.name && String(entry.name).trim()) || `Cảm biến ${mac.slice(-5)}`,
      device_type: 'sensor',
      protocol: 'ble',
      mac_address: mac,
      mqtt_topic: null,
      capabilities: JSON.stringify(['temperature', 'humidity']),
    }
    setAddingMac(mac)
    try {
      await devicesAPI.create(gatewayId, payload)
      setNotification({ type: 'success', message: `Đã thêm cảm biến "${payload.name}"` })
      await Promise.all([loadDevices(), loadDiscovered()])
    } catch (err) {
      setNotification({ type: 'error', message: err.message || 'Không thể thêm cảm biến' })
    } finally {
      setAddingMac(null)
    }
  }

  const loadDevices = async () => {
    if (!gatewayId) return
    setLoading(true)
    try {
      const res = await devicesAPI.list(gatewayId)
      setDevices(withoutRelayAliases(res.data || []))
    } catch (err) {
      console.error('Failed to load devices:', err)
      setNotification({ type: 'error', message: err.message || 'Không thể tải danh sách thiết bị' })
    } finally {
      setLoading(false)
    }
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    const payload = {
      device_id: e.target.device_id.value.trim(),
      name: e.target.name.value.trim(),
      device_type: e.target.device_type.value,
      protocol: e.target.protocol.value,
      mac_address: e.target.mac_address.value.trim() || null,
      mqtt_topic: e.target.mqtt_topic.value.trim() || null,
      capabilities: e.target.capabilities.value.trim() || null,
    }
    try {
      if (editDevice) {
        await devicesAPI.update(gatewayId, editDevice.device_id, payload)
        setNotification({ type: 'success', message: `Đã cập nhật thiết bị "${payload.name}" thành công` })
      } else {
        await devicesAPI.create(gatewayId, payload)
        setNotification({ type: 'success', message: `Đã thêm thiết bị mới "${payload.name}"` })
      }
      setShowModal(false)
      setEditDevice(null)
      e.target.reset()
      loadDevices()
    } catch (err) {
      setNotification({ type: 'error', message: err.message || 'Không thể lưu thông tin thiết bị' })
    }
  }

  const handleDelete = async () => {
    if (!deleteDevice) return
    try {
      await devicesAPI.delete(gatewayId, deleteDevice.device_id)
      setNotification({ type: 'success', message: `Đã xóa thiết bị "${deleteDevice.name}"` })
      setDeleteDevice(null)
      loadDevices()
    } catch (err) {
      setNotification({ type: 'error', message: err.message || 'Không thể xóa thiết bị' })
    }
  }

  const handleCommand = async () => {
    if (!commandDevice || !commandText) return
    try {
      await devicesAPI.sendCommand(gatewayId, commandDevice.device_id, commandText)
      setNotification({
        type: 'success',
        message: `Đã gửi lệnh ${commandText} tới ${commandDevice.name}`,
      })
      setCommandDevice(null)
      setCommandText('')
      loadDevices()
    } catch (err) {
      setNotification({ type: 'error', message: err.message || 'Không thể gửi lệnh điều khiển' })
    }
  }

  const handleQuickToggle = async (device) => {
    const nextCommand = isRelayOn(device) ? 'OFF' : 'ON'

    setTogglingDevices((prev) => ({ ...prev, [device.device_id]: true }))
    try {
      await devicesAPI.sendCommand(gatewayId, device.device_id, nextCommand)
      // Optimistic state update
      setDevices((prev) =>
        prev.map((d) =>
          d.device_id === device.device_id ? { ...d, last_value: nextCommand } : d
        )
      )
      setNotification({
        type: 'success',
        message: `Đã gửi lệnh ${nextCommand === 'ON' ? 'bật' : 'tắt'} ${device.name.toLowerCase()}`,
      })
    } catch (err) {
      setNotification({
        type: 'error',
        message: err.message || `Lỗi khi chuyển trạng thái ${device.name}`,
      })
    } finally {
      setTogglingDevices((prev) => ({ ...prev, [device.device_id]: false }))
    }
  }

  const handleOpenTelemetry = async (device) => {
    setTelemetryDevice(device)
    setLoadingTelemetry(true)
    try {
      const res = await telemetryAPI.list(gatewayId, device.device_id, { limit: 100 })
      setTelemetryData(res.data || [])
    } catch (err) {
      console.error('Failed to load telemetry:', err)
      setTelemetryData([])
    } finally {
      setLoadingTelemetry(false)
    }
  }

  const openEdit = (device) => {
    setEditDevice(device)
    setShowModal(true)
  }
  const openAdd = () => {
    setEditDevice(null)
    setShowModal(true)
  }

  const telemetrySeries = normalizeTelemetry(Array.isArray(telemetryData) ? telemetryData : [])

  const filteredDevices = devices.filter((device) => {
    const matchesType =
      filterType === 'all' ? true : device.device_type === filterType
    const matchesSearch =
      !searchQuery ||
      device.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      device.device_id.toLowerCase().includes(searchQuery.toLowerCase())
    return matchesType && matchesSearch
  })

  const knownMacs = new Set(devices.map((d) => normalizeMac(d.mac_address)).filter(Boolean))
  const discoveredToShow = discovered.filter((e) => !knownMacs.has(normalizeMac(e.mac_address)))

  if (!gatewayId) return <NoGateway />

  const groups = [
    { id: 'sensor', title: 'Cảm biến', items: filteredDevices.filter((d) => d.device_type === 'sensor') },
    { id: 'actuator', title: 'Rơ-le', items: filteredDevices.filter((d) => d.device_type === 'actuator') },
    {
      id: 'other',
      title: 'Khác',
      items: filteredDevices.filter((d) => !['sensor', 'actuator'].includes(d.device_type)),
    },
  ].filter((g) => g.items.length > 0)
  const isFiltered = Boolean(searchQuery) || filterType !== 'all'
  const onlineCount = devices.filter((d) => d.status === 'online').length
  const closeForm = () => {
    setShowModal(false)
    setEditDevice(null)
  }

  const renderDevice = (device) => {
    const isOn = isRelayOn(device)
    const hasValue = device.last_value !== null && device.last_value !== undefined
    const technical = [
      device.device_id,
      { ble: 'BLE', mqtt: 'MQTT', relay: 'Rơ-le gắn trong' }[device.protocol] || device.protocol,
      device.mac_address,
      device.mqtt_topic,
    ].filter(Boolean)
    return (
      <li
        key={device.id || device.device_id}
        className="grid grid-cols-[minmax(0,1fr)_auto] lg:grid-cols-[minmax(0,1fr)_9rem_13rem_13rem] items-center gap-x-6 gap-y-2 py-3.5"
      >
        <div className="min-w-0">
          <h3 className="font-medium text-zinc-100">{device.name}</h3>
          <p className={`${note} break-words`}>{technical.join(' · ')}</p>
        </div>

        <div className="text-right lg:text-left">
          <StatusBadge status={device.status} />
          <p className={note}>
            {device.last_seen ? formatPoint(new Date(device.last_seen).getTime()) : 'Chưa từng gửi tin'}
          </p>
        </div>

        <div className="flex items-center gap-4 lg:justify-end">
          {device.device_type === 'actuator' && (
            <>
              <span className="text-sm text-zinc-400">{isOn ? 'Đang bật' : 'Đang tắt'}</span>
              <Switch
                name={device.name}
                isOn={isOn}
                isPending={Boolean(togglingDevices[device.device_id])}
                readOnly={isViewer}
                onToggle={() => handleQuickToggle(device)}
              />
            </>
          )}
          {device.device_type === 'sensor' && (
            <>
              {hasValue ? (
                <span
                  className={`text-lg sm:text-2xl font-medium whitespace-nowrap ${device.status === 'online' ? 'text-zinc-100' : 'text-zinc-400'}`}
                  title={device.status === 'online' ? 'Số đo mới nhất' : 'Số đo cuối trước khi mất kết nối'}
                >
                  {Number.isFinite(Number(device.last_value))
                    ? `${Number(device.last_value).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} ${lastValueUnit(device)}`
                    : device.last_value}
                </span>
              ) : (
                <span className="text-sm text-zinc-400">Chưa có số đo</span>
              )}
              <button type="button" onClick={() => handleOpenTelemetry(device)} className={`${btnSecondary} whitespace-nowrap`}>
                Biểu đồ
              </button>
            </>
          )}
        </div>

        {!isViewer && (
          <div className="flex items-center justify-end">
            <button
              type="button"
              onClick={() => setCommandDevice(device)}
              className="px-2.5 min-h-[40px] rounded-lg text-sm text-zinc-400 hover:text-zinc-100 hover:bg-dark-900 whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
            >
              Gửi lệnh
            </button>
            <EditDelete
              name={device.name}
              onEdit={() => openEdit(device)}
              onDelete={relayOf(device.device_id) ? undefined : () => setDeleteDevice(device)}
            />
          </div>
        )}
      </li>
    )
  }

  return (
    <Page>
      {notification && (
        <Toast message={notification.message} type={notification.type} onClose={() => setNotification(null)} />
      )}

      <PageHeader
        title="Thiết bị"
        summary={devices.length > 0 && `${onlineCount}/${devices.length} trực tuyến`}
        readOnly={isViewer}
        onRefresh={loadDevices}
        refreshing={loading}
      >
        {!isViewer && (
          <button type="button" onClick={openAdd} className={btnPrimary}>
            <PlusIcon className="w-5 h-5" />
            Thêm thiết bị
          </button>
        )}
      </PageHeader>

      <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
        <Tabs
          label="Loại thiết bị"
          value={filterType}
          onChange={setFilterType}
          options={[
            { id: 'all', label: 'Tất cả' },
            { id: 'sensor', label: 'Cảm biến' },
            { id: 'actuator', label: 'Rơ-le' },
          ]}
        />
        <input
          type="search"
          aria-label="Tìm thiết bị"
          placeholder="Tìm theo tên hoặc mã"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          className={`${input} sm:!w-64`}
        />
      </div>

      {loading && devices.length === 0 ? (
        <LoadingRows count={6} />
      ) : groups.length === 0 ? (
        <EmptyState
          title={isFiltered ? 'Không tìm thấy thiết bị' : 'Chưa có thiết bị'}
          action={
            isFiltered ? (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('')
                  setFilterType('all')
                }}
                className={btnSecondary}
              >
                Xóa bộ lọc
              </button>
            ) : null
          }
        >
          {isFiltered
            ? 'Không có thiết bị nào khớp với bộ lọc.'
            : 'Bật cảm biến gần gateway để nó hiện ở mục bên dưới, hoặc thêm thiết bị bằng tay.'}
        </EmptyState>
      ) : (
        <div className="space-y-9">
          {groups.map((group) => (
            <section key={group.id}>
              <h2 className={`${heading} mb-2.5`}>{group.title}</h2>
              <ul className={list}>{group.items.map(renderDevice)}</ul>
            </section>
          ))}
        </div>
      )}

      <section className="mt-12">
        <div className="flex items-center justify-between gap-3 mb-1">
          <h2 className={heading}>Cảm biến mới phát hiện</h2>
          <button
            type="button"
            onClick={loadDiscovered}
            disabled={loadingDiscovered}
            className={iconBtn}
            title="Tìm lại cảm biến"
            aria-label="Tìm lại cảm biến"
          >
            <ArrowPathIcon
              className={`w-5 h-5 ${loadingDiscovered ? 'animate-spin motion-reduce:animate-none' : ''}`}
            />
          </button>
        </div>
        {discoveredError && (
          <p role="alert" className="text-sm text-rose-400 mb-2">
            {discoveredError}
          </p>
        )}
        {discoveredToShow.length === 0 ? (
          <p className="text-zinc-400 border-t border-zinc-800 py-4">
            Chưa thấy cảm biến BLE nào chưa được thêm. Bật cảm biến và đặt gần gateway; danh sách tự cập nhật mỗi 20
            giây.
          </p>
        ) : (
          <ul className={list}>
            {discoveredToShow.map((entry) => {
              const mac = normalizeMac(entry.mac_address)
              const has = (v) => v !== null && v !== undefined
              const facts = [
                has(entry.temperature) && `${Number(entry.temperature).toLocaleString('vi-VN')} °C`,
                has(entry.humidity) && `${Number(entry.humidity).toLocaleString('vi-VN')} %`,
                has(entry.rssi) && `sóng ${entry.rssi} dBm`,
                entry.last_seen && `thấy lúc ${formatPoint(new Date(entry.last_seen).getTime())}`,
              ].filter(Boolean)
              return (
                <li key={mac} className="flex items-center justify-between gap-4 py-3.5">
                  <div className="min-w-0">
                    <h3 className="font-medium text-zinc-100">{entry.name || 'Không tên'}</h3>
                    <p className={note}>{[mac, ...facts].join(' · ')}</p>
                  </div>
                  {!isViewer && (
                    <button
                      type="button"
                      onClick={() => handleAddDiscovered(entry)}
                      disabled={addingMac === mac}
                      className={`${btnSecondary} flex-shrink-0`}
                    >
                      {addingMac === mac ? 'Đang thêm…' : 'Thêm'}
                    </button>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </section>

      {showModal && (
        <Modal title={editDevice ? 'Sửa thiết bị' : 'Thêm thiết bị'} onClose={closeForm}>
          <form onSubmit={handleSubmit} className="space-y-4">
            <Field label="Tên hiển thị">
              <input
                name="name"
                type="text"
                placeholder="Cảm biến phòng khách"
                defaultValue={editDevice?.name || ''}
                className={input}
                required
              />
            </Field>
            <Field label="Mã thiết bị" hint={editDevice ? 'Không đổi được sau khi tạo.' : 'Mỗi thiết bị một mã riêng.'}>
              <input
                name="device_id"
                type="text"
                placeholder="temp_sensor_01"
                defaultValue={editDevice?.device_id || ''}
                disabled={!!editDevice}
                className={input}
                required
                spellCheck={false}
              />
            </Field>
            <div className="grid sm:grid-cols-2 gap-4">
              <Field label="Loại">
                <select name="device_type" defaultValue={editDevice?.device_type || 'sensor'} className={input}>
                  <option value="sensor">Cảm biến</option>
                  <option value="actuator">Rơ-le</option>
                </select>
              </Field>
              <Field label="Kết nối">
                <select name="protocol" defaultValue={editDevice?.protocol || 'ble'} className={input}>
                  <option value="ble">Bluetooth (BLE)</option>
                  <option value="mqtt">MQTT</option>
                  {editDevice && !['ble', 'mqtt'].includes(editDevice.protocol) && (
                    <option value={editDevice.protocol}>{editDevice.protocol}</option>
                  )}
                </select>
              </Field>
            </div>
            <Field label="Địa chỉ MAC" hint="Cần có nếu kết nối qua Bluetooth.">
              <input
                name="mac_address"
                type="text"
                placeholder="AA:BB:CC:DD:EE:FF"
                defaultValue={editDevice?.mac_address || ''}
                className={input}
                spellCheck={false}
              />
            </Field>
            <Field label="Chủ đề MQTT" hint="Chỉ dùng khi kết nối qua MQTT.">
              <input
                name="mqtt_topic"
                type="text"
                placeholder="home/living/sensor"
                defaultValue={editDevice?.mqtt_topic || ''}
                className={input}
                spellCheck={false}
              />
            </Field>
            <Field label="Đại lượng đo được" hint="Danh sách dạng JSON; có thể để trống.">
              <input
                name="capabilities"
                type="text"
                placeholder='["temperature", "humidity"]'
                defaultValue={
                  Array.isArray(editDevice?.capabilities)
                    ? JSON.stringify(editDevice.capabilities)
                    : editDevice?.capabilities || ''
                }
                className={input}
                spellCheck={false}
              />
            </Field>
            <ModalActions>
              <button type="button" onClick={closeForm} className={btnSecondary}>
                Hủy
              </button>
              <button type="submit" className={btnPrimary}>
                {editDevice ? 'Lưu thay đổi' : 'Thêm thiết bị'}
              </button>
            </ModalActions>
          </form>
        </Modal>
      )}

      {commandDevice && (
        <Modal title={`Gửi lệnh tới ${commandDevice.name}`} onClose={() => setCommandDevice(null)}>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              handleCommand()
            }}
            className="space-y-4"
          >
            <Field label="Lệnh">
              <input
                type="text"
                placeholder="ON"
                value={commandText}
                onChange={(e) => setCommandText(e.target.value)}
                className={input}
                spellCheck={false}
              />
            </Field>
            <div role="group" aria-label="Lệnh thường dùng" className="flex flex-wrap gap-2">
              {['ON', 'OFF', 'TOGGLE', 'STATUS', 'SET:50'].map((cmd) => (
                <button key={cmd} type="button" onClick={() => setCommandText(cmd)} className={btnSecondary}>
                  {cmd}
                </button>
              ))}
            </div>
            <ModalActions>
              <button type="button" onClick={() => setCommandDevice(null)} className={btnSecondary}>
                Hủy
              </button>
              <button type="submit" disabled={!commandText.trim()} className={btnPrimary}>
                Gửi lệnh
              </button>
            </ModalActions>
          </form>
        </Modal>
      )}

      {telemetryDevice && (
        <Modal title={telemetryDevice.name} onClose={() => setTelemetryDevice(null)} wide>
          <div className="space-y-8">
            {(telemetrySeries.temp.length > 0 || telemetrySeries.hum.length === 0) && (
              <TelemetryChart
                data={telemetrySeries.temp}
                title="Nhiệt độ"
                unit="°C"
                color="var(--temp)"
                loading={loadingTelemetry}
              />
            )}
            {!loadingTelemetry && telemetrySeries.hum.length > 0 && (
              <TelemetryChart data={telemetrySeries.hum} title="Độ ẩm" unit="%" color="var(--hum)" />
            )}
          </div>
        </Modal>
      )}

      <ConfirmDialog
        isOpen={!!deleteDevice}
        message={`Xóa thiết bị "${deleteDevice?.name}" (${deleteDevice?.device_id})? Các quy tắc và ngưỡng cảnh báo của thiết bị cũng bị xóa. Không thể hoàn tác.`}
        confirmText="Xóa thiết bị"
        onConfirm={handleDelete}
        onCancel={() => setDeleteDevice(null)}
      />
    </Page>
  )
}

export default Devices
