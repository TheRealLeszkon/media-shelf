import type { ReactNode } from 'react'
import { SECTIONS, useApp, type Section } from '../state/app'
import { IconActivity, IconConvert, IconHistory, IconLibrary, IconOffline, IconPaste, IconSearch, IconSettings } from './Icons'

const ICONS: Record<Section, () => ReactNode> = {
  search: IconSearch,
  paste: IconPaste,
  convert: IconConvert,
  activity: IconActivity,
  library: IconLibrary,
  history: IconHistory,
  settings: IconSettings
}

export function Sidebar({ onNavigateIntent }: { onNavigateIntent?(section: Section): void }) {
  const { section, navigate, connectivity } = useApp()
  return (
    <nav className="sidebar" aria-label="Sections">
      <div className="sidebar__drag" aria-hidden="true" />
      <ul className="sidebar__list">
        {SECTIONS.map(({ id, label }) => {
          const Icon = ICONS[id]
          return (
            <li key={id}>
              <button
                type="button"
                className={`nav-item${section === id ? ' nav-item--active' : ''}`}
                aria-current={section === id ? 'page' : undefined}
                onClick={() => navigate(id)}
                onPointerEnter={() => onNavigateIntent?.(id)}
                onFocus={() => onNavigateIntent?.(id)}
              >
                <span className="nav-item__icon">
                  <Icon />
                </span>
                {label}
              </button>
            </li>
          )
        })}
      </ul>
      <div className="sidebar__footer">
        {connectivity === 'offline' && (
          <div className="offline-indicator" role="status" data-testid="offline-indicator">
            <IconOffline />
            Offline
          </div>
        )}
      </div>
    </nav>
  )
}
