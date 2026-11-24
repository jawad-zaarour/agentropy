// The app's mark, "Particle a": the letter a of agentropy, its ring closed by
// three particles, beside a stem drawn as a cursor. Loose particles become one
// solid line: disorder going down.
//
// It is drawn on a tile of 96 by 96 with one line weight. The ring is a circle
// of radius 15.5 around (48.5, 50.5), open for 80 degrees on the upper left.
// The particles sit on the diagonal through that opening: the nearest on the
// ring itself, each next one about three quarters the size and further out.
// The stem is as tall as the ring.
//
// The same numbers are in `public/favicon.svg` and in the files of `docs/logo`,
// from which the window and installer icons are made. `logo.test.ts` checks
// that they agree. See the Logo section of `docs/design.md`.

export const LOGO = {
  /** The side of the square the mark is drawn on. */
  size: 96,
  /** The width of every line. */
  weight: 9,
  /** The ring of the letter, drawn the long way round its opening. */
  bowl: "M47.15 35.06A15.5 15.5 0 1 1 33.06 49.15",
  /** The particles that close the ring, nearest first: centre x, centre y, radius. */
  particles: [
    [37.54, 39.54, 3.7],
    [30.75, 32.75, 2.8],
    [24.39, 26.39, 2.1],
  ],
  /** The stem: the cursor. It takes the accent. */
  stem: "M64.75 35V66",
} as const;
