# THUS Evidence Explorer — local inspection

Open /evidence from the Lean Engine or directly. It is intentionally outside the configuration and wallet providers, so the route does not require either provider to initialize. Once loaded, reading a selected receipt and recomputing its digests use only the browser's File and Web Crypto APIs. No selected receipt or certificate bytes are uploaded. The initial site and its JavaScript still have to be trusted; building the reviewed source locally is an alternative.

The verifier uses the existing thus-evidence-v1 encoding, sorted JSON keys and UTF-8 SHA-256, with a 4 MiB input limit, a 1 MiB canonical payload limit and 32-level nesting limit. It rejects malformed shapes before rendering. Tests cross-check its independent implementation against the existing server encoder and Node checker, including Unicode, key ordering, mismatches and invalid inputs. Server receipt format and trading routes are unchanged.

Six separate findings are presented: payload hash, independently supplied digest, embedded source consistency and its recorded digest, reported proof state, historical chain comparisons, and unsigned provenance. An intact receipt can contain incomplete or mismatched chain or certificate evidence. A matching self-contained hash is not an issuer signature, and an external digest is only meaningful if acquired from a trusted independent source. This tool hashes parsed canonical JSON, not raw file bytes.

Certificate source is displayed as inert text and can be saved as certificate.lean. It is never executed by the browser. Review source semantics before running the native THUS CLI in an isolated environment; the proof checker and fresh chain-state verification are separate operations. Do not equate any browser finding with deployed bytecode equivalence or current program security.

Acceptance: new local verification tests plus the full existing Engine regression and Lean checks, browser review for accessible mobile layout, and deployment smoke tests. No production contracts, wallet signing, or liquidity change.
