import axios from 'axios'

// Base URL from localStorage (for GitHub Pages static hosting) or env VITE_API_URL or default Render backend
const DEFAULT_API_URL = 'https://smartclock-backend.onrender.com'

export const getBaseURL = () => {
  const custom = localStorage.getItem('apiBaseUrl')
  const envUrl = import.meta.env.VITE_API_URL
  const rawUrl = (custom && custom.trim()) || (envUrl && envUrl.trim()) || DEFAULT_API_URL
  return rawUrl.replace(/\/+$/, '')
}

// The free hosting tier puts the server to sleep; waking it takes about a minute. Sign-in calls wait that
// long in a single request: a refresh cookie works once, so giving up and asking again could end the session.
const WAKE_TIMEOUT_MS = 90000

const api = axios.create({
  baseURL: getBaseURL(),
  timeout: 10000,
  withCredentials: true,
  headers: {
    'Content-Type': 'application/json',
  },
})

// --- Session state (memory only: never persisted to web storage) ---
let accessToken = null
let currentUser = null
let refreshPromise = null

const setSession = (token, user) => {
  accessToken = token || null
  currentUser = user || null
}
const clearSession = () => setSession(null, null)

// Single-flight refresh: concurrent callers share one POST /auth/refresh.
// Uses a bare axios call so the interceptors below cannot recurse.
export const refreshSession = () => {
  if (!refreshPromise) {
    refreshPromise = axios
      .post(`${getBaseURL()}/auth/refresh`, null, { withCredentials: true, timeout: WAKE_TIMEOUT_MS })
      .then((res) => {
        if (!res.data?.access_token) throw new Error('No access token')
        setSession(res.data.access_token, res.data.user || currentUser)
        return res.data.access_token
      })
      .catch((err) => {
        // Only the server's refusal ends the session; no answer (asleep, offline) does not.
        const refused = err?.response?.status === 401 || err?.response?.status === 403
        if (refused) clearSession()
        if (err && typeof err === 'object') {
          err.refreshFailed = true
          err.sessionRefused = refused
        }
        throw err
      })
      .finally(() => {
        refreshPromise = null
      })
  }
  return refreshPromise
}

// Left behind by old versions; the session no longer lives in localStorage.
localStorage.removeItem('authToken')
localStorage.removeItem('authUser')

// --- Gateway selection ---
// In this simple MVP, one gateway is active. In a multi-user app,
// this would be stored in auth context.
const storedGw = localStorage.getItem('activeGateway')
let activeGateway = storedGw !== null ? storedGw : ''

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
  config.withCredentials = true
  if (accessToken) {
    config.headers.Authorization = `Bearer ${accessToken}`
  }
  return config
})

// --- Response interceptor ---
// Normalize error responses to FSD §8.9 format and redirect to login on 401
const isAuthUrl = (url) => /\/auth\/(login|register|refresh|logout)/.test(url || '')

const normalizeError = (error) => {
  if (error.response) {
    const { data } = error.response
    const errMsg = data?.error?.message || data?.error || error.message || 'Unknown error'
    const errCode = data?.error?.code || 'API_ERROR'
    return { message: errMsg, code: errCode, status: error.response.status }
  }
  if (error.request) {
    return { message: 'Không thể kết nối đến máy chủ — Backend có thể đang tắt hoặc mất mạng', code: 'NETWORK_ERROR', status: 0 }
  }
  return { message: error.message, code: 'UNKNOWN', status: 0 }
}

const goToLogin = () => {
  if (!window.location.hash.includes('/login')) {
    window.location.hash = '#/login'
  }
}

api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const config = error.config
    if (error.response?.status === 401 && config && !config._retried && !isAuthUrl(config.url)) {
      config._retried = true
      try {
        const token = await refreshSession()
        config.headers.Authorization = `Bearer ${token}`
        return await api.request(config)
      } catch (retryErr) {
        // Raw axios error = refresh failed; normalized object = retried request failed.
        const refreshFailed = Boolean(retryErr?.refreshFailed || retryErr?.isAxiosError)
        if (retryErr?.sessionRefused || retryErr?.status === 401) {
          clearSession()
          goToLogin()
        }
        return Promise.reject(refreshFailed ? normalizeError(error) : retryErr)
      }
    }
    return Promise.reject(normalizeError(error))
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
    const clean = Object.fromEntries(
      Object.entries(params).filter(([, v]) => v !== '' && v !== null && v !== undefined)
    )
    const qs = new URLSearchParams(clean).toString()
    return api.get(`/api/v1/gateways/${gatewayId}/devices/${deviceId}/telemetry${qs ? `?${qs}` : ''}`)
  },
}

// --- Health check ---
export const healthCheck = () => api.get('/health')

// ─── Authentication API ───
export const authAPI = {
  login: async (username, password) => {
    const res = await api.post('/auth/login', { username, password }, { timeout: WAKE_TIMEOUT_MS })
    setSession(res.data?.access_token, res.data?.user)
    return res.data
  },
  register: async (username, password, email, consent) => {
    const res = await api.post(
      '/auth/register',
      { username, password, email, consent: consent === true },
      { timeout: WAKE_TIMEOUT_MS },
    )
    setSession(res.data?.access_token, res.data?.user)
    return res.data
  },
  me: async () => {
    const res = await api.get('/auth/me')
    return res.data
  },
  // Silent session restore from the httpOnly refresh cookie. Resolves 'ok', 'refused' (sign in
  // again) or 'unreachable' (no usable answer: the session may still be valid).
  restore: async () => {
    if (accessToken) return 'ok'
    try {
      await refreshSession()
      return 'ok'
    } catch (err) {
      return err?.sessionRefused ? 'refused' : 'unreachable'
    }
  },
  logout: async () => {
    try {
      await api.post('/auth/logout')
    } catch {
      // Clear local state even if the server call fails.
    } finally {
      clearSession()
    }
  },
  isAuthenticated: () => Boolean(accessToken),
  getUser: () => currentUser,
}

export default api
