// Checks the signature on a seller's authorisation file. Verify only: no private key is ever read, made or
// used here, and there is no file, network, clock or environment. It uses Node's own Ed25519 verify.
// Nothing in the runner uses it yet, and nothing may be sent on this alone: a signature shows that the
// holder of a key signed these bytes, not who they are. The ownership proof, a later step, ties the key to
// the site.
//
// The signature file is one line: the 64-byte signature as standard base64 (88 characters, canonical
// spelling) and a newline. Nothing else. The signature covers the authorisation file's exact bytes.
//
// The key comes only from signer.publicKey in those bytes. They are read again here, and what they say must
// be the authorisation the caller already checked, so a signature on one file can never vouch for another.
// A refusal is a fixed code and sentence, and never repeats anything from either file.
import { createPublicKey, verify } from 'node:crypto';
import { readSiteAuthorisation, type SiteAuthorisation } from './site-authorisation.js';

/** A good signature file is 89 bytes. */
export const MAX_SIGNATURE_FILE_BYTES = 128;
const SIGNATURE_LINE = /^[A-Za-z0-9+/]{85}[AQgw]==\n$/;

export const SIGNATURE_SENTENCES = Object.freeze({
  'signature-missing': 'No signature file was given, so nothing was sent.',
  'signature-too-large': 'The signature file is larger than 128 bytes.',
  'signature-not-readable': 'The signature file is not plain text.',
  'signature-form': 'The signature file must be one line holding one Ed25519 signature.',
  'signature-mismatch': 'The signature does not match this authorisation file.',
});
export type SignatureCode = keyof typeof SIGNATURE_SENTENCES;
export interface SignatureRefusal {
  readonly ok: false;
  readonly code: SignatureCode;
  readonly sentence: string;
}

const no = (code: SignatureCode): SignatureRefusal =>
  Object.freeze({ ok: false, code, sentence: SIGNATURE_SENTENCES[code] });

/** The 64 signature bytes from the file's contents, or the refusal. */
function signatureOf(contents: unknown): Uint8Array | SignatureCode {
  if (contents === undefined || contents === null) return 'signature-missing';
  if (typeof contents !== 'string' && !(contents instanceof Uint8Array)) return 'signature-not-readable';
  if (contents.length === 0) return 'signature-missing';
  // A character is at least one byte, so this holds for text as well.
  if (contents.length > MAX_SIGNATURE_FILE_BYTES) return 'signature-too-large';
  let text: string;
  try {
    text =
      typeof contents === 'string'
        ? contents
        : new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(contents);
  } catch {
    return 'signature-not-readable';
  }
  return SIGNATURE_LINE.test(text) ? Buffer.from(text, 'base64') : 'signature-form';
}

/**
 * file: the authorisation file's exact bytes. signatureFile: the signature file's bytes or text.
 * authorisation: what readSiteAuthorisation gave for that same file. Never throws.
 */
export function checkSiteSignature(
  file: unknown,
  signatureFile: unknown,
  authorisation: SiteAuthorisation,
): { readonly ok: true } | SignatureRefusal {
  try {
    const signature = signatureOf(signatureFile);
    if (typeof signature === 'string') return no(signature);
    if (!(file instanceof Uint8Array)) return no('signature-mismatch');
    // One copy for both steps, so the bytes read are the bytes verified.
    const bytes = Uint8Array.from(file);
    // Read as at its own start time: whether it has expired was the caller's check, with the real time.
    const again = readSiteAuthorisation(bytes, authorisation?.starts);
    if (!again.ok || JSON.stringify(again.authorisation) !== JSON.stringify(authorisation)) {
      return no('signature-mismatch');
    }
    const x = Buffer.from(again.authorisation.publicKey, 'base64').toString('base64url');
    const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x }, format: 'jwk' });
    return verify(null, bytes, key, signature) ? Object.freeze({ ok: true }) : no('signature-mismatch');
  } catch {
    // A key that is not a point on the curve, or an input that throws when read.
    return no('signature-mismatch');
  }
}
