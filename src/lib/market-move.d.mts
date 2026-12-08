export interface MovementInput { change?: number | null; since?: 'day' | 'launch'; reading?: boolean; partial?: boolean; historyError?: boolean; capEstimated?: boolean; stale?: boolean }
export interface MovementView { label: 'Since launch' | '24 h change' | 'Change'; change: number | null; approximate: boolean; detail: string; unavailable: string }
export function movementView(row: MovementInput): MovementView
