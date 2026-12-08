// For tests only: looks for a planted marker in a text, as it is and in the forms a leak could take.

/** Base64 of the marker at each of its three possible positions, less the characters its neighbours change. */
function base64Forms(marker: string): string[] {
  return [0, 1, 2].flatMap((before) => {
    const encoded = Buffer.from(`${' '.repeat(before)}${marker}`)
      .toString('base64')
      .replace(/=+$/, '');
    const own = encoded.slice(before === 0 ? 0 : before + 1, -1);
    return [own, own.replaceAll('+', '-').replaceAll('/', '_')];
  });
}

export const formsOf = (marker: string): Record<string, string[]> => {
  const hex = Buffer.from(marker).toString('hex');
  return {
    plain: [marker],
    base64: base64Forms(marker),
    hex: [hex],
    url: [encodeURIComponent(marker), hex.replace(/../g, '%$&')],
  };
};

/** The markers found in the text, each with the form it was found in. Letter case counts only for base64. */
export function leaks(text: string, markers: Readonly<Record<string, string>>): string[] {
  const lower = text.toLowerCase();
  return Object.entries(markers).flatMap(([name, marker]) =>
    Object.entries(formsOf(marker)).flatMap(([form, texts]) => {
      const found =
        form === 'base64' ? texts.some((t) => text.includes(t)) : texts.some((t) => lower.includes(t.toLowerCase()));
      return found ? [`${name} as ${form}`] : [];
    }),
  );
}
