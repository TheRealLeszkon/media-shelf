// Tiny inline icons (no icon font or library, to keep the bundle small).
import type { ReactNode } from 'react'

function Svg({ children, size = 16 }: { children: ReactNode; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {children}
    </svg>
  )
}

export const IconPlay = () => (
  <Svg>
    <path d="M5 3.5v9l7-4.5z" fill="currentColor" />
  </Svg>
)
export const IconPause = () => (
  <Svg>
    <path d="M5 3.5v9M11 3.5v9" strokeWidth="2.2" />
  </Svg>
)
export const IconClose = () => (
  <Svg>
    <path d="M4 4l8 8M12 4l-8 8" />
  </Svg>
)
export const IconExpand = () => (
  <Svg>
    <path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5L9 7M2.5 13.5L7 9" />
  </Svg>
)
export const IconSearch = () => (
  <Svg>
    <circle cx="7" cy="7" r="4.5" />
    <path d="M10.5 10.5l3 3" />
  </Svg>
)
export const IconPaste = () => (
  <Svg>
    <rect x="3.5" y="3" width="9" height="11" rx="1.5" />
    <path d="M6 3V2h4v1M6 7h4M6 10h4" />
  </Svg>
)
export const IconConvert = () => (
  <Svg>
    <path d="M3 5.5h9l-2.5-2.5M13 10.5H4l2.5 2.5" />
  </Svg>
)
export const IconActivity = () => (
  <Svg>
    <path d="M8 2.5v8M4.5 7.5L8 11l3.5-3.5M3 13.5h10" />
  </Svg>
)
export const IconLibrary = () => (
  <Svg>
    <path d="M3 2.5v11M6 2.5v11M9 3l3.5 10" />
  </Svg>
)
export const IconHistory = () => (
  <Svg>
    <circle cx="8" cy="8" r="5.5" />
    <path d="M8 5v3l2 1.5" />
  </Svg>
)
export const IconSettings = () => (
  <Svg>
    <circle cx="8" cy="8" r="2" />
    <path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4" />
  </Svg>
)
export const IconOffline = () => (
  <Svg size={14}>
    <path d="M2 2l12 12M5.5 8.5a4 4 0 0 1 2-1M2.5 5.5A8 8 0 0 1 5 4M8 4a8 8 0 0 1 5.5 1.5M8 12.5h0" />
  </Svg>
)
export const IconFile = () => (
  <Svg>
    <path d="M4 1.5h5l3 3v10H4z M9 1.5v3h3" />
  </Svg>
)
export const IconMusic = () => (
  <Svg>
    <path d="M6 12V3.5l7-1.5V10.5" />
    <circle cx="4.5" cy="12" r="1.5" />
    <circle cx="11.5" cy="10.5" r="1.5" />
  </Svg>
)
export const IconWarning = () => (
  <Svg>
    <path d="M8 2l6.5 11.5h-13zM8 6.5v3M8 11.5h0" />
  </Svg>
)
