// One unpaid run against an outside site, from the two files' bytes to the written bundle. In order: the
// authorisation, its signature and the plan, with nothing sent; the bundle's file; the gate; the preflight;
// the bundle. A refusal before the gate leaves no file. After that, the bundle is always written, however the
// run ends.
//
// It prints nothing. What it gives back is a fixed code and sentence, and the bundle itself, so whatever a
// command prints can come from the bundle. No wallet and no signing code. No command uses it yet.
import { createHash } from 'node:crypto';
import { readSiteAuthorisation, type SiteAuthorisation } from './site-authorisation.js';
import { BUNDLE_SENTENCES, type BundleFacts, buildBundle, createBundleFile, type SiteBundle } from './site-bundle.js';
import { openSite, requestsSent } from './site-gate.js';
import { planRequests } from './site-plan.js';
import { preflightSite } from './site-preflight.js';
import { checkSiteSignature } from './site-signature.js';

export interface SiteRunResult {
  /** 0 only if every route matched and the bundle was written. */
  readonly exitCode: 0 | 2;
  readonly code: string;
  readonly sentence: string;
  /** Null if the run was refused before the gate. */
  readonly bundle: SiteBundle | null;
}
interface Reason {
  readonly code: string;
  readonly sentence: string;
}
const own = (code: keyof typeof BUNDLE_SENTENCES): Reason => ({ code, sentence: BUNDLE_SENTENCES[code] });
const stopped = ({ code, sentence }: Reason, bundle: SiteBundle | null = null): SiteRunResult =>
  Object.freeze({ exitCode: 2, code, sentence, bundle });

/** No paid check: the preflight only. */
const UNPAID = Object.freeze({ checks: [], burst: false });
const isoNow = (): string => new Date().toISOString();

type Found = Pick<BundleFacts, 'proofChecks' | 'routes' | 'requests' | 'outcome'>;

/** The gate and the preflight. */
async function visit(file: Uint8Array, signature: Uint8Array, authorisation: SiteAuthorisation): Promise<Found> {
  const proofPath = authorisation.proof.url === null ? null : new URL(authorisation.proof.url).pathname;
  const paths = [...authorisation.routes.map((r) => r.path), ...(proofPath === null ? [] : [proofPath])];
  const opened = await openSite(file, signature);
  const at = isoNow();
  if (!opened.ok) {
    // Only the proof can have been asked for yet.
    const total = opened.requests ?? 0;
    return {
      proofChecks: opened.step === 'proof' ? [{ at, code: opened.code }] : [],
      routes: [],
      requests: { total, perRoute: paths.map((path) => ({ path, count: path === proofPath ? total : 0 })) },
      outcome: { code: opened.code, sentence: opened.sentence, exitCode: 2 },
    };
  }
  const { target } = opened;
  const preflight = await preflightSite(opened, UNPAID);
  const reason = preflight.ok ? own('as-authorised') : preflight;
  return {
    proofChecks: [{ at, code: 'proof-matched' }],
    routes: preflight.routes,
    requests: {
      total: requestsSent(target),
      perRoute: paths.map((path) => ({ path, count: requestsSent(target, path) })),
    },
    outcome: { code: reason.code, sentence: reason.sentence, exitCode: preflight.ok ? 0 : 2 },
  };
}

/** bundlePath: the full path of a new file. Never throws. */
export async function runSitePreflight(
  authorisationFile: Uint8Array,
  signatureFile: Uint8Array,
  bundlePath: string,
): Promise<SiteRunResult> {
  try {
    const startedAt = isoNow();
    const file = Uint8Array.from(authorisationFile);
    const signature = Uint8Array.from(signatureFile);
    const read = readSiteAuthorisation(file, Math.floor(Date.now() / 1000));
    if (!read.ok) return stopped(read);
    const { authorisation } = read;
    const signed = checkSiteSignature(file, signature, authorisation);
    if (!signed.ok) return stopped(signed);
    const planned = planRequests(authorisation, UNPAID);
    if (!planned.ok) return stopped(planned);
    const made = createBundleFile(bundlePath);
    if (!made.ok) return stopped(made);

    const found = await visit(file, signature, authorisation).catch(
      (): Found => ({
        proofChecks: [],
        routes: [],
        requests: { total: 0, perRoute: [] },
        outcome: { ...own('run-failed'), exitCode: 2 },
      }),
    );
    const authorisationSha256 = createHash('sha256').update(file).digest('hex');
    const bundle = buildBundle({ ...found, authorisation, authorisationSha256, startedAt, endedAt: isoNow() });
    if (!made.file.write(bundle)) return stopped(own('bundle-not-written'), bundle);
    return Object.freeze({ ...bundle.outcome, bundle });
  } catch {
    return stopped(own('run-failed'));
  }
}
