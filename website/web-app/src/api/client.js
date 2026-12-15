import axios from 'axios'

// Base URL from localStorage (for GitHub Pages static hosting) or env VITE_API_URL or default Render backend
const DEFAULT_API_URL = 'https://smartclock-backend.onrender.com'

export const getBaseURL = () => {
  const custom = localStorage.getItem('apiBaseUrl')
  const envUrl = import.meta.env.VITE_API_URL
  const rawUrl = (custom && custom.trim()) || (envUrl && envUrl.trim()) || DEFAULT_API_URL
  return rawUrl.replace(/\/+$/, '')
}

const api = axios.create({
  baseURL: getBaseURL(),
  timeout: 10000,
  headers: {
    'Content-Type': 'application/json',
  },
})

// --- Gateway selection ---
// In this simple MVP, one gateway is active. In a multi-user app,
// this would be stored in auth context.
const storedGw = localStorage.getItem('activeGateway')
let activeGateway = storedGw !== null ? storedGw : (localStorage.getItem('authToken') ? '' : 'gw_smartclock_01')

export const setActiveGateway = (id) => {
  activeGateway = id || ''
  localStorage.setItem('activeGateway', activeGateway)
}

export const getActiveGateway = () => activeGateway

// --- Request interceptor ---
// Attach JWT if present and dynamically apply active API URL
api.interceptors.request.use((config) => {
  const customBase = getBaseURL()
  if (customBase) {
    config.baseURL = customBase
  }
  const token = localStorage.getItem('authToken')
  if (token) {
    config.headers.Authorization = `Bearer ${token}`
  }
  return config
})

// --- Response interceptor ---
// Normalize error responses to FSD §8.9 format and redirect to login on 401
api.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response) {
      if (error.response.status === 401) {
        const isAuthEndpoint = error.config?.url?.includes('/auth/login') || error.config?.url?.includes('/auth/register')
        if (!isAuthEndpoint) {
          localStorage.removeItem('authToken')
          localStorage.removeItem('authUser')
          if (!window.location.hash.includes('/login')) {
            window.location.hash = '#/login'
          }
        }
      }
      const { data } = error.response
      const errMsg = data?.error?.message || data?.error || error.message || 'Unknown error'
      const errCode = data?.error?.code || 'API_ERROR'
      return Promise.reject({ message: errMsg, code: errCode, status: error.response.status })
    } else if (error.request) {
      return Promise.reject({ message: 'Không thể kết nối đến máy chủ — Backend có thể đang tắt hoặc mất mạng', code: 'NETWORK_ERROR', status: 0 })
    }
    return Promise.reject({ message: error.message, code: 'UNKNOWN', status: 0 })
  },
)

// ─── Gateway API ───
export const gatewaysAPI = {
  list: () => api.get('/api/v1/gateways'),
  get: (id) => api.get(`/api/v1/gateways/${id}`),
  create: (payload) => api.post('/api/v1/gateways', payload),
  claim: (payload) => api.post('/api/v1/gateways/claim', payload),
  unclaim: (gwId) => api.post(`/api/v1/gateways/${gwId}/unclaim`),
  update: (id, payload) => api.put(`/api/v1/gateways/${id}`, payload),
}

// ─── Device API ───
export const devicesAPI = {
  list: (gatewayId) => api.get(`/api/v1/gateways/${gatewayId}/devices`),
  create: (gatewayId, payload) => api.post(`/api/v1/gateways/${gatewayId}/devices`, payload),
  update: (gatewayId, deviceId, payload) => api.put(`/api/v1/gateways/${gatewayId}/devices/${deviceId}`, payload),
  delete: (gatewayId, deviceId) => api.delete(`/api/v1/gateways/${gatewayId}/devices/${deviceId}`),
  listDiscovered: (gatewayId) => api.get(`/api/v1/gateways/${gatewayId}/devices/discovered`),
  sendCommand: (gatewayId, deviceId, command) =>
    api.post(`/api/v1/gateways/${gatewayId}/devices/${deviceId}/command`, { command }),
}

// ─── Schedule API ───
export const schedulesAPI = {
  list: (gatewayId, params = {}) => {
    const qs = new URLSearchParams(params).toString()
    return api.get(`/api/v1/gateways/${gatewayId}/schedules${qs ? `?${qs}` : ''}`)
  },
  create: (gatewayId, payload) => api.post(`/api/v1/gateways/${gatewayId}/schedules`, payload),
  update: (gatewayId, id, payload) => api.put(`/api/v1/gateways/${gatewayId}/schedules/${id}`, payload),
  delete: (gatewayId, id) => api.delete(`/api/v1/gateways/${gatewayId}/schedules/${id}`),
  toggle: (gatewayId, id, enabled) => api.patch(`/api/v1/gateways/${gatewayId}/schedules/${id}/toggle`, { enabled }),
}

// ─── Rules API ───
export const rulesAPI = {
  list: (gatewayId) => api.get(`/api/v1/gateways/${gatewayId}/rules`),
  create: (gatewayId, payload) => api.post(`/api/v1/gateways/${gatewayId}/rules`, payload),
  update: (gatewayId, id, payload) => api.put(`/api/v1/gateways/${gatewayId}/rules/${id}`, payload),
  delete: (gatewayId, id) => api.delete(`/api/v1/gateways/${gatewayId}/rules/${id}`),
}

// ─── Events API ───
export const eventsAPI = {
  list: (gatewayId, params = {}) => {
    const qs = new URLSearchParams(params).toString()
    return api.get(`/api/v1/gateways/${gatewayId}/events${qs ? `?${qs}` : ''}`)
  },
}

// ─── Telemetry API ───
export const telemetryAPI = {
  list: (gatewayId, deviceId, params = {}) => {
    const qs = new URLSearchParams(params).toString()
    return api.get(`/api/v1/gateways/${gatewayId}/devices/${deviceId}/telemetry${qs ? `?${qs}` : ''}`)
  },
}

// --- Health check ---
export const healthCheck = () => api.get('/health')

// ─── Authentication API ───
export const authAPI = {
  login: async (username, password) => {
    const res = await api.post('/auth/login', { username, password })
    if (res.data?.access_token) {
      localStorage.setItem('authToken', res.data.access_token)
      if (res.data.user) {
        localStorage.setItem('authUser', JSON.stringify(res.data.user))
      }
    }
    return res.data
  },
  register: async (username, password, email) => {
    const res = await api.post('/auth/register', { username, password, email })
    if (res.data?.access_token) {
      localStorage.setItem('authToken', res.data.access_token)
      if (res.data.user) {
        localStorage.setItem('authUser', JSON.stringify(res.data.user))
      }
    }
    return res.data
  },
  me: async () => {
    const res = await api.get('/auth/me')
    return res.data
  },
  logout: () => {
    localStorage.removeItem('authToken')
    localStorage.removeItem('authUser')
  },
  isAuthenticated: () => {
    return Boolean(localStorage.getItem('authToken'))
  },
  getUser: () => {
    try {
      const u = localStorage.getItem('authUser')
      return u ? JSON.parse(u) : null
    } catch {
      return null
    }
  },
}

export default api
