// Names of files and folders that this package does not read, on top of core's own list. A name only suggests what is
// inside, so a private value in a file with an ordinary name is not noticed here.

/** Refused wherever they are in a real path, the folders above the chosen one included. */
const ANYWHERE: ReadonlySet<string> = new Set([
  '.env',
  '.ssh',
  '.aws',
  '.gnupg',
  '.docker',
  'keystore',
  'keystores',
  'wallets',
  'secrets',
  'private-keys',
]);
/** Refused only as the chosen folder or inside it, because macOS temp paths begin with a folder named private. */
const AT_OR_INSIDE: ReadonlySet<string> = new Set(['private']);

/** Source code may be about these words, so it stays readable. */
const SOURCE = /\.(?:ts|tsx|js|jsx|mjs|cjs)$/;
const PRIVATE_FILE =
  /wallet|mnemonic|seed[^a-z0-9]*phrase|private[^a-z0-9]*key|credentials|secret|keystore|id_rsa|id_ed25519|\.(?:key|pem|env)\.|\.authorisation\.json$/;

/**
 * A name in plain letters, as some disks take the unusual forms as the same name: a long s is made an s (NFKC), a sharp
 * s is made ss, and invisible characters are taken out.
 */
const plain = (name: string): string =>
  name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
    .replaceAll('\u00df', 'ss');

/**
 * The name as given and its plain form. Both are looked at, because NFKC joins an accent mark to the letter before it,
 * which would hide that letter.
 */
const formsOf = (name: string): string[] => [name.toLowerCase(), plain(name)];
const holdsOneOf = (refused: ReadonlySet<string>, names: readonly string[]): boolean =>
  names.flatMap(formsOf).some((name) => refused.has(name));

/** True if any of these folder names is refused wherever it is. */
export const holdsProtectedFolder = (names: readonly string[]): boolean => holdsOneOf(ANYWHERE, names);

/** True if any of these names, of the chosen folder or of folders inside it, is refused there. */
export const holdsPrivateFolder = (names: readonly string[]): boolean => holdsOneOf(AT_OR_INSIDE, names);

/** True if the name of this file suggests private values, and it is not source code. */
export const isPrivateFile = (name: string): boolean =>
  formsOf(name).some((text) => !SOURCE.test(text) && PRIVATE_FILE.test(text));
