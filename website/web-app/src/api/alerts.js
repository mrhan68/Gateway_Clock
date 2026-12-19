import api from './client'

const qs = (params = {}) => {
  const s = new URLSearchParams(
    Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== ''),
  ).toString()
  return s ? `?${s}` : ''
}

// A list response is a JSON array or an object with an `alerts` array.
export const toList = (data) => (Array.isArray(data) ? data : Array.isArray(data?.alerts) ? data.alerts : [])

export const alertsAPI = {
  listAll: (params) => api.get(`/api/v1/alerts${qs(params)}`),
  listForGateway: (gatewayId, params) => api.get(`/api/v1/gateways/${gatewayId}/alerts${qs(params)}`),
}

export const alertRulesAPI = {
  list: (gatewayId) => api.get(`/api/v1/gateways/${gatewayId}/alert-rules`),
  create: (gatewayId, payload) => api.post(`/api/v1/gateways/${gatewayId}/alert-rules`, payload),
  update: (gatewayId, id, payload) => api.put(`/api/v1/gateways/${gatewayId}/alert-rules/${id}`, payload),
  delete: (gatewayId, id) => api.delete(`/api/v1/gateways/${gatewayId}/alert-rules/${id}`),
}
