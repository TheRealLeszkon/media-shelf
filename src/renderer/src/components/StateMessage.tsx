// Centered panel used for every loading, empty, offline and error state so they look consistent.
import type { ReactNode } from 'react'

export interface StateMessageProps {
  title: string
  children?: ReactNode
  actions?: ReactNode
  tone?: 'neutral' | 'warning' | 'error'
  role?: 'status' | 'alert'
  testId?: string
}

export function StateMessage({ title, children, actions, tone = 'neutral', role = 'status', testId }: StateMessageProps) {
  return (
    <div className={`state state--${tone}`} role={role} data-testid={testId}>
      <h2 className="state__title">{title}</h2>
      {children && <div className="state__body">{children}</div>}
      {actions && <div className="state__actions">{actions}</div>}
    </div>
  )
}

export function Loading({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="state state--loading" role="status" aria-live="polite">
      <span className="spinner" aria-hidden="true" />
      <span className="state__body">{label}</span>
    </div>
  )
}

/** Thin banner shown at the top of a section (offline notices, paused history, results of an action). */
export function Banner({ children, tone = 'neutral', actions, testId }: { children: ReactNode; tone?: 'neutral' | 'warning' | 'error' | 'success'; actions?: ReactNode; testId?: string }) {
  return (
    <div className={`banner banner--${tone}`} role={tone === 'error' ? 'alert' : 'status'} data-testid={testId}>
      <div className="banner__text">{children}</div>
      {actions && <div className="banner__actions">{actions}</div>}
    </div>
  )
}
