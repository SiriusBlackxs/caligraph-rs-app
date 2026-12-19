import { beautifyCluster } from './calligraphy';
import type { BeautifyStrength, CanvasBackground, CanvasStroke, StrokePoint } from './types';

function makeWavePoints(
  pts: Array<[number, number, number]>,
  jitterAmp = 1.4,
): StrokePoint[] {
  return pts.map(([x, y, p], idx) => ({
    x: x + (idx % 2 === 0 ? jitterAmp * 0.4 : -jitterAmp * 0.4),
    y: y + Math.sin(idx * 1.9) * jitterAmp,
    pressure: p,
    t_s: idx * 0.012,
  }));
}

export function createDemoStrokes(
  bg: CanvasBackground,
  strength: BeautifyStrength = 'medium',
): CanvasStroke[] {
  const ink = bg === 'dark' ? '#f4f4f5' : '#18181b';
  const accent = bg === 'dark' ? '#f59e0b' : '#b45309';

  // Handwritten "f(x) = ∫ e^(-t) dt" style calligraphic demo + freehand arrow
  const rawSamples: Array<{
    id: number;
    mode: 'calligraphy' | 'freehand';
    color: string;
    baseWidth: number;
    pts: StrokePoint[];
  }> = [
    // 'f' stem & crossbar
    {
      id: 1,
      mode: 'calligraphy',
      color: ink,
      baseWidth: 3.4,
      pts: makeWavePoints([
        [-220, -40, 0.35],
        [-208, -72, 0.55],
        [-214, -18, 0.82],
        [-224, 38, 0.78],
        [-234, 66, 0.42],
      ]),
    },
    {
      id: 2,
      mode: 'calligraphy',
      color: ink,
      baseWidth: 3.4,
      pts: makeWavePoints([
        [-238, -14, 0.42],
        [-216, -16, 0.75],
        [-194, -18, 0.45],
      ]),
    },
    // '(x)'
    {
      id: 3,
      mode: 'calligraphy',
      color: ink,
      baseWidth: 3.2,
      pts: makeWavePoints([
        [-174, -46, 0.44],
        [-184, -14, 0.76],
        [-182, 16, 0.72],
        [-170, 38, 0.42],
      ]),
    },
    {
      id: 4,
      mode: 'calligraphy',
      color: ink,
      baseWidth: 3.2,
      pts: makeWavePoints([
        [-154, -22, 0.52],
        [-138, 0, 0.78],
        [-122, 24, 0.48],
      ]),
    },
    {
      id: 5,
      mode: 'calligraphy',
      color: ink,
      baseWidth: 3.2,
      pts: makeWavePoints([
        [-124, -22, 0.48],
        [-139, 0, 0.74],
        [-156, 24, 0.46],
      ]),
    },
    {
      id: 6,
      mode: 'calligraphy',
      color: ink,
      baseWidth: 3.2,
      pts: makeWavePoints([
        [-106, -46, 0.44],
        [-96, -14, 0.76],
        [-98, 16, 0.72],
        [-110, 38, 0.42],
      ]),
    },
    // '='
    {
      id: 7,
      mode: 'calligraphy',
      color: ink,
      baseWidth: 3.2,
      pts: makeWavePoints([
        [-72, -10, 0.52],
        [-40, -11, 0.68],
      ]),
    },
    {
      id: 8,
      mode: 'calligraphy',
      color: ink,
      baseWidth: 3.2,
      pts: makeWavePoints([
        [-72, 8, 0.52],
        [-40, 7, 0.68],
      ]),
    },
    // Integral sign ∫
    {
      id: 9,
      mode: 'calligraphy',
      color: accent,
      baseWidth: 3.8,
      pts: makeWavePoints([
        [10, -76, 0.38],
        [-4, -84, 0.58],
        [-12, -52, 0.85],
        [-16, 4, 0.92],
        [-22, 58, 0.82],
        [-32, 78, 0.54],
        [-44, 72, 0.36],
      ]),
    },
    // 'e' + 'dt'
    {
      id: 10,
      mode: 'calligraphy',
      color: ink,
      baseWidth: 3.2,
      pts: makeWavePoints([
        [24, 2, 0.48],
        [48, -4, 0.72],
        [52, -20, 0.62],
        [32, -22, 0.78],
        [22, 0, 0.82],
        [36, 22, 0.68],
        [62, 16, 0.45],
      ]),
    },
    // Freehand diagram underline arrow (preserved untouched in Freehand mode)
    {
      id: 11,
      mode: 'freehand',
      color: accent,
      baseWidth: 2.6,
      pts: [
        { x: -225, y: 112, pressure: 0.55, t_s: 0.0 },
        { x: -110, y: 112, pressure: 0.65, t_s: 0.03 },
        { x: 15, y: 110, pressure: 0.68, t_s: 0.06 },
        { x: 110, y: 106, pressure: 0.55, t_s: 0.09 },
      ],
    },
    {
      id: 12,
      mode: 'freehand',
      color: accent,
      baseWidth: 2.6,
      pts: [
        { x: 96, y: 96, pressure: 0.6, t_s: 0.1 },
        { x: 112, y: 106, pressure: 0.75, t_s: 0.12 },
        { x: 94, y: 118, pressure: 0.55, t_s: 0.14 },
      ],
    },
  ];

  const calligraphyGroup = rawSamples
    .filter((s) => s.mode === 'calligraphy')
    .map((s) => ({ id: s.id, points: s.pts }));
  const beautifiedMap = new Map(
    beautifyCluster(calligraphyGroup, strength).map((item) => [item.id, item.points]),
  );

  return rawSamples.map((s) => {
    const beautified = beautifiedMap.get(s.id);
    return {
      id: s.id,
      mode: s.mode,
      tool: 'pen',
      color: s.color,
      baseWidth: s.baseWidth,
      rawPoints: s.pts,
      displayPoints: beautified ?? s.pts,
      isBeautified: Boolean(beautified),
      deleted: false,
      clusterId: s.mode === 'calligraphy' ? 1 : undefined,
      usedSyntheticPressure: true,
    };
  });
}
