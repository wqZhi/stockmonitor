import type { ReactNode } from 'react'

interface IconProps {
  size?: number
  children: ReactNode
}

function Icon({ size = 18, children }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  )
}

export function SettingsIcon() {
  return (
    <Icon>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-2.25 2.25-.06-.06A1.7 1.7 0 0 0 15.61 18a1.7 1.7 0 0 0-1.06 1.56V20h-3.1v-.08A1.7 1.7 0 0 0 10.39 18a1.7 1.7 0 0 0-1.88.34l-.06.06-2.25-2.25.06-.06A1.7 1.7 0 0 0 6.6 14.2a1.7 1.7 0 0 0-1.55-1.06H5v-3.1h.08A1.7 1.7 0 0 0 6.6 9a1.7 1.7 0 0 0-.34-1.88L6.2 7.06l2.25-2.25.06.06A1.7 1.7 0 0 0 10.39 5a1.7 1.7 0 0 0 1.06-1.55V3.4h3.1v.08A1.7 1.7 0 0 0 15.61 5a1.7 1.7 0 0 0 1.88-.34l.06-.06 2.25 2.25-.06.06A1.7 1.7 0 0 0 19.4 9a1.7 1.7 0 0 0 1.55 1.06H21v3.1h-.08A1.7 1.7 0 0 0 19.4 15Z" />
    </Icon>
  )
}

export function AlertIcon() {
  return (
    <Icon size={17}>
      <path d="m12 3 9 17H3L12 3Z" />
      <path d="M12 9v4" />
      <path d="M12 17h.01" />
    </Icon>
  )
}

export function CheckIcon() {
  return (
    <Icon size={15}>
      <path d="m5 12 4 4L19 6" />
    </Icon>
  )
}

export function DotIcon() {
  return (
    <Icon size={15}>
      <circle cx="12" cy="12" r="7" />
    </Icon>
  )
}

export function ArrowIcon({ direction }: { direction: 'up' | 'down' }) {
  return (
    <Icon size={14}>
      <path d={direction === 'up' ? 'm12 18 0-12m0 0-5 5m5-5 5 5' : 'm12 6 0 12m0 0-5-5m5 5 5-5'} />
    </Icon>
  )
}

export function CloseIcon() {
  return (
    <Icon>
      <path d="m6 6 12 12M18 6 6 18" />
    </Icon>
  )
}
