// For tests only: markers planted everywhere a secret or a private detail could come from, and replies and
// terms that carry them. canary.ts looks for them afterwards.

export const ADDRESS = '8.8.4.231';
export const MARKERS = {
  id: 'zq-id-marker-01',
  tester: 'zqTesterMarker',
  signerName: 'zqNameMarker',
  signerRole: 'zqRoleMarker',
  signerOrganisation: 'zqOrganisationMarker',
  cookie: 'zqCookieMarker',
  loginHeader: 'zqLoginMarker',
  redirect: 'zqRedirectMarker',
  otherHeader: 'zqHeaderMarker',
  body: 'zqBodyMarker',
  termsField: 'zqTermsMarker',
  dnsRecord: 'zqRecordMarker',
  errorText: 'zqErrorMarker',
  environment: 'zqEnvironmentMarker',
  filePath: 'zqPathMarker',
  address: ADDRESS,
};
export const SIGNED = {
  id: MARKERS.id,
  tester: MARKERS.tester,
  signerNames: { name: MARKERS.signerName, role: MARKERS.signerRole, organisation: MARKERS.signerOrganisation },
};
/** On every reply, good or bad. */
export const HEADERS = {
  'set-cookie': `s=${MARKERS.cookie}`,
  'www-authenticate': `Basic realm="${MARKERS.loginHeader}"`,
  location: `https://other.example.com/${MARKERS.redirect}`,
  server: MARKERS.otherHeader,
  'payment-response': MARKERS.otherHeader,
};
export const BODY = `<p>${MARKERS.body}</p>`;
export const boom = () => Promise.reject(new Error(`${MARKERS.errorText} ${ADDRESS}`));

export const OPTION = {
  scheme: 'exact',
  network: 'eip155:84532',
  asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
  amount: '10000',
  payTo: `0x${'1'.repeat(40)}`,
  maxTimeoutSeconds: 60,
  note: MARKERS.termsField,
  extra: { name: 'USDC', version: '2', note: MARKERS.termsField },
};
export type Json = Readonly<Record<string, unknown>>;
/** A PAYMENT-REQUIRED value with one option, changed as given. */
export const required = (change: Json = {}, more: Json = {}) =>
  Buffer.from(
    JSON.stringify({
      x402Version: 2,
      error: MARKERS.termsField,
      resource: { description: MARKERS.termsField },
      accepts: [{ ...OPTION, ...change }],
      ...more,
    }),
  ).toString('base64');

/** The start of the signature and of the public key in these files, to be looked for like the markers. */
export function keyMarkers(files: { file: Uint8Array; signature: Uint8Array }): Record<string, string> {
  const signature = new TextDecoder().decode(files.signature).trim();
  const publicKey = /"publicKey": "([^"]+)"/.exec(new TextDecoder().decode(files.file))?.[1] ?? 'no-key-in-file';
  return { signature: signature.slice(0, 40), publicKey: publicKey.slice(0, 40) };
}
