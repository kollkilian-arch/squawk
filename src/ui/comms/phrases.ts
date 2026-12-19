/** Splits a call at its commas, keeping very short pieces ("information Charlie") with their neighbour. */
export function phrases(text: string): string[] {
  const out: string[] = [];
  for (const p of text.split(/,\s*/).map((x) => x.trim()).filter(Boolean)) {
    const prev = out.at(-1);
    if (prev !== undefined && (prev.split(' ').length < 3 || p.split(' ').length < 3)) out[out.length - 1] = `${prev}, ${p}`;
    else out.push(p);
  }
  return out;
}
