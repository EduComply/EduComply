/**
 * Decorative thumbnail colours for course cards and headers (Figma 319:589, 319:1126). Picked
 * from the course id so a course keeps its colour; carries no meaning and no data.
 */
const THUMBS = ['thumb-amber', 'thumb-violet', 'thumb-green', 'thumb-teal', 'thumb-slate'];

export const thumbFor = (id: string): string =>
  THUMBS[[...id].reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % THUMBS.length]!;
