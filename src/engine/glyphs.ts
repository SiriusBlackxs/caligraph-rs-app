import { boundingBox } from './geometry';
import { classifyWithLocalNn, getNnClassProb, NN_CHAR_INDICES } from './localRecognizer';
import type { GlyphRole, StrokePoint } from './types';

interface GlyphPoint {
  x: number;
  y: number;
  p?: number;
}

interface GlyphDefinition {
  advance: number;
  role: GlyphRole;
  strokes: GlyphPoint[][];
  multiStrokes?: GlyphPoint[][];
}

const P = (x: number, y: number, p = 0.65): GlyphPoint => ({ x, y, p });

// Standardized Chancery Italic calligraphic glyph templates.
// Coordinate system: y = 0.0 is baseline, y = -1.0 is x-height, y = -1.55 is ascender/cap, y = +0.48 is descender.
const GLYPH_TABLE: Record<string, GlyphDefinition> = {
  a: {
    advance: 0.78,
    role: 'x_height',
    strokes: [
      [
        P(0.60, -0.84, 0.38),
        P(0.36, -0.99, 0.45),
        P(0.14, -0.80, 0.76),
        P(0.10, -0.34, 0.85),
        P(0.24, -0.02, 0.65),
        P(0.48, -0.06, 0.42),
        P(0.64, -0.52, 0.36),
        P(0.66, -0.94, 0.55),
        P(0.60, -0.42, 0.86),
        P(0.58, -0.05, 0.72),
        P(0.68, 0.00, 0.44),
        P(0.80, -0.14, 0.25),
      ],
    ],
    multiStrokes: [
      [
        P(0.60, -0.84, 0.38),
        P(0.36, -0.99, 0.45),
        P(0.14, -0.80, 0.76),
        P(0.10, -0.34, 0.85),
        P(0.26, 0.00, 0.65),
        P(0.54, -0.12, 0.45),
        P(0.64, -0.62, 0.40),
      ],
      [
        P(0.65, -0.95, 0.62),
        P(0.61, -0.45, 0.86),
        P(0.58, -0.04, 0.72),
        P(0.69, 0.00, 0.45),
        P(0.80, -0.14, 0.25),
      ],
    ],
  },
  b: {
    advance: 0.72,
    role: 'ascender',
    strokes: [
      [
        P(0.20, -1.55, 0.46),
        P(0.22, -1.48, 0.78),
        P(0.16, -0.75, 0.88),
        P(0.12, -0.04, 0.74),
        P(0.22, -0.56, 0.42),
        P(0.44, -0.96, 0.48),
        P(0.64, -0.78, 0.78),
        P(0.60, -0.24, 0.82),
        P(0.38, 0.00, 0.58),
        P(0.14, -0.06, 0.32),
      ],
    ],
    multiStrokes: [
      [P(0.20, -1.55, 0.56), P(0.16, -0.75, 0.88), P(0.12, -0.02, 0.74)],
      [
        P(0.20, -0.58, 0.42),
        P(0.44, -0.96, 0.48),
        P(0.64, -0.78, 0.78),
        P(0.60, -0.24, 0.82),
        P(0.38, 0.00, 0.58),
        P(0.14, -0.06, 0.32),
      ],
    ],
  },
  c: {
    advance: 0.68,
    role: 'x_height',
    strokes: [
      [
        P(0.62, -0.82, 0.42),
        P(0.42, -1.00, 0.48),
        P(0.18, -0.84, 0.78),
        P(0.10, -0.44, 0.88),
        P(0.18, -0.08, 0.72),
        P(0.42, 0.00, 0.52),
        P(0.66, -0.16, 0.30),
      ],
    ],
  },
  d: {
    advance: 0.78,
    role: 'ascender',
    strokes: [
      [
        P(0.62, -0.84, 0.40),
        P(0.36, -0.99, 0.48),
        P(0.12, -0.74, 0.80),
        P(0.12, -0.22, 0.84),
        P(0.32, 0.00, 0.58),
        P(0.58, -0.18, 0.40),
        P(0.72, -1.05, 0.34),
        P(0.76, -1.55, 0.62),
        P(0.66, -0.80, 0.88),
        P(0.60, -0.08, 0.78),
        P(0.70, 0.00, 0.44),
        P(0.82, -0.14, 0.25),
      ],
    ],
    multiStrokes: [
      [
        P(0.62, -0.84, 0.40),
        P(0.36, -0.99, 0.48),
        P(0.12, -0.74, 0.80),
        P(0.12, -0.22, 0.84),
        P(0.34, 0.00, 0.58),
        P(0.60, -0.22, 0.42),
      ],
      [
        P(0.74, -1.55, 0.64),
        P(0.66, -0.78, 0.88),
        P(0.60, -0.08, 0.76),
        P(0.70, 0.00, 0.44),
        P(0.82, -0.14, 0.25),
      ],
    ],
  },
  e: {
    advance: 0.68,
    role: 'x_height',
    strokes: [
      [
        P(0.14, -0.46, 0.34),
        P(0.56, -0.56, 0.42),
        P(0.60, -0.82, 0.50),
        P(0.40, -1.00, 0.48),
        P(0.16, -0.78, 0.82),
        P(0.12, -0.28, 0.86),
        P(0.30, 0.00, 0.62),
        P(0.56, -0.04, 0.44),
        P(0.68, -0.18, 0.28),
      ],
    ],
    multiStrokes: [
      [
        P(0.60, -0.82, 0.48),
        P(0.40, -1.00, 0.50),
        P(0.16, -0.78, 0.82),
        P(0.12, -0.28, 0.86),
        P(0.30, 0.00, 0.62),
        P(0.56, -0.04, 0.44),
        P(0.68, -0.18, 0.28),
      ],
      [P(0.16, -0.50, 0.42), P(0.58, -0.56, 0.48)],
    ],
  },
  f: {
    advance: 0.60,
    role: 'ascender',
    strokes: [
      [
        P(0.66, -1.42, 0.40),
        P(0.50, -1.56, 0.52),
        P(0.34, -1.26, 0.80),
        P(0.24, -0.22, 0.88),
        P(0.14, 0.38, 0.72),
        P(0.04, 0.46, 0.32),
      ],
    ],
    multiStrokes: [
      [
        P(0.66, -1.42, 0.40),
        P(0.50, -1.56, 0.52),
        P(0.34, -1.26, 0.80),
        P(0.24, -0.22, 0.88),
        P(0.14, 0.38, 0.72),
        P(0.04, 0.46, 0.32),
      ],
      [P(0.04, -0.94, 0.54), P(0.68, -0.96, 0.56)],
    ],
  },
  g: {
    advance: 0.74,
    role: 'descender',
    strokes: [
      [
        P(0.62, -0.84, 0.38),
        P(0.36, -0.99, 0.48),
        P(0.14, -0.76, 0.80),
        P(0.12, -0.24, 0.84),
        P(0.34, 0.00, 0.58),
        P(0.60, -0.24, 0.42),
        P(0.66, -0.92, 0.62),
        P(0.58, 0.14, 0.84),
        P(0.42, 0.48, 0.62),
        P(0.16, 0.44, 0.42),
        P(0.20, 0.22, 0.28),
      ],
    ],
  },
  h: {
    advance: 0.74,
    role: 'ascender',
    strokes: [
      [
        P(0.22, -1.55, 0.55),
        P(0.16, -0.78, 0.88),
        P(0.10, -0.02, 0.74),
        P(0.22, -0.58, 0.40),
        P(0.46, -0.96, 0.48),
        P(0.62, -0.74, 0.82),
        P(0.56, -0.06, 0.74),
        P(0.68, 0.00, 0.44),
        P(0.78, -0.14, 0.25),
      ],
    ],
  },
  i: {
    advance: 0.38,
    role: 'x_height',
    strokes: [
      [
        P(0.24, -0.94, 0.56),
        P(0.20, -0.48, 0.86),
        P(0.16, -0.06, 0.72),
        P(0.26, 0.00, 0.42),
        P(0.38, -0.14, 0.26),
      ],
    ],
    multiStrokes: [
      [
        P(0.24, -0.94, 0.56),
        P(0.20, -0.48, 0.86),
        P(0.16, -0.06, 0.72),
        P(0.26, 0.00, 0.42),
        P(0.38, -0.14, 0.26),
      ],
      [P(0.26, -1.34, 0.82), P(0.30, -1.28, 0.82)],
    ],
  },
  j: {
    advance: 0.44,
    role: 'descender',
    strokes: [
      [
        P(0.36, -0.94, 0.60),
        P(0.28, -0.10, 0.86),
        P(0.18, 0.38, 0.72),
        P(0.04, 0.48, 0.38),
      ],
    ],
    multiStrokes: [
      [
        P(0.36, -0.94, 0.60),
        P(0.28, -0.10, 0.86),
        P(0.18, 0.38, 0.72),
        P(0.04, 0.48, 0.38),
      ],
      [P(0.38, -1.34, 0.82), P(0.42, -1.28, 0.82)],
    ],
  },
  k: {
    advance: 0.72,
    role: 'ascender',
    strokes: [
      [
        P(0.22, -1.55, 0.58),
        P(0.14, -0.78, 0.88),
        P(0.10, 0.00, 0.74),
        P(0.18, -0.48, 0.38),
        P(0.56, -0.94, 0.48),
        P(0.24, -0.48, 0.55),
        P(0.54, -0.04, 0.82),
        P(0.72, -0.14, 0.28),
      ],
    ],
    multiStrokes: [
      [P(0.22, -1.55, 0.58), P(0.14, -0.78, 0.88), P(0.10, 0.00, 0.74)],
      [P(0.56, -0.94, 0.50), P(0.20, -0.48, 0.55), P(0.56, -0.02, 0.84), P(0.72, -0.14, 0.28)],
    ],
  },
  l: {
    advance: 0.44,
    role: 'ascender',
    strokes: [
      [
        P(0.34, -1.55, 0.52),
        P(0.24, -0.82, 0.88),
        P(0.16, -0.10, 0.76),
        P(0.26, 0.00, 0.44),
        P(0.42, -0.16, 0.26),
      ],
    ],
  },
  m: {
    advance: 1.12,
    role: 'x_height',
    strokes: [
      [
        P(0.10, -0.92, 0.50),
        P(0.08, -0.02, 0.82),
        P(0.18, -0.72, 0.40),
        P(0.38, -0.98, 0.48),
        P(0.50, -0.74, 0.82),
        P(0.46, -0.02, 0.76),
        P(0.58, -0.72, 0.40),
        P(0.78, -0.98, 0.48),
        P(0.88, -0.74, 0.82),
        P(0.84, -0.06, 0.72),
        P(0.96, 0.00, 0.42),
        P(1.06, -0.14, 0.26),
      ],
    ],
    multiStrokes: [
      [P(0.10, -0.92, 0.54), P(0.08, -0.02, 0.84)],
      [
        P(0.10, -0.60, 0.42),
        P(0.38, -0.98, 0.48),
        P(0.50, -0.74, 0.82),
        P(0.46, -0.02, 0.76),
        P(0.58, -0.72, 0.40),
        P(0.78, -0.98, 0.48),
        P(0.88, -0.74, 0.82),
        P(0.84, -0.06, 0.72),
        P(0.96, 0.00, 0.42),
        P(1.06, -0.14, 0.26),
      ],
    ],
  },
  n: {
    advance: 0.74,
    role: 'x_height',
    strokes: [
      [
        P(0.14, -0.94, 0.52),
        P(0.10, -0.02, 0.84),
        P(0.22, -0.72, 0.40),
        P(0.44, -0.98, 0.48),
        P(0.60, -0.74, 0.82),
        P(0.56, -0.06, 0.72),
        P(0.66, 0.00, 0.42),
        P(0.76, -0.14, 0.26),
      ],
    ],
  },
  o: {
    advance: 0.72,
    role: 'x_height',
    strokes: [
      [
        P(0.52, -0.94, 0.42),
        P(0.26, -0.98, 0.50),
        P(0.10, -0.64, 0.82),
        P(0.14, -0.14, 0.80),
        P(0.36, 0.00, 0.58),
        P(0.60, -0.24, 0.44),
        P(0.64, -0.72, 0.44),
        P(0.48, -0.96, 0.36),
      ],
    ],
  },
  p: {
    advance: 0.74,
    role: 'descender',
    strokes: [
      [
        P(0.20, -0.96, 0.58),
        P(0.12, -0.12, 0.88),
        P(0.06, 0.48, 0.64),
        P(0.18, -0.58, 0.40),
        P(0.44, -0.98, 0.48),
        P(0.64, -0.72, 0.80),
        P(0.58, -0.18, 0.76),
        P(0.34, 0.00, 0.50),
        P(0.16, -0.10, 0.30),
      ],
    ],
    multiStrokes: [
      [P(0.20, -0.96, 0.58), P(0.12, -0.12, 0.88), P(0.06, 0.48, 0.64)],
      [
        P(0.20, -0.66, 0.40),
        P(0.44, -0.98, 0.48),
        P(0.64, -0.72, 0.80),
        P(0.58, -0.18, 0.76),
        P(0.34, 0.00, 0.50),
        P(0.16, -0.10, 0.30),
      ],
    ],
  },
  q: {
    advance: 0.76,
    role: 'descender',
    strokes: [
      [
        P(0.62, -0.84, 0.40),
        P(0.36, -0.99, 0.48),
        P(0.12, -0.72, 0.80),
        P(0.12, -0.20, 0.84),
        P(0.36, 0.00, 0.58),
        P(0.62, -0.28, 0.40),
        P(0.68, -0.94, 0.62),
        P(0.56, 0.48, 0.82),
        P(0.72, 0.34, 0.30),
      ],
    ],
    multiStrokes: [
      [
        P(0.62, -0.84, 0.40),
        P(0.36, -0.99, 0.48),
        P(0.12, -0.72, 0.80),
        P(0.12, -0.20, 0.84),
        P(0.36, 0.00, 0.58),
        P(0.62, -0.28, 0.40),
      ],
      [P(0.68, -0.94, 0.62), P(0.56, 0.48, 0.82), P(0.72, 0.34, 0.30)],
    ],
  },
  r: {
    advance: 0.56,
    role: 'x_height',
    strokes: [
      [
        P(0.18, -0.94, 0.55),
        P(0.12, -0.02, 0.86),
        P(0.20, -0.66, 0.40),
        P(0.38, -0.98, 0.48),
        P(0.56, -0.84, 0.58),
      ],
    ],
  },
  s: {
    advance: 0.64,
    role: 'x_height',
    strokes: [
      [
        P(0.58, -0.86, 0.42),
        P(0.42, -1.00, 0.48),
        P(0.20, -0.90, 0.68),
        P(0.18, -0.68, 0.72),
        P(0.38, -0.50, 0.84),
        P(0.56, -0.28, 0.82),
        P(0.46, -0.04, 0.62),
        P(0.24, 0.00, 0.48),
        P(0.08, -0.16, 0.28),
      ],
    ],
  },
  t: {
    advance: 0.56,
    role: 'ascender',
    strokes: [
      [
        P(0.34, -1.38, 0.58),
        P(0.26, -0.68, 0.86),
        P(0.22, -0.10, 0.74),
        P(0.34, 0.00, 0.44),
        P(0.52, -0.18, 0.30),
        P(0.14, -0.94, 0.40),
        P(0.56, -0.96, 0.46),
      ],
    ],
    multiStrokes: [
      [
        P(0.34, -1.38, 0.58),
        P(0.26, -0.68, 0.86),
        P(0.22, -0.10, 0.74),
        P(0.34, 0.00, 0.44),
        P(0.52, -0.18, 0.30),
      ],
      [P(0.08, -0.94, 0.52), P(0.60, -0.96, 0.56)],
    ],
  },
  u: {
    advance: 0.74,
    role: 'x_height',
    strokes: [
      [
        P(0.18, -0.94, 0.54),
        P(0.12, -0.22, 0.86),
        P(0.28, 0.00, 0.58),
        P(0.52, -0.24, 0.40),
        P(0.62, -0.94, 0.56),
        P(0.56, -0.06, 0.80),
        P(0.66, 0.00, 0.42),
        P(0.76, -0.14, 0.25),
      ],
    ],
  },
  v: {
    advance: 0.68,
    role: 'x_height',
    strokes: [
      [
        P(0.12, -0.94, 0.56),
        P(0.32, -0.02, 0.84),
        P(0.54, -0.58, 0.42),
        P(0.64, -0.94, 0.34),
      ],
    ],
  },
  w: {
    advance: 0.94,
    role: 'x_height',
    strokes: [
      [
        P(0.10, -0.94, 0.56),
        P(0.26, -0.02, 0.84),
        P(0.46, -0.74, 0.42),
        P(0.64, -0.02, 0.84),
        P(0.86, -0.94, 0.36),
      ],
    ],
  },
  x: {
    advance: 0.68,
    role: 'x_height',
    strokes: [
      [
        P(0.14, -0.94, 0.64),
        P(0.38, -0.46, 0.84),
        P(0.62, 0.00, 0.64),
        P(0.40, -0.46, 0.38),
        P(0.64, -0.94, 0.44),
        P(0.12, 0.00, 0.56),
      ],
    ],
    multiStrokes: [
      [P(0.14, -0.94, 0.66), P(0.38, -0.46, 0.86), P(0.62, 0.00, 0.64)],
      [P(0.64, -0.94, 0.44), P(0.38, -0.46, 0.52), P(0.12, 0.00, 0.44)],
    ],
  },
  y: {
    advance: 0.72,
    role: 'descender',
    strokes: [
      [
        P(0.14, -0.94, 0.56),
        P(0.18, -0.14, 0.84),
        P(0.36, 0.00, 0.56),
        P(0.60, -0.34, 0.40),
        P(0.64, -0.94, 0.58),
        P(0.52, 0.16, 0.84),
        P(0.34, 0.48, 0.60),
        P(0.10, 0.40, 0.34),
      ],
    ],
  },
  z: {
    advance: 0.66,
    role: 'x_height',
    strokes: [
      [
        P(0.16, -0.94, 0.54),
        P(0.62, -0.94, 0.62),
        P(0.12, 0.00, 0.80),
        P(0.64, 0.00, 0.56),
      ],
    ],
  },
  A: {
    advance: 0.96,
    role: 'cap',
    strokes: [
      [
        P(0.12, 0.00, 0.42),
        P(0.54, -1.55, 0.52),
        P(0.76, -0.02, 0.88),
        P(0.24, -0.58, 0.45),
        P(0.68, -0.58, 0.45),
      ],
    ],
    multiStrokes: [
      [P(0.12, 0.00, 0.44), P(0.54, -1.55, 0.54), P(0.76, 0.00, 0.88)],
      [P(0.24, -0.58, 0.48), P(0.70, -0.58, 0.48)],
    ],
  },
  B: {
    advance: 0.90,
    role: 'cap',
    strokes: [
      [
        P(0.24, -1.55, 0.64),
        P(0.12, 0.00, 0.88),
        P(0.24, -1.55, 0.42),
        P(0.68, -1.44, 0.62),
        P(0.74, -1.04, 0.78),
        P(0.30, -0.82, 0.54),
        P(0.74, -0.58, 0.82),
        P(0.68, -0.06, 0.78),
        P(0.14, 0.00, 0.48),
      ],
    ],
    multiStrokes: [
      [P(0.24, -1.55, 0.66), P(0.12, 0.00, 0.88)],
      [
        P(0.24, -1.55, 0.44),
        P(0.68, -1.44, 0.64),
        P(0.74, -1.04, 0.78),
        P(0.26, -0.82, 0.54),
        P(0.74, -0.58, 0.82),
        P(0.68, -0.06, 0.78),
        P(0.14, 0.00, 0.48),
      ],
    ],
  },
  C: {
    advance: 0.88,
    role: 'cap',
    strokes: [
      [
        P(0.82, -1.30, 0.44),
        P(0.54, -1.55, 0.52),
        P(0.22, -1.24, 0.84),
        P(0.10, -0.62, 0.90),
        P(0.24, -0.08, 0.74),
        P(0.56, 0.00, 0.52),
        P(0.84, -0.22, 0.30),
      ],
    ],
  },
  D: {
    advance: 0.94,
    role: 'cap',
    strokes: [
      [
        P(0.24, -1.55, 0.68),
        P(0.12, 0.00, 0.88),
        P(0.24, -1.55, 0.42),
        P(0.72, -1.40, 0.66),
        P(0.86, -0.78, 0.86),
        P(0.64, -0.10, 0.74),
        P(0.14, 0.00, 0.44),
      ],
    ],
    multiStrokes: [
      [P(0.24, -1.55, 0.68), P(0.12, 0.00, 0.88)],
      [
        P(0.24, -1.55, 0.44),
        P(0.72, -1.40, 0.68),
        P(0.86, -0.78, 0.86),
        P(0.64, -0.10, 0.74),
        P(0.14, 0.00, 0.46),
      ],
    ],
  },
  E: {
    advance: 0.84,
    role: 'cap',
    strokes: [
      [
        P(0.76, -1.54, 0.50),
        P(0.24, -1.55, 0.58),
        P(0.16, -0.80, 0.86),
        P(0.64, -0.82, 0.48),
        P(0.16, -0.80, 0.62),
        P(0.10, 0.00, 0.84),
        P(0.74, 0.00, 0.50),
      ],
    ],
    multiStrokes: [
      [P(0.24, -1.55, 0.68), P(0.10, 0.00, 0.88)],
      [P(0.24, -1.55, 0.52), P(0.76, -1.54, 0.54)],
      [P(0.16, -0.80, 0.52), P(0.64, -0.82, 0.52)],
      [P(0.10, 0.00, 0.52), P(0.74, 0.00, 0.54)],
    ],
  },
  F: {
    advance: 0.80,
    role: 'cap',
    strokes: [
      [
        P(0.76, -1.54, 0.50),
        P(0.24, -1.55, 0.58),
        P(0.16, -0.80, 0.86),
        P(0.62, -0.82, 0.48),
        P(0.16, -0.80, 0.62),
        P(0.10, 0.00, 0.84),
      ],
    ],
    multiStrokes: [
      [P(0.24, -1.55, 0.68), P(0.10, 0.00, 0.88)],
      [P(0.24, -1.55, 0.52), P(0.76, -1.54, 0.54)],
      [P(0.16, -0.80, 0.52), P(0.62, -0.82, 0.52)],
    ],
  },
  G: {
    advance: 0.92,
    role: 'cap',
    strokes: [
      [
        P(0.80, -1.32, 0.44),
        P(0.52, -1.55, 0.52),
        P(0.20, -1.22, 0.84),
        P(0.10, -0.60, 0.88),
        P(0.26, -0.06, 0.72),
        P(0.62, 0.00, 0.56),
        P(0.76, -0.48, 0.72),
        P(0.48, -0.52, 0.48),
      ],
    ],
  },
  H: {
    advance: 0.94,
    role: 'cap',
    strokes: [
      [
        P(0.24, -1.55, 0.68),
        P(0.12, 0.00, 0.88),
        P(0.18, -0.78, 0.42),
        P(0.72, -0.78, 0.46),
        P(0.80, -1.55, 0.66),
        P(0.68, 0.00, 0.88),
      ],
    ],
    multiStrokes: [
      [P(0.24, -1.55, 0.68), P(0.12, 0.00, 0.88)],
      [P(0.80, -1.55, 0.68), P(0.68, 0.00, 0.88)],
      [P(0.16, -0.78, 0.52), P(0.76, -0.78, 0.54)],
    ],
  },
  I: {
    advance: 0.48,
    role: 'cap',
    strokes: [
      [P(0.32, -1.55, 0.64), P(0.22, -0.78, 0.88), P(0.14, 0.00, 0.72)],
    ],
  },
  J: {
    advance: 0.68,
    role: 'cap',
    strokes: [
      [
        P(0.56, -1.55, 0.64),
        P(0.46, -0.42, 0.88),
        P(0.32, -0.02, 0.68),
        P(0.10, -0.14, 0.36),
      ],
    ],
  },
  K: {
    advance: 0.90,
    role: 'cap',
    strokes: [
      [
        P(0.24, -1.55, 0.66),
        P(0.12, 0.00, 0.88),
        P(0.18, -0.76, 0.40),
        P(0.76, -1.54, 0.48),
        P(0.20, -0.76, 0.56),
        P(0.74, 0.00, 0.86),
      ],
    ],
    multiStrokes: [
      [P(0.24, -1.55, 0.66), P(0.12, 0.00, 0.88)],
      [P(0.76, -1.54, 0.50), P(0.18, -0.76, 0.56), P(0.74, 0.00, 0.86)],
    ],
  },
  L: {
    advance: 0.76,
    role: 'cap',
    strokes: [
      [P(0.26, -1.55, 0.66), P(0.12, -0.02, 0.88), P(0.68, 0.00, 0.54)],
    ],
  },
  M: {
    advance: 1.12,
    role: 'cap',
    strokes: [
      [
        P(0.10, 0.00, 0.46),
        P(0.26, -1.55, 0.58),
        P(0.54, -0.34, 0.86),
        P(0.86, -1.55, 0.44),
        P(0.96, 0.00, 0.88),
      ],
    ],
  },
  N: {
    advance: 0.94,
    role: 'cap',
    strokes: [
      [
        P(0.12, 0.00, 0.44),
        P(0.24, -1.55, 0.56),
        P(0.72, 0.00, 0.88),
        P(0.84, -1.55, 0.46),
      ],
    ],
  },
  O: {
    advance: 0.92,
    role: 'cap',
    strokes: [
      [
        P(0.56, -1.54, 0.44),
        P(0.26, -1.36, 0.74),
        P(0.10, -0.74, 0.88),
        P(0.22, -0.14, 0.78),
        P(0.50, 0.00, 0.56),
        P(0.78, -0.26, 0.44),
        P(0.84, -0.94, 0.44),
        P(0.56, -1.54, 0.36),
      ],
    ],
  },
  P: {
    advance: 0.86,
    role: 'cap',
    strokes: [
      [
        P(0.24, -1.55, 0.66),
        P(0.12, 0.00, 0.88),
        P(0.24, -1.55, 0.42),
        P(0.70, -1.42, 0.64),
        P(0.76, -0.96, 0.80),
        P(0.20, -0.72, 0.50),
      ],
    ],
    multiStrokes: [
      [P(0.24, -1.55, 0.66), P(0.12, 0.00, 0.88)],
      [
        P(0.24, -1.55, 0.44),
        P(0.70, -1.42, 0.64),
        P(0.76, -0.96, 0.80),
        P(0.20, -0.72, 0.52),
      ],
    ],
  },
  Q: {
    advance: 0.94,
    role: 'cap',
    strokes: [
      [
        P(0.56, -1.54, 0.44),
        P(0.24, -1.32, 0.76),
        P(0.10, -0.70, 0.88),
        P(0.24, -0.10, 0.74),
        P(0.54, 0.00, 0.54),
        P(0.80, -0.32, 0.44),
        P(0.82, -1.00, 0.44),
        P(0.56, -1.54, 0.36),
        P(0.54, -0.34, 0.42),
        P(0.86, 0.12, 0.72),
      ],
    ],
    multiStrokes: [
      [
        P(0.56, -1.54, 0.44),
        P(0.24, -1.32, 0.76),
        P(0.10, -0.70, 0.88),
        P(0.24, -0.10, 0.74),
        P(0.54, 0.00, 0.54),
        P(0.80, -0.32, 0.44),
        P(0.82, -1.00, 0.44),
        P(0.56, -1.54, 0.36),
      ],
      [P(0.54, -0.34, 0.56), P(0.86, 0.12, 0.76)],
    ],
  },
  R: {
    advance: 0.88,
    role: 'cap',
    strokes: [
      [
        P(0.24, -1.55, 0.66),
        P(0.12, 0.00, 0.88),
        P(0.24, -1.55, 0.42),
        P(0.68, -1.44, 0.64),
        P(0.74, -1.00, 0.78),
        P(0.20, -0.74, 0.52),
        P(0.74, 0.00, 0.84),
      ],
    ],
    multiStrokes: [
      [P(0.24, -1.55, 0.66), P(0.12, 0.00, 0.88)],
      [
        P(0.24, -1.55, 0.44),
        P(0.68, -1.44, 0.64),
        P(0.74, -1.00, 0.78),
        P(0.20, -0.74, 0.54),
        P(0.74, 0.00, 0.84),
      ],
    ],
  },
  S: {
    advance: 0.84,
    role: 'cap',
    strokes: [
      [
        P(0.78, -1.36, 0.44),
        P(0.54, -1.55, 0.52),
        P(0.24, -1.38, 0.72),
        P(0.22, -1.02, 0.76),
        P(0.52, -0.76, 0.86),
        P(0.76, -0.44, 0.84),
        P(0.62, -0.06, 0.64),
        P(0.30, 0.00, 0.48),
        P(0.08, -0.22, 0.30),
      ],
    ],
  },
  T: {
    advance: 0.86,
    role: 'cap',
    strokes: [
      [
        P(0.14, -1.52, 0.46),
        P(0.80, -1.55, 0.52),
        P(0.48, -1.54, 0.64),
        P(0.36, -0.76, 0.88),
        P(0.28, 0.00, 0.76),
      ],
    ],
    multiStrokes: [
      [P(0.14, -1.52, 0.48), P(0.80, -1.55, 0.52)],
      [P(0.48, -1.54, 0.64), P(0.36, -0.76, 0.88), P(0.28, 0.00, 0.76)],
    ],
  },
  U: {
    advance: 0.90,
    role: 'cap',
    strokes: [
      [
        P(0.22, -1.55, 0.64),
        P(0.12, -0.44, 0.88),
        P(0.34, 0.00, 0.62),
        P(0.64, -0.26, 0.42),
        P(0.80, -1.55, 0.46),
      ],
    ],
  },
  V: {
    advance: 0.86,
    role: 'cap',
    strokes: [
      [P(0.16, -1.55, 0.64), P(0.40, 0.00, 0.88), P(0.82, -1.55, 0.40)],
    ],
  },
  W: {
    advance: 1.12,
    role: 'cap',
    strokes: [
      [
        P(0.12, -1.55, 0.64),
        P(0.30, 0.00, 0.88),
        P(0.56, -1.10, 0.44),
        P(0.76, 0.00, 0.88),
        P(1.04, -1.55, 0.40),
      ],
    ],
  },
  X: {
    advance: 0.88,
    role: 'cap',
    strokes: [
      [
        P(0.18, -1.55, 0.66),
        P(0.72, 0.00, 0.88),
        P(0.45, -0.78, 0.40),
        P(0.80, -1.55, 0.46),
        P(0.12, 0.00, 0.58),
      ],
    ],
    multiStrokes: [
      [P(0.18, -1.55, 0.66), P(0.45, -0.78, 0.88), P(0.72, 0.00, 0.68)],
      [P(0.80, -1.55, 0.46), P(0.45, -0.78, 0.52), P(0.12, 0.00, 0.46)],
    ],
  },
  Y: {
    advance: 0.84,
    role: 'cap',
    strokes: [
      [
        P(0.16, -1.55, 0.62),
        P(0.42, -0.76, 0.82),
        P(0.78, -1.55, 0.42),
        P(0.42, -0.76, 0.68),
        P(0.30, 0.00, 0.86),
      ],
    ],
  },
  Z: {
    advance: 0.84,
    role: 'cap',
    strokes: [
      [
        P(0.18, -1.54, 0.52),
        P(0.78, -1.55, 0.60),
        P(0.10, 0.00, 0.84),
        P(0.76, 0.00, 0.54),
      ],
    ],
  },
  '0': {
    advance: 0.78,
    role: 'cap',
    strokes: [
      [
        P(0.50, -1.54, 0.44),
        P(0.22, -1.26, 0.78),
        P(0.12, -0.62, 0.88),
        P(0.26, -0.06, 0.72),
        P(0.52, 0.00, 0.52),
        P(0.70, -0.34, 0.44),
        P(0.72, -1.04, 0.44),
        P(0.50, -1.54, 0.38),
      ],
    ],
  },
  '1': {
    advance: 0.54,
    role: 'cap',
    strokes: [
      [
        P(0.16, -1.22, 0.44),
        P(0.42, -1.55, 0.62),
        P(0.32, -0.76, 0.88),
        P(0.24, 0.00, 0.78),
      ],
    ],
  },
  '2': {
    advance: 0.76,
    role: 'cap',
    strokes: [
      [
        P(0.18, -1.24, 0.46),
        P(0.44, -1.55, 0.56),
        P(0.68, -1.32, 0.78),
        P(0.58, -0.88, 0.82),
        P(0.12, 0.00, 0.72),
        P(0.72, 0.00, 0.54),
      ],
    ],
  },
  '3': {
    advance: 0.74,
    role: 'cap',
    strokes: [
      [
        P(0.22, -1.36, 0.46),
        P(0.50, -1.55, 0.58),
        P(0.68, -1.22, 0.78),
        P(0.36, -0.84, 0.56),
        P(0.68, -0.44, 0.84),
        P(0.46, 0.00, 0.66),
        P(0.14, -0.14, 0.36),
      ],
    ],
  },
  '4': {
    advance: 0.78,
    role: 'cap',
    strokes: [
      [
        P(0.56, -1.55, 0.54),
        P(0.10, -0.52, 0.70),
        P(0.74, -0.52, 0.54),
        P(0.56, -1.55, 0.68),
        P(0.44, 0.00, 0.88),
      ],
    ],
    multiStrokes: [
      [P(0.48, -1.55, 0.58), P(0.10, -0.52, 0.74), P(0.74, -0.52, 0.54)],
      [P(0.58, -1.12, 0.68), P(0.46, 0.00, 0.88)],
    ],
  },
  '5': {
    advance: 0.76,
    role: 'cap',
    strokes: [
      [
        P(0.68, -1.54, 0.52),
        P(0.28, -1.54, 0.58),
        P(0.20, -0.94, 0.76),
        P(0.52, -0.92, 0.68),
        P(0.68, -0.48, 0.84),
        P(0.46, 0.00, 0.64),
        P(0.14, -0.14, 0.34),
      ],
    ],
  },
  '6': {
    advance: 0.76,
    role: 'cap',
    strokes: [
      [
        P(0.62, -1.52, 0.44),
        P(0.30, -1.26, 0.74),
        P(0.12, -0.54, 0.88),
        P(0.24, -0.04, 0.76),
        P(0.54, 0.00, 0.56),
        P(0.68, -0.42, 0.58),
        P(0.42, -0.68, 0.44),
        P(0.16, -0.46, 0.38),
      ],
    ],
  },
  '7': {
    advance: 0.74,
    role: 'cap',
    strokes: [
      [P(0.18, -1.54, 0.52), P(0.72, -1.55, 0.62), P(0.26, 0.00, 0.86)],
    ],
  },
  '8': {
    advance: 0.76,
    role: 'cap',
    strokes: [
      [
        P(0.52, -1.54, 0.46),
        P(0.24, -1.32, 0.74),
        P(0.46, -0.82, 0.78),
        P(0.64, -0.34, 0.84),
        P(0.38, 0.00, 0.64),
        P(0.14, -0.32, 0.58),
        P(0.46, -0.82, 0.44),
        P(0.68, -1.26, 0.48),
        P(0.50, -1.54, 0.38),
      ],
    ],
  },
  '9': {
    advance: 0.76,
    role: 'cap',
    strokes: [
      [
        P(0.64, -1.16, 0.44),
        P(0.38, -1.54, 0.52),
        P(0.14, -1.20, 0.80),
        P(0.28, -0.82, 0.66),
        P(0.60, -1.04, 0.52),
        P(0.64, -1.38, 0.58),
        P(0.34, 0.00, 0.86),
      ],
    ],
  },
  '+': {
    advance: 0.68,
    role: 'operator',
    strokes: [[P(0.36, -0.84, 0.62), P(0.32, -0.18, 0.66)]],
    multiStrokes: [
      [P(0.36, -0.84, 0.62), P(0.32, -0.18, 0.66)],
      [P(0.08, -0.51, 0.56), P(0.60, -0.51, 0.56)],
    ],
  },
  '-': {
    advance: 0.60,
    role: 'operator',
    strokes: [[P(0.08, -0.48, 0.58), P(0.52, -0.50, 0.58)]],
  },
  '=': {
    advance: 0.68,
    role: 'operator',
    strokes: [[P(0.08, -0.62, 0.58), P(0.58, -0.63, 0.58)]],
    multiStrokes: [
      [P(0.08, -0.62, 0.58), P(0.58, -0.63, 0.58)],
      [P(0.08, -0.34, 0.58), P(0.58, -0.35, 0.58)],
    ],
  },
  '(': {
    advance: 0.44,
    role: 'cap',
    strokes: [
      [P(0.42, -1.52, 0.46), P(0.20, -0.98, 0.78), P(0.18, -0.42, 0.82), P(0.38, 0.14, 0.46)],
    ],
  },
  ')': {
    advance: 0.44,
    role: 'cap',
    strokes: [
      [P(0.18, -1.52, 0.46), P(0.34, -0.98, 0.78), P(0.30, -0.42, 0.82), P(0.08, 0.14, 0.46)],
    ],
  },
  '∫': {
    advance: 0.62,
    role: 'cap',
    strokes: [
      [
        P(0.68, -1.58, 0.40),
        P(0.50, -1.72, 0.56),
        P(0.36, -1.24, 0.84),
        P(0.28, -0.25, 0.90),
        P(0.18, 0.46, 0.80),
        P(0.04, 0.58, 0.50),
        P(-0.08, 0.48, 0.34),
      ],
    ],
  },
  '/': {
    advance: 0.54,
    role: 'cap',
    strokes: [[P(0.50, -1.50, 0.52), P(0.30, -0.75, 0.72), P(0.10, 0.08, 0.54)]],
  },
  '*': {
    advance: 0.58,
    role: 'operator',
    strokes: [
      [
        P(0.30, -0.84, 0.62),
        P(0.28, -0.22, 0.62),
        P(0.29, -0.53, 0.34),
        P(0.06, -0.68, 0.54),
        P(0.52, -0.38, 0.54),
        P(0.29, -0.53, 0.34),
        P(0.52, -0.68, 0.54),
        P(0.06, -0.38, 0.54),
      ],
    ],
  },
  '.': {
    advance: 0.30,
    role: 'x_height',
    strokes: [[P(0.14, -0.10, 0.82), P(0.18, 0.00, 0.86), P(0.12, 0.00, 0.76)]],
  },
  ',': {
    advance: 0.34,
    role: 'x_height',
    strokes: [[P(0.20, -0.12, 0.78), P(0.18, 0.14, 0.66), P(0.08, 0.28, 0.34)]],
  },
  ':': {
    advance: 0.34,
    role: 'x_height',
    strokes: [
      [P(0.22, -0.84, 0.78), P(0.24, -0.76, 0.78)],
      [P(0.14, -0.10, 0.80), P(0.16, 0.00, 0.80)],
    ],
    multiStrokes: [
      [P(0.22, -0.84, 0.78), P(0.24, -0.76, 0.78)],
      [P(0.14, -0.10, 0.80), P(0.16, 0.00, 0.80)],
    ],
  },
  ';': {
    advance: 0.36,
    role: 'x_height',
    strokes: [
      [P(0.22, -0.84, 0.78), P(0.24, -0.76, 0.78)],
      [P(0.18, -0.12, 0.78), P(0.16, 0.14, 0.66), P(0.06, 0.28, 0.34)],
    ],
    multiStrokes: [
      [P(0.22, -0.84, 0.78), P(0.24, -0.76, 0.78)],
      [P(0.18, -0.12, 0.78), P(0.16, 0.14, 0.66), P(0.06, 0.28, 0.34)],
    ],
  },
  '?': {
    advance: 0.68,
    role: 'cap',
    strokes: [
      [
        P(0.18, -1.24, 0.44),
        P(0.44, -1.55, 0.56),
        P(0.66, -1.30, 0.82),
        P(0.56, -0.92, 0.78),
        P(0.32, -0.66, 0.66),
        P(0.28, -0.34, 0.60),
      ],
    ],
    multiStrokes: [
      [
        P(0.18, -1.24, 0.44),
        P(0.44, -1.55, 0.56),
        P(0.66, -1.30, 0.82),
        P(0.56, -0.92, 0.78),
        P(0.32, -0.66, 0.66),
        P(0.28, -0.34, 0.60),
      ],
      [P(0.24, -0.06, 0.84), P(0.28, 0.00, 0.84)],
    ],
  },
  '!': {
    advance: 0.42,
    role: 'cap',
    strokes: [[P(0.32, -1.55, 0.66), P(0.26, -0.92, 0.84), P(0.20, -0.32, 0.58)]],
    multiStrokes: [
      [P(0.32, -1.55, 0.66), P(0.26, -0.92, 0.84), P(0.20, -0.32, 0.58)],
      [P(0.16, -0.06, 0.84), P(0.20, 0.00, 0.84)],
    ],
  },
  à: {
    advance: 0.78,
    role: 'x_height',
    strokes: [
      [
        P(0.60, -0.84, 0.38),
        P(0.36, -0.99, 0.45),
        P(0.14, -0.80, 0.76),
        P(0.10, -0.34, 0.85),
        P(0.24, -0.02, 0.65),
        P(0.48, -0.06, 0.42),
        P(0.64, -0.52, 0.36),
        P(0.66, -0.94, 0.55),
        P(0.60, -0.42, 0.86),
        P(0.58, -0.05, 0.72),
        P(0.68, 0.00, 0.44),
        P(0.80, -0.14, 0.25),
      ],
    ],
    multiStrokes: [
      [
        P(0.60, -0.84, 0.38),
        P(0.36, -0.99, 0.45),
        P(0.14, -0.80, 0.76),
        P(0.10, -0.34, 0.85),
        P(0.26, 0.00, 0.65),
        P(0.54, -0.12, 0.45),
        P(0.64, -0.62, 0.40),
        P(0.65, -0.95, 0.62),
        P(0.61, -0.45, 0.86),
        P(0.58, -0.04, 0.72),
        P(0.69, 0.00, 0.45),
        P(0.80, -0.14, 0.25),
      ],
      [P(0.34, -1.44, 0.56), P(0.52, -1.16, 0.74)],
    ],
  },
  è: {
    advance: 0.68,
    role: 'x_height',
    strokes: [
      [
        P(0.14, -0.46, 0.34),
        P(0.56, -0.56, 0.42),
        P(0.60, -0.82, 0.50),
        P(0.40, -1.00, 0.48),
        P(0.16, -0.78, 0.82),
        P(0.12, -0.28, 0.86),
        P(0.30, 0.00, 0.62),
        P(0.56, -0.04, 0.44),
        P(0.68, -0.18, 0.28),
      ],
    ],
    multiStrokes: [
      [
        P(0.14, -0.46, 0.34),
        P(0.56, -0.56, 0.42),
        P(0.60, -0.82, 0.50),
        P(0.40, -1.00, 0.48),
        P(0.16, -0.78, 0.82),
        P(0.12, -0.28, 0.86),
        P(0.30, 0.00, 0.62),
        P(0.56, -0.04, 0.44),
        P(0.68, -0.18, 0.28),
      ],
      [P(0.28, -1.44, 0.56), P(0.48, -1.16, 0.74)],
    ],
  },
  é: {
    advance: 0.68,
    role: 'x_height',
    strokes: [
      [
        P(0.14, -0.46, 0.34),
        P(0.56, -0.56, 0.42),
        P(0.60, -0.82, 0.50),
        P(0.40, -1.00, 0.48),
        P(0.16, -0.78, 0.82),
        P(0.12, -0.28, 0.86),
        P(0.30, 0.00, 0.62),
        P(0.56, -0.04, 0.44),
        P(0.68, -0.18, 0.28),
      ],
    ],
    multiStrokes: [
      [
        P(0.14, -0.46, 0.34),
        P(0.56, -0.56, 0.42),
        P(0.60, -0.82, 0.50),
        P(0.40, -1.00, 0.48),
        P(0.16, -0.78, 0.82),
        P(0.12, -0.28, 0.86),
        P(0.30, 0.00, 0.62),
        P(0.56, -0.04, 0.44),
        P(0.68, -0.18, 0.28),
      ],
      [P(0.54, -1.44, 0.56), P(0.30, -1.16, 0.74)],
    ],
  },
  ì: {
    advance: 0.38,
    role: 'x_height',
    strokes: [
      [
        P(0.24, -0.94, 0.56),
        P(0.20, -0.48, 0.86),
        P(0.16, -0.06, 0.72),
        P(0.26, 0.00, 0.42),
        P(0.38, -0.14, 0.26),
      ],
    ],
    multiStrokes: [
      [
        P(0.24, -0.94, 0.56),
        P(0.20, -0.48, 0.86),
        P(0.16, -0.06, 0.72),
        P(0.26, 0.00, 0.42),
        P(0.38, -0.14, 0.26),
      ],
      [P(0.20, -1.44, 0.56), P(0.36, -1.16, 0.74)],
    ],
  },
  ò: {
    advance: 0.72,
    role: 'x_height',
    strokes: [
      [
        P(0.52, -0.94, 0.42),
        P(0.26, -0.98, 0.50),
        P(0.10, -0.64, 0.82),
        P(0.14, -0.14, 0.80),
        P(0.36, 0.00, 0.58),
        P(0.60, -0.24, 0.44),
        P(0.64, -0.72, 0.44),
        P(0.48, -0.96, 0.36),
      ],
    ],
    multiStrokes: [
      [
        P(0.52, -0.94, 0.42),
        P(0.26, -0.98, 0.50),
        P(0.10, -0.64, 0.82),
        P(0.14, -0.14, 0.80),
        P(0.36, 0.00, 0.58),
        P(0.60, -0.24, 0.44),
        P(0.64, -0.72, 0.44),
        P(0.48, -0.96, 0.36),
      ],
      [P(0.32, -1.44, 0.56), P(0.50, -1.16, 0.74)],
    ],
  },
  ù: {
    advance: 0.74,
    role: 'x_height',
    strokes: [
      [
        P(0.18, -0.94, 0.54),
        P(0.12, -0.22, 0.86),
        P(0.28, 0.00, 0.58),
        P(0.52, -0.24, 0.40),
        P(0.62, -0.94, 0.56),
        P(0.56, -0.06, 0.80),
        P(0.66, 0.00, 0.42),
        P(0.76, -0.14, 0.25),
      ],
    ],
    multiStrokes: [
      [
        P(0.18, -0.94, 0.54),
        P(0.12, -0.22, 0.86),
        P(0.28, 0.00, 0.58),
        P(0.52, -0.24, 0.40),
        P(0.62, -0.94, 0.56),
        P(0.56, -0.06, 0.80),
        P(0.66, 0.00, 0.42),
        P(0.76, -0.14, 0.25),
      ],
      [P(0.32, -1.44, 0.56), P(0.50, -1.16, 0.74)],
    ],
  },
};

export function normalizeGlyphChar(raw: string): string | null {
  const ch = raw.normalize('NFC').trim();
  if (ch.length !== 1) return null;
  if (Object.prototype.hasOwnProperty.call(GLYPH_TABLE, ch)) return ch;
  const fallbackMap: Record<string, string> = {
    á: 'à',
    í: 'ì',
    ó: 'ò',
    ú: 'ù',
    À: 'A',
    Á: 'A',
    È: 'E',
    É: 'E',
    Ì: 'I',
    Í: 'I',
    Ò: 'O',
    Ó: 'O',
    Ù: 'U',
    Ú: 'U',
    '’': "'",
    '‘': "'",
    '–': '-',
    '—': '-',
  };
  const mapped = fallbackMap[ch];
  if (mapped && Object.prototype.hasOwnProperty.call(GLYPH_TABLE, mapped)) {
    return mapped;
  }
  return null;
}

export function hasGlyphTemplate(glyph: string): boolean {
  return normalizeGlyphChar(glyph) !== null;
}

export function hasMultiStrokeTemplate(glyph: string): boolean {
  const key = normalizeGlyphChar(glyph);
  const def = key ? GLYPH_TABLE[key] : undefined;
  return Boolean(def?.multiStrokes && def.multiStrokes.length >= 2);
}

export function getGlyphDefinition(glyph: string): GlyphDefinition | null {
  const key = normalizeGlyphChar(glyph);
  if (!key) return null;
  return GLYPH_TABLE[key] ?? null;
}

/**
 * Splits a single polyline cleanly across `partCount` overlapping stroke slots
 * so multi-stroke handwriting for a 1-stroke glyph renders seamlessly with zero broken lines.
 */
function splitTemplateAcrossParts(pts: readonly GlyphPoint[], partCount: number): GlyphPoint[][] {
  if (partCount <= 1 || pts.length < partCount + 1) {
    return [pts.map((p) => ({ ...p }))];
  }
  const out: GlyphPoint[][] = [];
  const totalSegs = pts.length - 1;
  for (let i = 0; i < partCount; i++) {
    const start = Math.floor((i * totalSegs) / partCount);
    const end = Math.min(totalSegs, Math.ceil(((i + 1) * totalSegs) / partCount));
    const slice = pts.slice(start, Math.max(end + 1, start + 2)).map((p) => ({ ...p }));
    out.push(slice);
  }
  return out;
}

export function instantiateGlyphStrokes(
  glyph: string,
  slotCenterX: number,
  baselineY: number,
  xHeight: number,
  slotStrokeCount: number,
  tStart = 0,
): { strokes: StrokePoint[][]; advancePx: number; role: GlyphRole } | null {
  const def = getGlyphDefinition(glyph);
  if (!def) return null;

  const scale = Math.max(xHeight, 14);
  const templateStrokes =
    slotStrokeCount >= 2 && def.multiStrokes && def.multiStrokes.length >= 2
      ? def.multiStrokes
      : def.strokes;

  let assigned: GlyphPoint[][];
  if (templateStrokes.length === slotStrokeCount) {
    assigned = templateStrokes;
  } else if (templateStrokes.length === 1 && slotStrokeCount > 1) {
    assigned = splitTemplateAcrossParts(templateStrokes[0], slotStrokeCount);
  } else if (templateStrokes.length > slotStrokeCount && slotStrokeCount === 1) {
    // Merge multiStrokes into 1 continuous stroke only when needed
    assigned = [templateStrokes.flat()];
  } else {
    assigned = splitTemplateAcrossParts(def.strokes[0], slotStrokeCount);
  }

  let minX = Infinity;
  let maxX = -Infinity;
  for (const st of assigned) {
    for (const pt of st) {
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
    }
  }
  const midNormX = Number.isFinite(minX) ? 0.5 * (minX + maxX) : def.advance * 0.5;

  const strokes = assigned.map((st, sIdx) =>
    st.map((pt, pIdx) => ({
      x: slotCenterX + (pt.x - midNormX) * scale,
      y: baselineY + pt.y * scale,
      pressure: pt.p ?? 0.65,
      t_s: tStart + sIdx * 0.08 + pIdx * 0.01,
    })),
  );

  return {
    strokes,
    advancePx: def.advance * scale,
    role: def.role,
  };
}

// ---------- Offline Aspect-Aware Position+Tangent DTW + Topological Recognizer ----------

const RESAMPLE_N = 24;
const DTW_DP_BUF = new Float64Array(RESAMPLE_N * RESAMPLE_N);
const SAMPLED_X_BUF = new Float64Array(RESAMPLE_N);
const SAMPLED_Y_BUF = new Float64Array(RESAMPLE_N);
const NORM_FLAT_BUF = new Float64Array(RESAMPLE_N * 4);
const REV_FLAT_BUF = new Float64Array(RESAMPLE_N * 4);

function writeFlatResampledFromXY(
  xs: Float64Array,
  ys: Float64Array,
  n: number,
  outFlat: Float64Array,
): void {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    const px = xs[i];
    const py = ys[i];
    if (px < minX) minX = px;
    if (py < minY) minY = py;
    if (px > maxX) maxX = px;
    if (py > maxY) maxY = py;
  }
  const w = Math.max(maxX - minX, 1);
  const h = Math.max(maxY - minY, 1);
  const maxDim = Math.max(w, h, 1);
  const sx = 0.74 * maxDim + 0.26 * w;
  const sy = 0.74 * maxDim + 0.26 * h;
  const midX = 0.5 * (minX + maxX);
  const midY = 0.5 * (minY + maxY);

  for (let i = 0; i < n; i++) {
    const off = i * 4;
    outFlat[off] = 0.5 + (xs[i] - midX) / sx;
    outFlat[off + 1] = 0.5 + (ys[i] - midY) / sy;
  }
  for (let i = 0; i < n; i++) {
    const pOff = (i > 0 ? i - 1 : 0) * 4;
    const nOff = (i + 1 < n ? i + 1 : n - 1) * 4;
    const dx = outFlat[nOff] - outFlat[pOff];
    const dy = outFlat[nOff + 1] - outFlat[pOff + 1];
    const len = Math.hypot(dx, dy);
    const off = i * 4;
    outFlat[off + 2] = len > 1e-5 ? dx / len : 0;
    outFlat[off + 3] = len > 1e-5 ? dy / len : 0;
  }
}

function resampleAspectNormalizedFlat(pts: readonly StrokePoint[], outFlat: Float64Array): boolean {
  if (pts.length === 0) return false;
  if (pts.length === 1) {
    for (let i = 0; i < RESAMPLE_N; i++) {
      const off = i * 4;
      outFlat[off] = 0.5;
      outFlat[off + 1] = 0.5;
      outFlat[off + 2] = 0;
      outFlat[off + 3] = 0;
    }
    return true;
  }

  let totalLen = 0;
  for (let i = 1; i < pts.length; i++) {
    totalLen += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  }
  if (totalLen < 1e-4) {
    for (let i = 0; i < RESAMPLE_N; i++) {
      const off = i * 4;
      outFlat[off] = 0.5;
      outFlat[off + 1] = 0.5;
      outFlat[off + 2] = 0;
      outFlat[off + 3] = 0;
    }
    return true;
  }

  SAMPLED_X_BUF[0] = pts[0].x;
  SAMPLED_Y_BUF[0] = pts[0].y;
  let sampledCount = 1;
  const step = totalLen / (RESAMPLE_N - 1);
  let accum = 0;
  let prevX = pts[0].x;
  let prevY = pts[0].y;

  for (let i = 1; i < pts.length; i++) {
    const currX = pts[i].x;
    const currY = pts[i].y;
    let segLen = Math.hypot(currX - prevX, currY - prevY);
    while (accum + segLen >= step && sampledCount < RESAMPLE_N) {
      const ratio = (step - accum) / Math.max(segLen, 1e-6);
      const nx = prevX + ratio * (currX - prevX);
      const ny = prevY + ratio * (currY - prevY);
      SAMPLED_X_BUF[sampledCount] = nx;
      SAMPLED_Y_BUF[sampledCount] = ny;
      sampledCount++;
      prevX = nx;
      prevY = ny;
      segLen = Math.hypot(currX - prevX, currY - prevY);
      accum = 0;
    }
    accum += segLen;
    prevX = currX;
    prevY = currY;
  }
  const last = pts[pts.length - 1];
  while (sampledCount < RESAMPLE_N) {
    SAMPLED_X_BUF[sampledCount] = last.x;
    SAMPLED_Y_BUF[sampledCount] = last.y;
    sampledCount++;
  }

  writeFlatResampledFromXY(SAMPLED_X_BUF, SAMPLED_Y_BUF, RESAMPLE_N, outFlat);
  return true;
}

function reverseResampledFlat(inFlat: Float64Array, outFlat: Float64Array): void {
  for (let i = 0; i < RESAMPLE_N; i++) {
    const srcOff = (RESAMPLE_N - 1 - i) * 4;
    const dstOff = i * 4;
    outFlat[dstOff] = inFlat[srcOff];
    outFlat[dstOff + 1] = inFlat[srcOff + 1];
    outFlat[dstOff + 2] = -inFlat[srcOff + 2];
    outFlat[dstOff + 3] = -inFlat[srcOff + 3];
  }
}

function resampleGlyphTemplateFlat(pts: readonly GlyphPoint[]): Float64Array {
  const fake = pts.map((p, idx) => ({
    x: p.x * 100,
    y: p.y * 100,
    pressure: p.p ?? 0.65,
    t_s: idx * 0.01,
  }));
  const flat = new Float64Array(RESAMPLE_N * 4);
  resampleAspectNormalizedFlat(fake, flat);
  return flat;
}

function dtwDistanceRmsShifted(
  aFlat: Float64Array,
  bFlat: Float64Array,
  band = 3,
  shift = 0,
): number {
  const n = RESAMPLE_N;
  const INF = 1e9;
  const dp = DTW_DP_BUF;
  const totalCells = n * n;
  for (let k = 0; k < totalCells; k++) dp[k] = INF;

  for (let i = 0; i < n; i++) {
    const jStart = Math.max(0, i - band);
    const jEnd = Math.min(n - 1, i + band);
    const aOff = (shift === 0 ? i : (i + shift) % n) * 4;
    const ax = aFlat[aOff];
    const ay = aFlat[aOff + 1];
    const atx = aFlat[aOff + 2];
    const aty = aFlat[aOff + 3];
    const rowOff = i * n;
    const prevRowOff = (i - 1) * n;
    for (let j = jStart; j <= jEnd; j++) {
      const bOff = j * 4;
      const dx = ax - bFlat[bOff];
      const dy = ay - bFlat[bOff + 1];
      const dtx = atx - bFlat[bOff + 2];
      const dty = aty - bFlat[bOff + 3];
      const d2 = (dx * dx + dy * dy) * 0.72 + (dtx * dtx + dty * dty) * 0.0266;
      if (i === 0 && j === 0) {
        dp[0] = d2;
      } else {
        const up = i > 0 ? dp[prevRowOff + j] : INF;
        const left = j > 0 ? dp[rowOff + j - 1] : INF;
        const diag = i > 0 && j > 0 ? dp[prevRowOff + j - 1] : INF;
        dp[rowOff + j] = d2 + Math.min(up, left, diag);
      }
    }
  }

  return Math.sqrt(dp[totalCells - 1] / n);
}

const LOOP_SHIFTS = [0, 4, 8, 12, 16, 20];

function loopInvariantDtw(
  inputFlat: Float64Array,
  revInputFlat: Float64Array,
  tplFlat: Float64Array,
): number {
  let best = 1e9;
  for (let sIdx = 0; sIdx < LOOP_SHIFTS.length; sIdx++) {
    const s = LOOP_SHIFTS[sIdx];
    const f = dtwDistanceRmsShifted(inputFlat, tplFlat, 3, s);
    if (f < best) best = f;
    const r = dtwDistanceRmsShifted(revInputFlat, tplFlat, 3, s);
    if (r < best) best = r;
    if (best <= 0.055) break;
  }
  return best;
}

type HeightClass = 'x_height' | 'tall' | 'descender' | 'any';

interface OfflineTemplate {
  glyph: string;
  pts: Float64Array;
  expectedAspectMin: number;
  expectedAspectMax: number;
  requiresClosed?: boolean;
  requiresOpen?: boolean;
  loopInvariant?: boolean;
  bidirectional?: boolean;
  heightClass: HeightClass;
}

const OFFLINE_TEMPLATES: OfflineTemplate[] = (() => {
  const list: OfflineTemplate[] = [];
  const register = (
    glyph: string,
    raw: GlyphPoint[],
    aspectMin: number,
    aspectMax: number,
    opts?: {
      closed?: boolean;
      open?: boolean;
      loopInvariant?: boolean;
      bidirectional?: boolean;
      heightClass?: HeightClass;
    },
  ) => {
    const def = GLYPH_TABLE[glyph];
    const defaultHeightClass: HeightClass =
      def?.role === 'descender'
        ? 'descender'
        : def?.role === 'ascender' || def?.role === 'cap'
          ? 'tall'
          : 'x_height';
    list.push({
      glyph,
      pts: resampleGlyphTemplateFlat(raw),
      expectedAspectMin: aspectMin,
      expectedAspectMax: aspectMax,
      requiresClosed: opts?.closed,
      requiresOpen: opts?.open,
      loopInvariant: opts?.loopInvariant,
      bidirectional: opts?.bidirectional,
      heightClass: opts?.heightClass ?? defaultHeightClass,
    });
  };

  // Canonical single-stroke lowercase handwriting templates
  for (const ch of ['a', 'c', 'e', 'g', 'h', 'm', 'n', 'r', 's', 'u', 'v', 'w', 'z']) {
    const def = GLYPH_TABLE[ch];
    if (!def) continue;
    const isWide = ch === 'm' || ch === 'w';
    const isOpen =
      ch === 'c' || ch === 's' || ch === 'v' || ch === 'w' || ch === 'u' || ch === 'n' || ch === 'r' || ch === 'z';
    register(ch, def.strokes[0], isWide ? 0.55 : 0.28, isWide ? 2.25 : 1.55, {
      closed: ch === 'a' ? false : undefined,
      open: isOpen ? true : undefined,
      bidirectional: ch === 'c' || ch === 's',
    });
  }

  // Natural cursive / print everyday variants for lowercase letters
  register(
    'a',
    [P(0.62, -0.92), P(0.28, -0.96), P(0.12, -0.52), P(0.26, -0.02), P(0.60, -0.16), P(0.64, -0.96), P(0.66, 0.00)],
    0.40,
    1.55,
    { heightClass: 'x_height' },
  );
  register(
    'a',
    [P(0.18, -0.84), P(0.46, -0.98), P(0.62, -0.68), P(0.62, 0.00), P(0.32, 0.00), P(0.14, -0.22), P(0.30, -0.52), P(0.62, -0.52)],
    0.38,
    1.45,
    { heightClass: 'x_height' },
  );
  register(
    'a',
    [P(0.16, -0.48), P(0.38, -0.96), P(0.60, -0.82), P(0.22, -0.78), P(0.12, -0.22), P(0.38, 0.00), P(0.62, -0.34), P(0.64, -0.92), P(0.68, 0.00)],
    0.38,
    1.48,
    { heightClass: 'x_height' },
  );
  register(
    'e',
    [P(0.10, -0.24), P(0.44, -0.64), P(0.56, -0.92), P(0.26, -0.98), P(0.12, -0.50), P(0.28, -0.02), P(0.64, -0.14)],
    0.35,
    1.45,
    { heightClass: 'x_height' },
  );
  register(
    'e',
    [P(0.18, -0.54), P(0.62, -0.54), P(0.56, -0.94), P(0.22, -0.94), P(0.12, -0.44), P(0.32, 0.00), P(0.66, -0.12)],
    0.35,
    1.45,
    { heightClass: 'x_height' },
  );
  // Epsilon / backwards-3 style printed 'e'
  register(
    'e',
    [P(0.60, -0.94), P(0.22, -0.92), P(0.14, -0.54), P(0.52, -0.48), P(0.14, -0.42), P(0.20, -0.02), P(0.64, -0.06)],
    0.32,
    1.45,
    { open: true, heightClass: 'x_height' },
  );
  register(
    's',
    [P(0.62, -0.92), P(0.16, -0.86), P(0.14, -0.54), P(0.60, -0.42), P(0.60, -0.08), P(0.12, 0.00)],
    0.28,
    1.35,
    { open: true, bidirectional: true, heightClass: 'x_height' },
  );
  register(
    'r',
    [P(0.12, -0.02), P(0.30, -0.94), P(0.54, -0.88), P(0.50, -0.22), P(0.66, -0.02)],
    0.30,
    1.35,
    { open: true, heightClass: 'x_height' },
  );
  register(
    'r',
    [P(0.14, -0.94), P(0.14, 0.00), P(0.20, -0.62), P(0.42, -0.94), P(0.62, -0.82)],
    0.28,
    1.35,
    { open: true, heightClass: 'x_height' },
  );
  register(
    'u',
    [P(0.14, -0.94), P(0.16, -0.16), P(0.42, 0.00), P(0.64, -0.24), P(0.66, -0.94)],
    0.35,
    1.45,
    { open: true, heightClass: 'x_height' },
  );
  register(
    'u',
    [P(0.14, -0.94), P(0.16, -0.12), P(0.38, 0.00), P(0.60, -0.32), P(0.62, -0.94), P(0.64, 0.00)],
    0.35,
    1.45,
    { open: true, heightClass: 'x_height' },
  );
  register(
    'n',
    [P(0.12, -0.02), P(0.16, -0.94), P(0.46, -0.94), P(0.60, -0.52), P(0.62, 0.00)],
    0.35,
    1.45,
    { open: true, heightClass: 'x_height' },
  );
  register(
    'n',
    [P(0.14, -0.94), P(0.14, 0.00), P(0.24, -0.68), P(0.46, -0.96), P(0.62, -0.64), P(0.64, 0.00)],
    0.35,
    1.45,
    { open: true, heightClass: 'x_height' },
  );
  register(
    'm',
    [P(0.08, 0.00), P(0.12, -0.94), P(0.34, -0.94), P(0.46, 0.00), P(0.64, -0.94), P(0.84, -0.94), P(0.92, 0.00)],
    0.60,
    2.30,
    { open: true, heightClass: 'x_height' },
  );
  register(
    'm',
    [P(0.08, -0.12), P(0.22, -0.96), P(0.42, -0.02), P(0.62, -0.96), P(0.82, -0.02), P(0.98, -0.16)],
    0.65,
    2.35,
    { open: true, heightClass: 'x_height' },
  );
  register(
    'g',
    [P(0.62, -0.86), P(0.28, -0.96), P(0.12, -0.54), P(0.32, 0.00), P(0.62, -0.26), P(0.64, -0.92), P(0.58, 0.44), P(0.24, 0.46)],
    0.32,
    1.25,
    { heightClass: 'descender' },
  );
  register(
    'y',
    [P(0.14, -0.94), P(0.40, -0.04), P(0.66, -0.94), P(0.18, 0.48)],
    0.32,
    1.25,
    { open: true, heightClass: 'descender' },
  );
  register('j', GLYPH_TABLE.j.strokes[0], 0.10, 0.72, { open: true, heightClass: 'descender' });

  // Closed loops 'o', 'O', '0'
  register('o', GLYPH_TABLE.o.strokes[0], 0.42, 1.55, {
    closed: true,
    loopInvariant: true,
    heightClass: 'x_height',
  });
  register('O', GLYPH_TABLE.O.strokes[0], 0.44, 1.50, {
    closed: true,
    loopInvariant: true,
    heightClass: 'tall',
  });
  register('0', GLYPH_TABLE['0'].strokes[0], 0.34, 1.15, {
    closed: true,
    loopInvariant: true,
    heightClass: 'tall',
  });

  // Short x-height 'i' body variants (straight, slanted, and bottom-hooked)
  register('i', GLYPH_TABLE.i.strokes[0], 0.04, 0.62, { open: true, heightClass: 'x_height' });
  register(
    'i',
    [P(0.22, -0.96), P(0.18, -0.50), P(0.16, -0.06), P(0.28, 0.00), P(0.44, -0.12)],
    0.08,
    0.62,
    { open: true, heightClass: 'x_height' },
  );
  register(
    'i',
    [P(0.28, -0.98), P(0.24, -0.50), P(0.20, 0.00)],
    0.02,
    0.45,
    { open: true, heightClass: 'x_height' },
  );

  // Tall / ascender / descender single-stroke lowercase
  register('l', [P(0.32, -1.55), P(0.24, -0.78), P(0.18, -0.08), P(0.36, 0.00)], 0.02, 0.55, {
    open: true,
    heightClass: 'tall',
  });
  register(
    'l',
    [P(0.26, -1.55), P(0.20, -0.80), P(0.16, -0.06), P(0.28, 0.00), P(0.44, -0.12)],
    0.06,
    0.58,
    { open: true, heightClass: 'tall' },
  );
  register(
    'l',
    [P(0.10, -0.35), P(0.34, -0.98), P(0.42, -1.48), P(0.28, -1.55), P(0.18, -0.95), P(0.20, -0.08), P(0.34, 0.00), P(0.48, -0.12)],
    0.10,
    0.68,
    { open: true, heightClass: 'tall' },
  );
  register('b', GLYPH_TABLE.b.strokes[0], 0.28, 1.25, { heightClass: 'tall' });
  register(
    'b',
    [P(0.16, -1.54), P(0.14, 0.00), P(0.24, -0.66), P(0.50, -0.96), P(0.66, -0.54), P(0.44, 0.00), P(0.16, -0.10)],
    0.26,
    1.15,
    { heightClass: 'tall' },
  );
  register('d', GLYPH_TABLE.d.strokes[0], 0.30, 1.25, { heightClass: 'tall' });
  register(
    'd',
    [P(0.60, -0.82), P(0.30, -0.96), P(0.12, -0.52), P(0.28, 0.00), P(0.60, -0.28), P(0.64, -1.54), P(0.64, 0.00)],
    0.28,
    1.15,
    { heightClass: 'tall' },
  );
  register(
    'h',
    [P(0.14, -1.54), P(0.14, 0.00), P(0.24, -0.68), P(0.48, -0.96), P(0.64, -0.60), P(0.66, 0.00)],
    0.26,
    1.15,
    { open: true, heightClass: 'tall' },
  );
  register('f', GLYPH_TABLE.f.strokes[0], 0.14, 0.46, { open: true, heightClass: 'tall' });
  register(
    'f',
    [P(0.58, -1.48), P(0.36, -1.56), P(0.28, -0.92), P(0.24, 0.40), P(0.08, 0.48)],
    0.10,
    0.55,
    { open: true, heightClass: 'tall' },
  );
  register(
    'f',
    [P(0.56, -1.46), P(0.30, -1.56), P(0.26, -0.88), P(0.24, 0.36), P(0.06, 0.46)],
    0.10,
    0.55,
    { open: true, heightClass: 'tall' },
  );
  register('k', GLYPH_TABLE.k.strokes[0], 0.28, 1.15, { open: true, heightClass: 'tall' });
  register(
    'k',
    [P(0.16, -1.54), P(0.16, 0.00), P(0.22, -0.52), P(0.58, -0.92), P(0.24, -0.50), P(0.62, 0.00)],
    0.26,
    1.15,
    { open: true, heightClass: 'tall' },
  );
  register(
    'k',
    [P(0.16, -1.54), P(0.16, 0.00), P(0.22, -0.48), P(0.60, -0.90), P(0.22, -0.48), P(0.64, 0.00)],
    0.20,
    1.15,
    { open: true, heightClass: 'tall' },
  );
  register('t', GLYPH_TABLE.t.strokes[0], 0.22, 0.95, { open: true, heightClass: 'tall' });
  register(
    't',
    [P(0.28, -1.48), P(0.24, -0.22), P(0.38, 0.00), P(0.58, -0.10)],
    0.16,
    0.58,
    { open: true, heightClass: 'tall' },
  );
  register(
    't',
    [P(0.36, -1.52), P(0.34, 0.00), P(0.50, -0.40), P(0.10, -0.86), P(0.66, -0.88)],
    0.26,
    0.95,
    { open: true, heightClass: 'tall' },
  );
  register('p', GLYPH_TABLE.p.strokes[0], 0.28, 1.15, { heightClass: 'descender' });
  register('q', GLYPH_TABLE.q.strokes[0], 0.28, 1.15, { heightClass: 'descender' });
  register('y', GLYPH_TABLE.y.strokes[0], 0.30, 1.20, { heightClass: 'descender' });
  register('x', GLYPH_TABLE.x.strokes[0], 0.45, 1.45, { open: true, heightClass: 'x_height' });

  for (const cap of [
    'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M',
    'N', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z',
  ]) {
    const def = GLYPH_TABLE[cap];
    if (!def) continue;
    const isNarrow = cap === 'I' || cap === 'J';
    const isWide = cap === 'M' || cap === 'W';
    register(
      cap,
      def.strokes[0],
      isNarrow ? 0.05 : isWide ? 0.55 : 0.28,
      isNarrow ? 0.75 : isWide ? 1.85 : 1.35,
      {
        open: cap === 'C' || cap === 'L' || cap === 'M' || cap === 'N' || cap === 'S' || cap === 'U' || cap === 'V' || cap === 'W' || cap === 'Z' ? true : undefined,
        bidirectional: cap === 'C' || cap === 'S',
        heightClass: 'tall',
      },
    );
  }
  register(
    'D',
    [P(0.16, -1.52), P(0.16, 0.00), P(0.58, -0.14), P(0.74, -0.76), P(0.56, -1.38), P(0.16, -1.52)],
    0.28,
    1.30,
    { heightClass: 'tall' },
  );
  register(
    'D',
    [P(0.16, 0.00), P(0.16, -1.52), P(0.58, -1.38), P(0.74, -0.76), P(0.56, -0.14), P(0.16, 0.00)],
    0.28,
    1.30,
    { heightClass: 'tall' },
  );
  register(
    'E',
    [P(0.74, -1.52), P(0.28, -1.48), P(0.18, -0.82), P(0.62, -0.80), P(0.18, -0.76), P(0.26, -0.04), P(0.76, 0.00)],
    0.30,
    1.20,
    { open: true, heightClass: 'tall' },
  );

  register(
    'g',
    [P(0.60, -0.88), P(0.24, -0.96), P(0.12, -0.48), P(0.30, 0.00), P(0.60, -0.32), P(0.62, -0.94), P(0.60, 0.42), P(0.24, 0.48)],
    0.30,
    1.25,
    { heightClass: 'descender' },
  );
  register(
    'y',
    [P(0.14, -0.94), P(0.18, -0.12), P(0.42, 0.00), P(0.64, -0.92), P(0.60, 0.38), P(0.22, 0.48)],
    0.30,
    1.25,
    { open: true, heightClass: 'descender' },
  );
  register(
    'q',
    [P(0.60, -0.88), P(0.24, -0.96), P(0.12, -0.48), P(0.30, 0.00), P(0.62, -0.34), P(0.62, -0.94), P(0.62, 0.48), P(0.76, 0.28)],
    0.28,
    1.20,
    { heightClass: 'descender' },
  );
  register(
    'p',
    [P(0.16, 0.48), P(0.16, -0.94), P(0.48, -0.94), P(0.64, -0.52), P(0.44, 0.00), P(0.16, -0.12)],
    0.26,
    1.15,
    { heightClass: 'descender' },
  );
  register(
    'v',
    [P(0.14, -0.96), P(0.40, 0.00), P(0.66, -0.96)],
    0.30,
    1.45,
    { open: true, heightClass: 'x_height' },
  );
  register(
    'w',
    [P(0.08, -0.96), P(0.26, 0.00), P(0.46, -0.68), P(0.66, 0.00), P(0.86, -0.96)],
    0.55,
    2.25,
    { open: true, heightClass: 'x_height' },
  );

  register('1', GLYPH_TABLE['1'].strokes[0], 0.10, 0.72, { open: true, heightClass: 'tall' });
  register('4', GLYPH_TABLE['4'].strokes[0], 0.30, 1.25, { heightClass: 'tall' });
  for (const digit of ['2', '3', '5', '6', '7', '8', '9']) {
    const def = GLYPH_TABLE[digit];
    if (def) {
      register(digit, def.strokes[0], 0.25, 1.25, {
        bidirectional: digit === '8',
        heightClass: 'tall',
      });
    }
  }
  register(
    '2',
    [P(0.16, -1.24), P(0.42, -1.54), P(0.68, -1.28), P(0.60, -0.84), P(0.14, 0.00), P(0.74, 0.00)],
    0.28,
    1.25,
    { open: true, heightClass: 'tall' },
  );
  register(
    '7',
    [P(0.16, -1.52), P(0.72, -1.52), P(0.28, 0.00)],
    0.24,
    1.20,
    { open: true, heightClass: 'tall' },
  );
  register(
    '9',
    [P(0.64, -1.24), P(0.42, -1.54), P(0.16, -1.24), P(0.30, -0.86), P(0.64, -1.16), P(0.60, 0.00)],
    0.26,
    1.15,
    { heightClass: 'tall' },
  );
  register(
    'B',
    [P(0.18, -1.52), P(0.18, 0.00), P(0.18, -1.52), P(0.56, -1.44), P(0.62, -1.04), P(0.22, -0.80), P(0.66, -0.54), P(0.60, -0.08), P(0.18, 0.00)],
    0.28,
    1.25,
    { heightClass: 'tall' },
  );
  register(
    'B',
    [P(0.18, 0.00), P(0.18, -1.52), P(0.56, -1.44), P(0.62, -1.04), P(0.22, -0.80), P(0.66, -0.54), P(0.60, -0.08), P(0.18, 0.00)],
    0.28,
    1.25,
    { heightClass: 'tall' },
  );
  register(
    'R',
    [P(0.18, -1.52), P(0.18, 0.00), P(0.18, -1.52), P(0.58, -1.44), P(0.62, -0.96), P(0.22, -0.76), P(0.68, 0.00)],
    0.28,
    1.25,
    { heightClass: 'tall' },
  );
  register(
    'R',
    [P(0.18, 0.00), P(0.18, -1.52), P(0.58, -1.44), P(0.62, -0.96), P(0.22, -0.76), P(0.68, 0.00)],
    0.28,
    1.25,
    { heightClass: 'tall' },
  );
  register(
    'P',
    [P(0.18, -1.52), P(0.18, 0.00), P(0.18, -1.52), P(0.60, -1.44), P(0.62, -0.94), P(0.20, -0.74)],
    0.24,
    1.15,
    { heightClass: 'tall' },
  );
  register(
    'P',
    [P(0.18, 0.00), P(0.18, -1.52), P(0.60, -1.44), P(0.62, -0.94), P(0.20, -0.74)],
    0.24,
    1.15,
    { heightClass: 'tall' },
  );
  register(
    'M',
    [P(0.10, 0.00), P(0.22, -1.52), P(0.50, -0.48), P(0.78, -1.52), P(0.90, 0.00)],
    0.55,
    1.90,
    { open: true, heightClass: 'tall' },
  );
  register(
    'W',
    [P(0.10, -1.52), P(0.28, 0.00), P(0.50, -0.96), P(0.72, 0.00), P(0.90, -1.52)],
    0.55,
    1.95,
    { open: true, heightClass: 'tall' },
  );

  register('-', GLYPH_TABLE['-'].strokes[0], 2.0, 24.0, { open: true, heightClass: 'any' });
  register('/', GLYPH_TABLE['/'].strokes[0], 0.14, 0.80, { open: true, bidirectional: true, heightClass: 'any' });
  register('?', GLYPH_TABLE['?'].strokes[0], 0.22, 1.00, { open: true, heightClass: 'tall' });
  register('(', GLYPH_TABLE['('].strokes[0], 0.08, 0.55, { open: true, heightClass: 'tall' });
  register(')', GLYPH_TABLE[')'].strokes[0], 0.08, 0.55, { open: true, heightClass: 'tall' });
  register('∫', GLYPH_TABLE['∫'].strokes[0], 0.12, 0.44, { open: true, heightClass: 'tall' });

  return list;
})();

export interface OfflineGlyphGuess {
  glyph: string;
  role: GlyphRole;
  score: number; // lower = better normalized shape + neural + context score
  heightClass?: HeightClass;
  nnProb?: number;
}

function signedTotalAngle(pts: readonly StrokePoint[], ox: number, oy: number): number {
  let total = 0;
  let prev = Math.atan2(pts[0].y - oy, pts[0].x - ox);
  for (let i = 1; i < pts.length; i++) {
    const cur = Math.atan2(pts[i].y - oy, pts[i].x - ox);
    let d = cur - prev;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    total += d;
    prev = cur;
  }
  return total;
}

function extractTopologicalCuesFlat(
  pts: readonly StrokePoint[],
  normFlat: Float64Array,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
) {
  const w = Math.max(maxX - minX, 1);
  const h = Math.max(maxY - minY, 1);

  let vTurns = 0;
  let lastDySign = 0;
  for (let i = 1; i < RESAMPLE_N; i++) {
    const dy = normFlat[i * 4 + 1] - normFlat[(i - 1) * 4 + 1];
    if (Math.abs(dy) < 0.025) continue;
    const sign = dy > 0 ? 1 : -1;
    if (lastDySign !== 0 && sign !== lastDySign) {
      vTurns++;
    }
    lastDySign = sign;
  }

  let leftDownCount = 0;
  let topBandMaxX = -Infinity;
  let botBandMaxX = -Infinity;
  let hasTopLeftCorner = false;
  let hasBotLeftCorner = false;
  for (const p of pts) {
    if (p.y <= minY + 0.25 * h && p.x > topBandMaxX) topBandMaxX = p.x;
    if (p.y >= maxY - 0.25 * h && p.x > botBandMaxX) botBandMaxX = p.x;
    if (p.x <= minX + 0.22 * w && p.y <= minY + 0.14 * h) hasTopLeftCorner = true;
    if (p.x <= minX + 0.22 * w && p.y >= maxY - 0.14 * h) hasBotLeftCorner = true;
  }
  for (let i = 0; i < RESAMPLE_N; i++) {
    const off = i * 4;
    if (normFlat[off] < 0.36 && Math.abs(normFlat[off + 3]) > 0.65) {
      leftDownCount++;
    }
  }
  const leftSpineRatio = leftDownCount / RESAMPLE_N;
  const topWidthRatio = Number.isFinite(topBandMaxX) ? (topBandMaxX - minX) / w : 0;
  const botWidthRatio = Number.isFinite(botBandMaxX) ? (botBandMaxX - minX) / w : 0;
  const hasLeftVerticalWall = hasTopLeftCorner && hasBotLeftCorner && leftSpineRatio >= 0.24;

  return {
    vTurns,
    leftSpineRatio,
    topWidthRatio,
    botWidthRatio,
    hasLeftVerticalWall,
  };
}

const CONFUSION_GROUPS = [
  'oO0',
  'DO0Q',
  'ceE',
  'aezZ2',
  'uv',
  'nhr',
  'hkK',
  'il1I',
  'fjl',
  'lt',
  'qg9',
  'pf',
  'mwMW',
  'ax',
  'bd',
  'BRDP',
  'jy',
  'szZ',
  'CKGOQ',
];
const SYMBOL_DTW_CHARS = ['?', '+', '=', '(', ')', '-', '/', '∫'];
const ACCENT_TO_BASE_VOWEL: Record<string, string> = {
  à: 'a',
  è: 'e',
  é: 'e',
  ì: 'i',
  ò: 'o',
  ù: 'u',
};
const ALLOWED_DTW_SET = new Set<string>();
const EFFECTIVE_NN_PROBS = new Map<string, number>();
const TEMPLATES_BY_GLYPH: ReadonlyMap<string, readonly OfflineTemplate[]> = (() => {
  const byGlyph = new Map<string, OfflineTemplate[]>();
  for (const tpl of OFFLINE_TEMPLATES) {
    let list = byGlyph.get(tpl.glyph);
    if (!list) {
      list = [];
      byGlyph.set(tpl.glyph, list);
    }
    list.push(tpl);
  }
  return byGlyph;
})();

function defaultHeightClassForGlyph(ch: string): HeightClass {
  const def = GLYPH_TABLE[ch];
  if (def?.role === 'descender') return 'descender';
  if (def?.role === 'ascender' || def?.role === 'cap') return 'tall';
  if (ch >= 'A' && ch <= 'Z') return 'tall';
  return 'x_height';
}

export function classifyStrokeCandidates(
  pts: readonly StrokePoint[],
  xHeight: number,
  baselineY: number,
): OfflineGlyphGuess[] {
  if (pts.length < 2) return [];
  const [minX, minY, maxX, maxY] = boundingBox(pts);
  const w = maxX - minX;
  const h = maxY - minY;
  const diag = Math.hypot(w, h);
  if (diag < 5.5) return [];

  // Baseline punctuation dot vs comma vs floating i-dot/accent (scaled to xHeight)
  const refH = Math.max(xHeight, 10);
  if (h < Math.max(8, refH * 0.48) && w < Math.max(10, refH * 0.6)) {
    if (maxY >= baselineY - 0.35 * refH) {
      if (h >= Math.max(3.5, refH * 0.2) && h >= w * 1.15 && maxY >= baselineY - 0.12 * refH) {
        return [{ glyph: ',', role: 'x_height', score: 0.12, heightClass: 'x_height', nnProb: 0.92 }];
      }
      if (h < Math.max(6, refH * 0.36) && w < Math.max(8, refH * 0.48)) {
        return [{ glyph: '.', role: 'x_height', score: 0.12, heightClass: 'x_height', nnProb: 0.92 }];
      }
    }
    return [];
  }

  // Guard against oversized non-text diagrams (boxes, big frames, long underlines)
  if (xHeight >= 14 && w > xHeight * 2.6 && h > xHeight * 1.95) {
    return [];
  }

  const aspect = w / Math.max(h, 2);
  const first = pts[0];
  const last = pts[pts.length - 1];
  const startEndDist = Math.hypot(last.x - first.x, last.y - first.y);
  const closureRatio = startEndDist / diag;
  const isClosedStrict = closureRatio <= 0.36;
  const winding = Math.abs(signedTotalAngle(pts, 0.5 * (minX + maxX), 0.5 * (minY + maxY)));
  const isLoopLike = winding >= 4.15 && closureRatio <= 0.48;

  // Quick clean horizontal bar check
  if (aspect >= 2.4 && h < Math.max(xHeight * 0.45, 14)) {
    return [{ glyph: '-', role: 'operator', score: 0.12, heightClass: 'any', nnProb: 0.92 }];
  }

  // Compute path length for chord straightness & parenthesis geometry
  let pathLen = 0;
  for (let i = 1; i < pts.length; i++) {
    pathLen += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  }
  const chord = Math.max(startEndDist, 1);
  let maxDev = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const d =
      Math.abs(
        (last.y - first.y) * pts[i].x -
          (last.x - first.x) * pts[i].y +
          last.x * first.y -
          last.y * first.x,
      ) / chord;
    if (d > maxDev) maxDev = d;
  }

  const midTargetY = minY + 0.5 * h;
  let midX = pts[Math.floor(pts.length / 2)].x;
  let bestMidDy = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const dy = Math.abs(pts[i].y - midTargetY);
    if (dy < bestMidDy) {
      bestMidDy = dy;
      midX = pts[i].x;
    }
    if (i > 0) {
      const y0 = pts[i - 1].y;
      const y1 = pts[i].y;
      if ((y0 <= midTargetY && y1 >= midTargetY) || (y1 <= midTargetY && y0 >= midTargetY)) {
        const spanY = y1 - y0;
        const frac = Math.abs(spanY) > 1e-4 ? (midTargetY - y0) / spanY : 0.5;
        midX = pts[i - 1].x + (pts[i].x - pts[i - 1].x) * frac;
        break;
      }
    }
  }
  const parenBulgeMin = Math.max(w * 0.25, h * 0.08);
  const isLeftParenShape =
    first.y < minY + 0.25 * h &&
    last.y > maxY - 0.25 * h &&
    first.x > minX + 0.35 * w &&
    last.x > minX + 0.35 * w &&
    midX < Math.min(first.x, last.x) - parenBulgeMin;
  const isRightParenShape =
    first.y < minY + 0.25 * h &&
    last.y > maxY - 0.25 * h &&
    first.x < maxX - 0.35 * w &&
    last.x < maxX - 0.35 * w &&
    midX > Math.max(first.x, last.x) + parenBulgeMin;

  // Narrow clearly curved parenthesis '(' or ')' (protects '(' from narrow straight 'l')
  if (
    aspect < 0.42 &&
    h >= xHeight * 1.65 &&
    (maxY - baselineY) >= xHeight * 0.18 &&
    pathLen <= chord * 1.32 &&
    maxDev > chord * 0.085 &&
    (isLeftParenShape || isRightParenShape)
  ) {
    const glyph = isLeftParenShape ? '(' : ')';
    return [{ glyph, role: 'cap', score: 0.11, heightClass: 'tall', nnProb: 0.9 }];
  }

  // Run fast local neural trajectory+raster classifier
  const nn = classifyWithLocalNn(pts, xHeight, baselineY);
  if (nn && nn.noiseProb >= 0.72) {
    return [];
  }

  // Narrow straight vertical stem: emit ranked ambiguous vertical candidates ('i', 'l', 'I', '1')
  // so lexicon decoding and case consistency can disambiguate words like "il", "li", "sole", "libro".
  if (
    aspect < 0.28 &&
    h >= xHeight * 0.68 &&
    pathLen <= chord * 1.18 &&
    maxDev <= chord * 0.08
  ) {
    const topAbove = (baselineY - minY) / Math.max(xHeight, 4);
    const isCrispSlantedEll = pts.length <= 6 && maxDev <= 1.2 && last.x < first.x;
    const prefersCapI =
      topAbove >= 1.24 &&
      topAbove <= 1.96 &&
      !isCrispSlantedEll &&
      getNnClassProb(nn, 'I') > 0.55;
    const out: OfflineGlyphGuess[] = [];
    if (h >= xHeight * 1.26) {
      if (prefersCapI) {
        out.push(
          { glyph: 'I', role: 'cap', score: 0.11, heightClass: 'tall', nnProb: 0.9 },
          { glyph: 'l', role: 'ascender', score: 0.125, heightClass: 'tall', nnProb: 0.85 },
        );
      } else {
        out.push(
          { glyph: 'l', role: 'ascender', score: 0.11, heightClass: 'tall', nnProb: 0.9 },
          { glyph: 'I', role: 'cap', score: 0.135, heightClass: 'tall', nnProb: 0.8 },
        );
      }
      if (h <= xHeight * 1.46) {
        out.push({
          glyph: 'i',
          role: 'x_height',
          score: h <= xHeight * 1.34 ? 0.145 : 0.185,
          heightClass: 'x_height',
          nnProb: 0.45,
        });
      }
      out.push({ glyph: '1', role: 'cap', score: 0.195, heightClass: 'tall', nnProb: 0.4 });
    } else {
      const borderline = h >= xHeight * 1.12;
      out.push(
        { glyph: 'i', role: 'x_height', score: 0.11, heightClass: 'x_height', nnProb: 0.9 },
        { glyph: 'l', role: 'ascender', score: borderline ? 0.132 : 0.17, heightClass: 'tall', nnProb: 0.55 },
      );
      if (topAbove >= 1.15) {
        out.push({ glyph: 'I', role: 'cap', score: borderline ? 0.155 : 0.21, heightClass: 'tall', nnProb: 0.45 });
      }
      out.push({ glyph: '1', role: 'cap', score: 0.215, heightClass: 'tall', nnProb: 0.35 });
    }
    return out;
  }

  if (!resampleAspectNormalizedFlat(pts, NORM_FLAT_BUF)) return [];
  reverseResampledFlat(NORM_FLAT_BUF, REV_FLAT_BUF);
  const topo = extractTopologicalCuesFlat(pts, NORM_FLAT_BUF, minX, minY, maxX, maxY);

  const relH = xHeight >= 14 ? h / xHeight : 1.0;
  const topAboveBase = xHeight >= 14 ? (baselineY - minY) / xHeight : 1.0;
  const botBelowBase = xHeight >= 14 ? (maxY - baselineY) / xHeight : 0.0;
  const isClearlyXHeight = xHeight >= 14 && relH <= 1.22 && topAboveBase <= 1.22 && botBelowBase < 0.22;
  const isNormalTall = xHeight >= 14 && topAboveBase >= 1.25 && topAboveBase <= 1.96;
  const isGiantOutlier = xHeight >= 14 && (relH > 2.05 || topAboveBase > 1.96);
  const isClearlyDescender = xHeight >= 14 && botBelowBase >= 0.22;

  const startsRightwardForE =
    pts.length >= 3 &&
    first.y > minY + 0.20 * h &&
    first.x < minX + 0.62 * w &&
    pts[1].x > first.x + w * 0.06;

  // Detect epsilon / backwards-3 style 'e' (top-right -> left spine -> middle rightward cusp -> left spine -> bottom-right)
  let hasEpsilonMidCusp = false;
  if (
    pts.length >= 5 &&
    !isClosedStrict &&
    !isLoopLike &&
    first.x >= minX + 0.48 * w &&
    first.y <= minY + 0.28 * h &&
    last.x >= minX + 0.45 * w &&
    last.y >= maxY - 0.28 * h
  ) {
    let sawLeftUpper = false;
    let sawMidRight = false;
    let sawLeftLower = false;
    for (let i = 1; i < pts.length - 1; i++) {
      const p = pts[i];
      if (!sawLeftUpper) {
        if (p.x <= minX + 0.34 * w && p.y <= minY + 0.62 * h) sawLeftUpper = true;
      } else if (!sawMidRight) {
        if (p.x >= minX + 0.46 * w && p.y >= minY + 0.24 * h && p.y <= maxY - 0.22 * h) {
          sawMidRight = true;
        }
      } else if (!sawLeftLower) {
        if (p.x <= minX + 0.36 * w && p.y >= minY + 0.44 * h) {
          sawLeftLower = true;
          break;
        }
      }
    }
    hasEpsilonMidCusp = sawLeftUpper && sawMidRight && sawLeftLower;
  }

  const hasGInwardTurn = last.y < maxY - 0.16 * h && last.x < maxX - 0.12 * w;
  const isClosedLoop = closureRatio <= 0.24 && winding >= 5.2;

  // Merge single-stroke accented vowel NN probability mass into base vowels (accents are 2-stroke marks)
  let effectiveNnProbs: Map<string, number> | null = null;
  if (nn) {
    EFFECTIVE_NN_PROBS.clear();
    for (let k = 0; k < NN_CHAR_INDICES.length; k++) {
      const entry = NN_CHAR_INDICES[k];
      const base = ACCENT_TO_BASE_VOWEL[entry.glyph] ?? entry.glyph;
      EFFECTIVE_NN_PROBS.set(base, (EFFECTIVE_NN_PROBS.get(base) ?? 0) + nn.probs[entry.index]);
    }
    effectiveNnProbs = EFFECTIVE_NN_PROBS;
  }

  // 1) Neural top-K gating: skip unrelated templates when NN is already confident
  let filterDtw = false;
  if (nn && nn.topProbs.length > 0 && nn.topProbs[0].prob >= 0.58) {
    filterDtw = true;
    ALLOWED_DTW_SET.clear();
    const top0 = nn.topProbs[0];
    const top1Prob = nn.topProbs[1]?.prob ?? 0;
    const ultraConfident = top0.prob >= 0.92 && top0.prob - top1Prob >= 0.68;
    const maxTop = ultraConfident ? Math.min(2, nn.topProbs.length) : nn.topProbs.length;
    for (let i = 0; i < maxTop; i++) {
      const tp = nn.topProbs[i];
      if (!ultraConfident && tp.prob < 0.012) continue;
      const g = ACCENT_TO_BASE_VOWEL[tp.glyph] ?? tp.glyph;
      ALLOWED_DTW_SET.add(g);
      ALLOWED_DTW_SET.add(g.toLowerCase());
      ALLOWED_DTW_SET.add(g.toUpperCase());
    }
    const confLimit = ultraConfident ? 1 : Math.min(3, nn.topProbs.length);
    for (let i = 0; i < confLimit; i++) {
      const g = ACCENT_TO_BASE_VOWEL[nn.topProbs[i].glyph] ?? nn.topProbs[i].glyph;
      for (const grp of CONFUSION_GROUPS) {
        if (grp.includes(g)) {
          for (const ch of grp) ALLOWED_DTW_SET.add(ch);
        }
      }
    }
    if (!ultraConfident) {
      for (const sym of SYMBOL_DTW_CHARS) ALLOWED_DTW_SET.add(sym);
    }
  }

  // 2) Compute DTW template scores per glyph (zero-alloc flat buffers)
  const dtwBestByGlyph = new Map<string, number>();

  for (const tpl of OFFLINE_TEMPLATES) {
    if (filterDtw && !ALLOWED_DTW_SET.has(tpl.glyph)) continue;
    if (aspect < tpl.expectedAspectMin * 0.72 || aspect > tpl.expectedAspectMax * 1.38) continue;
    if (tpl.requiresClosed && !isLoopLike && !isClosedStrict) continue;
    if (tpl.requiresOpen && (isClosedStrict || isLoopLike)) continue;

    let dist: number;
    if (tpl.loopInvariant) {
      dist = loopInvariantDtw(NORM_FLAT_BUF, REV_FLAT_BUF, tpl.pts);
    } else {
      dist = dtwDistanceRmsShifted(NORM_FLAT_BUF, tpl.pts, 3, 0);
      if (tpl.bidirectional) {
        const revDist = dtwDistanceRmsShifted(REV_FLAT_BUF, tpl.pts, 3, 0);
        if (revDist < dist) dist = revDist;
      }
    }

    let adjusted = dist;
    if (tpl.glyph === 'e' && !startsRightwardForE && !isLoopLike && !hasEpsilonMidCusp) adjusted += 0.09;
    if ((tpl.glyph === 'c' || tpl.glyph === 'C') && (startsRightwardForE || isLoopLike || hasEpsilonMidCusp)) {
      adjusted += 0.14;
    }
    // A bottom-hooked vertical 'i'/'l' stem has narrow top (<0.42 width) unlike open-top 'c' (>=0.55 width)
    if ((tpl.glyph === 'c' || tpl.glyph === 'C') && aspect < 0.48 && topo.topWidthRatio < 0.42 && topo.leftSpineRatio >= 0.30) {
      adjusted += 0.13;
    }
    if (tpl.glyph === 'i' && aspect < 0.46 && topo.topWidthRatio < 0.44 && topo.leftSpineRatio >= 0.25) {
      adjusted -= 0.03;
    }
    if (tpl.glyph === 'L' && (topo.topWidthRatio > 0.48 || aspect < 0.46 || topo.botWidthRatio < 0.52)) adjusted += 0.16;
    if ('PBREDb'.includes(tpl.glyph) && topo.leftSpineRatio < 0.22) adjusted += 0.16;
    if ((tpl.glyph === 'm' || tpl.glyph === 'M' || tpl.glyph === 'w' || tpl.glyph === 'W') && topo.vTurns < 2) adjusted += 0.15;
    if ((tpl.glyph === 'm' || tpl.glyph === 'M') && w < h * 0.72) adjusted += 0.12;
    if (tpl.glyph === 'G' && !hasGInwardTurn) adjusted += 0.11;
    if ((tpl.glyph === 'f' || tpl.glyph === 'j') && (isLeftParenShape || isRightParenShape)) adjusted += 0.14;
    if (tpl.glyph === '(' && isLeftParenShape) adjusted -= 0.04;
    if (tpl.glyph === ')' && isRightParenShape) adjusted -= 0.04;
    if ((tpl.glyph === 'z' || tpl.glyph === 'Z') && first.y > minY + 0.18 * h) adjusted += 0.08;
    if (tpl.glyph === '2' && first.y <= minY + 0.06 * h && pts[1].y <= minY + 0.08 * h) adjusted += 0.05;
    if (isNormalTall && isClosedStrict && topo.hasLeftVerticalWall) {
      if (tpl.glyph === '0' || tpl.glyph === 'O') adjusted += 0.075;
      else if (tpl.glyph === 'D') adjusted -= 0.04;
    }

    const bandScale = xHeight >= 14 ? 1 : Math.max(0.25, xHeight / 14);
    if (tpl.heightClass === 'x_height') {
      if (isClearlyXHeight) adjusted -= 0.025 * bandScale;
      if (isNormalTall && 'cosvwxznidam'.includes(tpl.glyph)) adjusted += 0.12 * bandScale;
      if (isGiantOutlier) adjusted -= 0.04 * bandScale;
      if (isClearlyDescender) adjusted += 0.09 * bandScale;
    } else if (tpl.heightClass === 'tall') {
      if (isNormalTall) adjusted -= 0.025 * bandScale;
      else if (isClearlyXHeight || relH < 1.24) adjusted += ('COSVWXZNMPKhl0GQ'.includes(tpl.glyph) ? 0.14 : 0.08) * bandScale;
      if (isGiantOutlier && tpl.glyph !== '∫') adjusted += 0.12 * bandScale;
      if (tpl.glyph === '∫') {
        if (relH >= 2.25 && topAboveBase >= 1.55 && botBelowBase >= 0.45 && aspect <= 0.46) adjusted -= 0.04 * bandScale;
        else if (relH < 2.20 || botBelowBase < 0.32 || aspect > 0.48) adjusted += 0.16 * bandScale;
      }
      if (isClearlyDescender && !'f∫J'.includes(tpl.glyph)) adjusted += 0.09 * bandScale;
    } else if (tpl.heightClass === 'descender') {
      if (isClearlyDescender) adjusted -= 0.035 * bandScale;
      else if (botBelowBase < 0.12) adjusted += 0.10 * bandScale;
      if (tpl.glyph === 'j' && topAboveBase >= 1.35) adjusted += 0.14 * bandScale;
    }

    const score = Math.max(0, adjusted);
    const prev = dtwBestByGlyph.get(tpl.glyph);
    if (prev === undefined || score < prev) {
      dtwBestByGlyph.set(tpl.glyph, score);
    }
  }

  // Also ensure single-stroke giant S can be scored by DTW even when NN top-K skips 's'
  if (isGiantOutlier && !dtwBestByGlyph.has('s') && aspect >= 0.32 && aspect <= 0.92) {
    const sTemplates = TEMPLATES_BY_GLYPH.get('s') ?? [];
    for (const tpl of sTemplates) {
      let dist = dtwDistanceRmsShifted(NORM_FLAT_BUF, tpl.pts, 3, 0);
      if (tpl.bidirectional) {
        const revDist = dtwDistanceRmsShifted(REV_FLAT_BUF, tpl.pts, 3, 0);
        if (revDist < dist) dist = revDist;
      }
      const score = Math.max(0, dist - 0.04);
      const prev = dtwBestByGlyph.get('s');
      if (prev === undefined || score < prev) dtwBestByGlyph.set('s', score);
    }
  }

  const isHookedVerticalStem =
    aspect < 0.48 && topo.topWidthRatio < 0.42 && topo.leftSpineRatio >= 0.30 && !isClosedStrict;
  const isCurvedBottomLReject =
    aspect < 0.49 &&
    topo.leftSpineRatio >= 0.28 &&
    (topo.botWidthRatio < 0.52 || last.y < maxY - 0.04 * h);
  const isIntegralEligible =
    relH >= 2.20 && topAboveBase >= 1.50 && botBelowBase >= 0.32 && aspect <= 0.48;
  const isBottomUpR =
    !isClearlyXHeight &&
    !isGiantOutlier &&
    first.y >= maxY - 0.16 * h &&
    topo.leftSpineRatio >= 0.22 &&
    last.x >= maxX - 0.25 * w &&
    last.y >= maxY - 0.22 * h;

  // Ensure bottom-up R/B/P DTW is always evaluated when left spine is vertical
  if (!isClearlyXHeight && !isGiantOutlier && topo.leftSpineRatio >= 0.22) {
    for (const ch of ['R', 'B', 'P'] as const) {
      if (dtwBestByGlyph.has(ch)) continue;
      const templates = TEMPLATES_BY_GLYPH.get(ch) ?? [];
      for (const tpl of templates) {
        if (aspect < tpl.expectedAspectMin * 0.72 || aspect > tpl.expectedAspectMax * 1.38) continue;
        const dist = dtwDistanceRmsShifted(NORM_FLAT_BUF, tpl.pts, 3, 0);
        const adjusted = Math.max(0, dist - (isNormalTall ? 0.025 : 0));
        const prev = dtwBestByGlyph.get(ch);
        if (prev === undefined || adjusted < prev) dtwBestByGlyph.set(ch, adjusted);
      }
    }
  }

  // 3) Fuse neural posterior + structural DTW distance
  const candidates: OfflineGlyphGuess[] = [];
  const seen = new Set<string>();

  if (nn && effectiveNnProbs) {
    for (let k = 0; k < NN_CHAR_INDICES.length; k++) {
      const entry = NN_CHAR_INDICES[k];
      const ch = entry.glyph;
      if (ch in ACCENT_TO_BASE_VOWEL) continue;
      const prob = effectiveNnProbs.get(ch) ?? 0;
      const dtw = dtwBestByGlyph.get(ch);
      if (prob < 0.015 && dtw === undefined) continue;
      // Giant outliers (>2.05x xHeight or >1.96 cap limit) must never classify as capitals or tall digits
      if (isGiantOutlier && ((ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || 'ÀÁÈÉÌÍÒÓÙÚ'.includes(ch))) continue;
      // Closed loops (winding >= 5.2 & closure <= 0.24) cannot match open single curves like 's'/'c'/'r'/'z'/'v'/'w'
      if (isClosedLoop && 'sczrvwniuSCZRVWN'.includes(ch)) continue;
      const nnDist = 0.032 + 0.24 * Math.pow(1 - Math.min(prob, 1), 0.72);
      let fused = dtw !== undefined ? nnDist * 0.74 + Math.min(dtw, 0.30) * 0.26 : nnDist * 0.88 + 0.04;
      if (dtw !== undefined && dtw <= 0.085 && (hasEpsilonMidCusp ? ch === 'e' : dtw <= 0.072 && prob < 0.08) && nnDist - dtw > 0.10) {
        fused = Math.min(fused, dtw + 0.025);
      }
      if (hasEpsilonMidCusp) {
        if (ch === 'c' || ch === 'C' || ch === 'o' || ch === 'O') fused += 0.13;
        else if (ch === 'e') fused -= 0.05;
      }
      const hasPlausibleT =
        (effectiveNnProbs.get('t') ?? 0) >= 0.012 ||
        (dtwBestByGlyph.get('t') ?? 1) <= 0.14;
      if (ch === 'L' && hasPlausibleT && (isCurvedBottomLReject || topo.topWidthRatio > 0.48)) {
        fused += 0.14;
      }
      if (ch === '∫' && !isIntegralEligible) {
        fused += 0.18;
      }
      if (isGiantOutlier && ch === 's' && dtw !== undefined && dtw <= 0.18) {
        fused = Math.min(fused, dtw + 0.03);
      }
      if (isHookedVerticalStem) {
        if (ch === 'c' || ch === 'C') fused += 0.085;
        else if (ch === 't' && isClearlyXHeight) fused += 0.065;
        else if (ch === 'i' && isClearlyXHeight && dtw !== undefined && dtw <= 0.09) fused -= 0.045;
        else if (ch === 'l' && isNormalTall && dtw !== undefined && dtw <= 0.09) fused -= 0.025;
      }
      // Print 'n' (top-left start, drops down-right to baseline) vs 'r' (stops high/mid-right)
      const isPrintNShape =
        isClearlyXHeight &&
        first.y <= minY + 0.32 * h &&
        last.y >= maxY - 0.18 * h &&
        last.x >= minX + 0.55 * w &&
        topo.leftSpineRatio >= 0.18 &&
        topo.vTurns <= 2;
      if (isPrintNShape) {
        if (ch === 'r') fused += 0.09;
        else if (ch === 'n') fused -= 0.035;
      }
      // Capital 'B' (bottom belly returns to left spine) vs 'R' (diagonal leg ends bottom-right)
      if (!isClearlyXHeight && !isGiantOutlier && topo.leftSpineRatio >= 0.20) {
        const returnsToSpineAtBottom = last.x <= minX + 0.44 * w && last.y >= maxY - 0.24 * h;
        const shootsBottomRight = last.x >= maxX - 0.25 * w && last.y >= maxY - 0.22 * h;
        if (returnsToSpineAtBottom && !isClosedLoop) {
          if (ch === 'R') fused += 0.095;
          else if (ch === 'B') fused -= 0.045;
        } else if (shootsBottomRight) {
          if (ch === 'B') fused += 0.075;
          else if (ch === 'R' && isBottomUpR && dtw !== undefined && dtw <= 0.14) {
            fused = Math.min(fused, dtw + 0.02);
          }
        }
        if (isNormalTall && isClosedStrict && topo.hasLeftVerticalWall && (effectiveNnProbs.get('B') ?? 0) < 0.65) {
          if (ch === '0' || ch === 'O') fused += 0.07;
          else if (ch === 'D') fused -= 0.045;
        }
      }
      // 1-stroke hooked ascender+descender 'f' vs 'l' (l sits near baseline; f spans below baseline)
      if (aspect < 0.54 && topAboveBase >= 1.20 && botBelowBase >= 0.26) {
        if (ch === 'l') fused += 0.095;
        else if (ch === 'f' && topo.topWidthRatio >= 0.24) fused -= 0.045;
      }
      const def = GLYPH_TABLE[ch];
      candidates.push({
        glyph: ch,
        role: def?.role ?? 'x_height',
        score: Math.max(0.03, fused),
        heightClass: defaultHeightClassForGlyph(ch),
        nnProb: prob,
      });
      seen.add(ch);
    }
  }

  for (const [ch, dtw] of dtwBestByGlyph.entries()) {
    if (seen.has(ch) || ch in ACCENT_TO_BASE_VOWEL) continue;
    if (isGiantOutlier && ((ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || 'ÀÁÈÉÌÍÒÓÙÚ'.includes(ch))) continue;
    if (isClosedLoop && 'sczrvwniuSCZRVWN'.includes(ch)) continue;
    const def = GLYPH_TABLE[ch];
    const p = effectiveNnProbs?.get(ch) ?? getNnClassProb(nn, ch);
    const exemptMissingNnPenalty =
      '?+=-/∫'.includes(ch) ||
      (ch === '(' && isLeftParenShape) ||
      (ch === ')' && isRightParenShape) ||
      (ch === 'e' && hasEpsilonMidCusp) ||
      (ch === 's' && isGiantOutlier && dtw <= 0.18) ||
      (ch === 'R' && isBottomUpR && dtw <= 0.15) ||
      (ch === 'f' && isNormalTall && isClearlyDescender && relH <= 2.22 && dtw <= 0.14);
    candidates.push({
      glyph: ch,
      role: def?.role ?? 'x_height',
      score: nn && p < 0.01 && !exemptMissingNnPenalty ? dtw + 0.06 : dtw,
      heightClass: defaultHeightClassForGlyph(ch),
      nnProb: p,
    });
  }

  candidates.sort((a, b) => a.score - b.score);
  return candidates;
}

export function pickAcceptedGuess(
  candidates: readonly OfflineGlyphGuess[],
): OfflineGlyphGuess | null {
  if (candidates.length === 0) return null;
  const best = candidates[0];
  if (best.score > 0.255) return null;

  // Reject random zigzags / scribbles where neither neural confidence nor DTW is clear
  const isExemptSymbolOrLoop =
    '()∫/+-=?!.,'.includes(best.glyph) ||
    ('oO0'.includes(best.glyph) && best.score <= 0.24) ||
    (best.glyph === 'R' && best.score <= 0.155) ||
    (best.glyph === 's' && best.score <= 0.18);
  if (!isExemptSymbolOrLoop && (best.nnProb ?? 0) < 0.35 && best.score > 0.16) {
    return null;
  }

  // Ambiguity check when confidence is weak and a distinct letter nearly ties
  if ((best.nnProb ?? 0) < 0.58 && best.score > 0.155 && candidates.length >= 2) {
    const runner = candidates[1];
    const sameBase =
      best.glyph.toLowerCase() === runner.glyph.toLowerCase() ||
      ('oO0'.includes(best.glyph) && 'oO0'.includes(runner.glyph));
    if (!sameBase && runner.score - best.score < 0.022) {
      return null;
    }
  }

  return best;
}

export function classifyStrokeOffline(
  pts: readonly StrokePoint[],
  xHeight: number,
  baselineY: number,
): OfflineGlyphGuess | null {
  return pickAcceptedGuess(classifyStrokeCandidates(pts, xHeight, baselineY));
}
