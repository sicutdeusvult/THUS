export interface Toolchain { name: string; origin: string; release: string; repo: string; page: string; official: string | null }
export function leanVersion(line: string | null | undefined): string
export function toolchainOf(name: string | null | undefined): Toolchain | null
export function officialOf(name: string | null | undefined): { version: string; toolchain: string } | null
export function leanLabel(version: string | null | undefined): string
export function leanName(checked: { lean: string } | null | undefined): string
export function certificateFile(ticker: string | null | undefined): string
export function checkLines(of: { toolchain: string | null | undefined; origin: string; id: string; ticker: string; sha256?: string }): { file: string; save: string; same?: string; check: string } | null
