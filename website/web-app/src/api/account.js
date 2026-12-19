import api from './client'

export const accountAPI = {
  // DELETE with a JSON body: axios needs it under `data`.
  remove: (password) => api.delete('/api/v1/account', { data: { password } }),
}

export default accountAPI
