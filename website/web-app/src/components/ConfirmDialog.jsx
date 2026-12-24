import React from 'react'
import { btnDanger, btnSecondary } from './styles'
import { Modal, ModalActions } from './ui'

/** Asks before a destructive action. */
function ConfirmDialog({ isOpen, message, confirmText = 'Xóa', cancelText = 'Hủy', onConfirm, onCancel }) {
  if (!isOpen) return null

  return (
    <Modal title="Xác nhận" onClose={onCancel}>
      <p className="text-zinc-300 mb-5">{message}</p>
      <ModalActions>
        <button type="button" onClick={onCancel} className={btnSecondary}>
          {cancelText}
        </button>
        <button type="button" onClick={onConfirm} className={btnDanger}>
          {confirmText}
        </button>
      </ModalActions>
    </Modal>
  )
}

export default ConfirmDialog
