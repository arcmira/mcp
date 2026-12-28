export const ENTITY_ID = /^ent_\d+$/;
export const CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;
export const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
export const DATE_BOUND = /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2}))?$/;

/** Extracts an 11-character YouTube video id from an id or URL, or returns null when invalid. */
export function parseVideoId(input: string): string | null {
  if (VIDEO_ID.test(input)) return input;
  try {
    const url = new URL(input);
    const v = url.searchParams.get('v');
    if (v && VIDEO_ID.test(v)) return v;
    const segments = url.pathname.split('/');
    for (let i = segments.length - 1; i >= 0; i--) {
      const seg = segments[i]!;
      if (seg.length > 0) return VIDEO_ID.test(seg) ? seg : null;
    }
  } catch {
    // Not a URL.
  }
  return null;
}
