export const MAX_EVIDENCE_FILE: number
type DigestState = 'matches' | 'differs'
export interface LocalEvidenceResult {
  report: {
    ok: boolean; scope: string; sha256: string; integrity: DigestState
    independentlySuppliedDigest: DigestState | 'not-supplied'
    certificate: { consistent: boolean; sha256: string | null; recordedSha256: string | null; state: 'missing' | 'not-pinned' | 'matches-record' | 'differs-from-record' }
    reported: { coin: string; generatedAt: string; proof: string; chain: string; observedAt: string | null }
  }
  declaredDigest: string
  selfMatches: boolean
  issuer: { release: string; toolchain: string; commit: string }
  source: string | null
  rows: { id: string; words: string; want: string; got: string; ok: boolean }[]
}
export function inspectReceiptBytes(bytes: Uint8Array, expected?: string | null, subtle?: SubtleCrypto): Promise<LocalEvidenceResult>
