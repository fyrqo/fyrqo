/** The place of `fvar`, the table of a variable font, in WOFF2's list of known tables. */
const FVAR = 47
/** WOFF2's `glyf` and `loca`, whose version 3 is the one stored as it is. Of the other tables it is version 0. */
const GLYPHS = [10, 11]

/** Whether a font file (TTF, OTF, WOFF or WOFF2) has axes: one file for several weights or widths. */
export function hasAxes(file: Buffer): boolean {
  // No font: who draws with it says so.
  if (file.length < 48) return false
  const kind = file.toString('latin1', 0, 4)
  if (kind === 'wOF2') return axesInWoff2(file)
  // The list of tables, each entry beginning with the name.
  const [count, start, size] =
    kind === 'wOFF' ? [file.readUInt16BE(12), 44, 20] : [file.readUInt16BE(4), 12, 16]
  for (let i = 0; i < count; i++) {
    const at = start + i * size
    if (file.toString('latin1', at, at + 4) === 'fvar') return true
  }
  return false
}

function axesInWoff2(file: Buffer): boolean {
  let at = 48
  /** Passes a number of one to five bytes, of which all but the last have the high bit. */
  const pass = (): void => {
    while ((file[at++] ?? 0) & 0x80);
  }
  for (let left = file.readUInt16BE(12); left > 0; left--) {
    const flags = file[at++] ?? 0
    const known = flags & 63
    if (known === FVAR) return true
    // 63: its name follows.
    if (known === 63) at += 4
    pass()
    if (flags >> 6 !== (GLYPHS.includes(known) ? 3 : 0)) pass()
  }
  return false
}
