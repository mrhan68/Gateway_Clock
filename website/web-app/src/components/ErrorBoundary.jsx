import React from 'react'
import { btnPrimary } from './styles'

class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props)
    this.state = { hasError: false, error: null }
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error }
  }

  componentDidCatch(error, info) {
    console.error('Error boundary caught:', error, info)
  }

  render() {
    if (this.state.hasError) {
      return (
        <div role="alert" className="min-h-screen flex items-center justify-center p-6 bg-dark-950">
          <div className="max-w-md">
            <h1 className="text-2xl font-semibold text-zinc-100">Trang gặp lỗi</h1>
            <p className="mt-2 text-zinc-400 break-words">
              {this.state.error?.message || 'Không hiển thị được trang này.'}
            </p>
            <button type="button" onClick={() => window.location.reload()} className={`${btnPrimary} mt-5`}>
              Tải lại trang
            </button>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}

export default ErrorBoundary
