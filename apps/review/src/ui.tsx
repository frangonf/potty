import {
  useLayoutEffect,
  useRef,
  type ReactNode,
  type ButtonHTMLAttributes,
} from 'react'
import { createPortal } from 'react-dom'

const lines = {
  shell: 'M4 5l7 7-7 7M12 19h8',
  branch:
    'M6 3a3 3 0 1 0 .01 0M18 15a3 3 0 1 0 .01 0M6 9v9m12-3V8a3 3 0 0 0-3-3h-3m2-2-2 2 2 2M3 18a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
  chip: 'M7 5h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM9 9h6v6H9zM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3M19 9h3m-3 6h3',
  run: 'M6 4l13 8-13 8Z',
  stop: 'M5 5h14v14H5Z',
  arrow: 'M4 12h16m-7-7 7 7-7 7',
  reset: 'M4 9a8 8 0 1 1 0 6M4 4v5h5',
  refresh: 'M3 10a9 9 0 0 1 16-4l2 3m0-5v5h-5m5 5a9 9 0 0 1-16 4l-2-3m0 5v-5h5',
  expand: 'M9 4H4v5m11-5h5v5M4 15v5h5m6 0h5v-5',
  external:
    'M14 4h6v6m0-6L10 14m0-9H5a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h13a1 1 0 0 0 1-1v-5',
  close: 'M6 6l12 12M6 18 18 6',
  fork: 'M6 4a2 2 0 1 0 .01 0M18 4a2 2 0 1 0 .01 0M6 8v2q0 3 6 3t6-3V8M12 13v4m0 0a2 2 0 1 0 .01 0',
  compare:
    'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM12 4v16',
  files: 'M5 3h9l5 5v13H5zM14 3v6h5M8 13h8m-8 4h6',
  logs: 'M8 5h12M8 12h12M8 19h12M4 5h.2M4 12h.2M4 19h.2',
  link: 'M8 12h8M9 7H7a5 5 0 0 0 0 10h2m6-10h2a5 5 0 0 1 0 10h-2',
  share: 'M12 16V3m-5 5 5-5 5 5M5 12H3v9h18v-9h-2',
  app: 'M4 4h16v16H4zM4 9h16M8 6.5h.5',
  check: 'M5 12l5 5L20 6',
  down: 'M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4',
  lock: 'M6 10h12a1 1 0 0 1 1 1v9H5v-9a1 1 0 0 1 1-1ZM8 10V7a4 4 0 0 1 8 0v3M12 14v2',
  diff: 'M4 7h6m-3-3v6m6 7h7',
  bolt: 'M13 2 4 14h7l-1 8 10-13h-8Z',
  plus: 'M4 12h16M12 4v16',
}
export type Glyph = keyof typeof lines
export function Icon({ name, size = 17 }: { name: Glyph; size?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      width={size}
      height={size}
      aria-hidden="true"
    >
      <path d={lines[name]} />
    </svg>
  )
}
export function Tool({
  icon,
  label,
  compact = false,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  icon?: Glyph
  label: string
  compact?: boolean
}) {
  return (
    <button type="button" aria-label={label} title={label} {...rest}>
      {icon && <Icon name={icon} />}
      {!compact && <span>{label}</span>}
      {children}
    </button>
  )
}
export function Brand() {
  return (
    <span className="brand">
      <b>
        <Icon name="shell" size={20} />
      </b>
      Potty
    </span>
  )
}
// A change of layout, run, or screen can remove the focused control.
// Recover inside the trusted host without focusing a guest or its shell.
export function restoreReviewFocus() {
  if (
    document.activeElement === document.body &&
    !document.querySelector('dialog[open]')
  )
    document
      .querySelector<HTMLElement>(
        '.viewbar nav [aria-pressed="true"], .launch-main button.start',
      )
      ?.focus()
}

export function useModal() {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => {
      // Allow the browser to restore the opener before React removes the
      // dialog. If that opener disappeared, wait for the new controls.
      el.close()
      queueMicrotask(restoreReviewFocus)
    }
  }, [])
  return dialog
}

export function Modal({
  title,
  children,
  close,
}: {
  title: string
  children: ReactNode
  close: () => void
}) {
  const dialog = useModal()
  // Switching to a phone layout can hide the entire originating pane.
  // Keep the active modal visible and dismissible across that transition.
  return createPortal(
    <dialog
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      aria-label={title}
    >
      <header>
        <h2>{title}</h2>
        <Tool icon="close" label="Close" compact onClick={close} />
      </header>
      {children}
    </dialog>,
    document.body,
  )
}
export function Problem({
  text,
  onClose,
}: {
  text: string
  onClose?: () => void
}) {
  return (
    <div className="problem" role="alert">
      <span>{text}</span>
      {onClose && (
        <Tool icon="close" label="Dismiss" compact onClick={onClose} />
      )}
    </div>
  )
}
