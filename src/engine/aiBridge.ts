import { boundingBox } from './calligraphy';
import type { AiClusterPayload, AiContextResult, BeautifyStrength, StrokePoint } from './types';

export function buildAiClusterPayload(
  clusterId: number,
  strokes: Array<{ id: number; points: StrokePoint[] }>,
  strength: BeautifyStrength = 'medium',
  aiResult?: AiContextResult,
  aiError?: string,
): AiClusterPayload {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const s of strokes) {
    const [bx0, by0, bx1, by1] = boundingBox(s.points);
    if (bx0 < minX) minX = bx0;
    if (by0 < minY) minY = by0;
    if (bx1 > maxX) maxX = bx1;
    if (by1 > maxY) maxY = by1;
  }

  return {
    protocol: 'caligraph-ai-v1',
    cluster_id: clusterId,
    strength,
    timestamp_ms: Date.now(),
    bounds: {
      min_x: Number((Number.isFinite(minX) ? minX : 0).toFixed(2)),
      min_y: Number((Number.isFinite(minY) ? minY : 0).toFixed(2)),
      max_x: Number((Number.isFinite(maxX) ? maxX : 0).toFixed(2)),
      max_y: Number((Number.isFinite(maxY) ? maxY : 0).toFixed(2)),
    },
    strokes: strokes.map((s) => ({
      id: s.id,
      points: s.points.map((p) => [
        Number(p.x.toFixed(2)),
        Number(p.y.toFixed(2)),
        Number(p.pressure.toFixed(3)),
      ]),
    })),
    ...(aiResult ? { ai_result: aiResult } : {}),
    ...(aiError ? { ai_error: aiError } : {}),
  };
}
