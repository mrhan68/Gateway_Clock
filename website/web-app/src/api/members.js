import api from './client'

// Gateway sharing (owner only): list / add viewer by username / remove.
export const membersAPI = {
  list: (gatewayId) => api.get(`/api/v1/gateways/${gatewayId}/members`),
  add: (gatewayId, username) => api.post(`/api/v1/gateways/${gatewayId}/members`, { username }),
  remove: (gatewayId, userId) => api.delete(`/api/v1/gateways/${gatewayId}/members/${userId}`),
}

export default membersAPI
