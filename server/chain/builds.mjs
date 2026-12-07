// The builds of the programs THUS's chain tests were written against, and how a build is told from another.
//
// A THUS coin lives in two programs of Meteora's (the Dynamic Bonding Curve, then the DAMM v2 pool it graduates into) and its name and
// picture in Metaplex's. None of them is THUS's, and whoever holds a program's upgrade authority can replace it. What THUS proves is the
// rule and the numbers it writes; that a program follows them is tested, against one build at a time. This file names those builds, so
// that the server can say whether the build on chain is one the tests have run against (server/chain/watch.mjs).
//
// The pinned builds are the ones Meteora's own launch toolkit ships for its tests (scripts/chain-fixture.mjs fetches them). They are not
// dumps of mainnet, and nothing here claims they are the builds on mainnet: the watch finds that out, and the nightly tests
// (scripts/nightly.mjs) run against what mainnet holds that night.
import { createHash } from 'node:crypto';

export const DBC_PROGRAM = 'dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN';
export const DAMM_V2_PROGRAM = 'cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG';
export const METAPLEX_PROGRAM = 'metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s';

/** Where the pinned builds come from. */
export const SOURCE = { repo: 'https://github.com/MeteoraAg/meteora-invent', commit: 'bdc994c3f9e91253a419fd27e6d9f95d77aaba7c', path: 'studio/src/tests/artifacts' };

/** One entry a program. `sha256` is of the file as the toolkit ships it; `exec` is of its code as a chain holds it (see execOf). */
export const BUILDS = [
  { program: DBC_PROGRAM, id: 'curve', name: "Meteora's Dynamic Bonding Curve", does: 'A coin trades here until it graduates.', file: 'dynamic_bonding_curve.so',
    sha256: '85f43457764052cb243060c3c6eed131861cf89419b121a2ea5a6f6009b52c7e', exec: '772a848c416bbc45e2dd9f13b9a90635eff1df313197db4b17067923f4675d90', bytes: 1694641 },
  { program: DAMM_V2_PROGRAM, id: 'pool', name: "Meteora's DAMM v2", does: 'A graduated coin trades here, and its liquidity is locked here.', file: 'cp_amm.so',
    sha256: '586ed1f98c38db6cc4f3f03382575a2ae82671c0532a29aeddd8aa77c56924c9', exec: '3937aeb36a940ae66d6fe99ebfd58873e22f9820b3274f3b1f88845bfca9b3fd', bytes: 1429433 },
  { program: METAPLEX_PROGRAM, id: 'metadata', name: "Metaplex's Token Metadata", does: "It holds a coin's name and the link to its picture.", file: 'metaplex.so',
    sha256: '5317d2209950836825b274f337dce6b9e027a5e8d122b3f89b64aa621caeacef', exec: '36ecc433205bea8faeceef3a5686b5bdde02952ec93df87a6dd19cb648434807', bytes: 667081 },
];

/** A program's code, as one number. A chain keeps a program in an account that is as large as its owner asked for, with zeros after the
 *  code, so two copies of one build can differ in how many zeros follow. The zeros at the end are left out, and what is left is hashed:
 *  `exec` is the SHA-256 of the code without them, `bytes` how long that is. Two builds are the same build when both agree. */
export function execOf(code) {
  const b = Buffer.isBuffer(code) ? code : Buffer.from(code); let n = b.length; while (n > 0 && b[n - 1] === 0) n--;
  return { exec: createHash('sha256').update(b.subarray(0, n)).digest('hex'), bytes: n };
}

/* ------------------------------------------------------------ a program, as a chain holds it */
export const LOADER_UPGRADEABLE = 'BPFLoaderUpgradeab1e11111111111111111111111';
export const LOADER_FINAL = 'BPFLoader2111111111111111111111111111111111';
/** The upgradeable loader keeps a program in two accounts. The program's own account is 36 bytes: the number 2, then the address of the
 *  account that holds the code. That one starts with 45 bytes (the number 3, the slot of the last deployment, whether anyone may still
 *  upgrade it and who), and the code follows. */
export const PROGRAM_DATA_HEAD = 45;

/** The 32 bytes of the address a program's own account points at, or null when the account is not one of the upgradeable loader's. */
export function programDataOf(data) {
  const b = Buffer.from(data ?? []); if (b.length < 36 || b.readUInt32LE(0) !== 2) return null;
  return b.subarray(4, 36);
}

/** The head of the account that holds the code: { slot, authority } with `authority` 32 bytes or null (nobody can upgrade it), or null
 *  when these are not the first bytes of such an account. */
export function programDataHead(data) {
  const b = Buffer.from(data ?? []); if (b.length < PROGRAM_DATA_HEAD || b.readUInt32LE(0) !== 3) return null;
  const slot = Number(b.readBigUInt64LE(4)); const has = b[12];
  if (has !== 0 && has !== 1) return null;
  return { slot, authority: has === 1 ? Buffer.from(b.subarray(13, 45)) : null };
}
