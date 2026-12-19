import { useEffect, useState } from 'react'
import { getActiveGateway, gatewaysAPI } from '../api/client'

// Role of the signed-in user on the active gateway: 'owner' | 'viewer' | null (unknown yet).
// The backend enforces it (403 for viewers); the UI only hides/disables write controls.
export default function useGatewayRole() {
  const gatewayId = getActiveGateway()
  const [state, setState] = useState({ gatewayId: null, role: null })

  useEffect(() => {
    if (!gatewayId) return undefined
    let cancelled = false
    gatewaysAPI
      .get(gatewayId)
      .then((res) => {
        if (!cancelled) setState({ gatewayId, role: res.data?.role || null })
      })
      .catch(() => {
        if (!cancelled) setState({ gatewayId, role: null })
      })
    return () => {
      cancelled = true
    }
  }, [gatewayId])

  const role = state.gatewayId === gatewayId ? state.role : null
  return { role, isViewer: role === 'viewer', isOwner: role === 'owner' }
}
