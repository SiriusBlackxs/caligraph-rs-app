export type DrawMode = 'calligraphy' | 'freehand';

export type BeautifyStrength = 'weak' | 'medium' | 'strong';

export type GlyphRole =
  | 'x_height'
  | 'ascender'
  | 'descender'
  | 'cap'
  | 'operator'
  | 'accent_dot'
  | 'diagram';

export interface StrokeSemanticHint {
  id: number;
  glyph?: string;
  role: GlyphRole;
  oversizedOrMisplaced?: boolean;
  targetHeightRatio?: number;
}

interface AiContextStrokeCorrection {
  id: number;
  glyph: string;
  role: GlyphRole;
  oversized_or_misplaced: boolean;
  target_height_ratio: number;
}

interface AiRecognizedWord {
  text: string;
  stroke_ids: number[];
  is_diagram?: boolean;
}

export interface AiContextResult {
  cluster_id: number;
  recognized_text: string;
  context_type: 'word' | 'math' | 'note' | 'diagram';
  notes?: string;
  words?: AiRecognizedWord[];
  stroke_corrections: AiContextStrokeCorrection[];
}

export type CanvasTool =
  | 'pen'
  | 'highlighter'
  | 'text'
  | 'eraser'
  | 'select'
  | 'line'
  | 'arrow'
  | 'rect'
  | 'ellipse'
  | 'pan';

export type PressureCurveMode = 'soft' | 'normal' | 'firm';

type StrokeTool = 'pen' | 'highlighter';

export type CanvasBackground = 'dark' | 'paper' | 'dotted' | 'lined' | 'graph';

export interface StrokePoint {
  x: number;
  y: number;
  pressure: number;
  t_s: number;
}

export type NoteFontStyle = 'caveat' | 'kalam' | 'cormorant';

export interface SmartNote {
  id: number;
  clusterId: number;
  text: string;
  x: number;
  y: number;
  fontSize: number;
  maxWidth: number;
  angleRad: number;
  color: string;
  sourceStrokeIds: number[];
  isMath?: boolean;
}

export interface CanvasStroke {
  id: number;
  mode: DrawMode;
  tool?: StrokeTool;
  color: string;
  baseWidth: number;
  rawPoints: StrokePoint[];
  displayPoints: StrokePoint[];
  isBeautified: boolean;
  deleted: boolean;
  clusterId?: number;
  autoSpawned?: boolean;
  usedSyntheticPressure: boolean;
  semanticHint?: StrokeSemanticHint;
}

export type HistoryAction =
  | { type: 'add_stroke'; id: number }
  | { type: 'delete_strokes'; ids: number[] }
  | { type: 'add_smart_note'; note: SmartNote }
  | { type: 'delete_smart_note'; note: SmartNote; sourceIds: number[] }
  | { type: 'move_strokes'; ids: number[]; dx: number; dy: number }
  | {
      type: 'beautify_cluster';
      clusterId: number;
      changes: Array<{
        id: number;
        rawPoints: StrokePoint[];
        beautifiedPoints: StrokePoint[];
      }>;
      spawnedStrokes?: CanvasStroke[];
    };

export interface NotebookPage {
  id: string;
  title: string;
  strokes: CanvasStroke[];
  smartNotes: SmartNote[];
}

export interface Notebook {
  id: string;
  title: string;
  updatedAt: number;
  background: CanvasBackground;
  mode: DrawMode;
  strength: BeautifyStrength;
  noteStyle: NoteFontStyle;
  showOriginalInk: boolean;
  pages: NotebookPage[];
}

export interface AiClusterPayload {
  protocol: 'caligraph-ai-v1';
  cluster_id: number;
  strength: BeautifyStrength;
  timestamp_ms: number;
  bounds: { min_x: number; min_y: number; max_x: number; max_y: number };
  strokes: Array<{
    id: number;
    points: Array<[number, number, number]>;
  }>;
  ai_result?: AiContextResult;
  ai_error?: string;
}
