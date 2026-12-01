// The wallet folder's path below a home folder, on its own so that a module which only reads a key
// (signer.ts) does not import the module that writes keys (wallet.ts). It reads nothing, writes
// nothing and imports only the brand package.
import { brand } from '@dabsproof/brand';

/** The one network the wallet folder is for; the same value as WALLET_NETWORK in wallet.ts (a test checks this). */
const NETWORK = 'eip155:84532';

/** The folder below the home folder, as parts: the config folder, the product slug, wallets, the network. */
export function walletFolderParts(): string[] {
  return ['.config', brand.slug, 'wallets', NETWORK.replace(':', '-')];
}
