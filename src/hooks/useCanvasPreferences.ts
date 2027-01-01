import { useCallback, useRef, useState } from 'react';
import type { PointerProfileMode } from '../components/CanvasCursor';
import {
  MAX_RECENT_COLORS,
  clampHighlighterOpacity,
  readPreference,
  writePreference,
} from '../engine/preferences';
import type { ArrowStyle, EraserMode, PressureCurveMode, StrokeLineStyle } from '../engine/types';

interface UseCanvasPreferencesOptions {
  onSnapDisabled?: () => void;
  onMarkDirty?: () => void;
  onExplicitPointerProfile?: () => void;
}

export function useCanvasPreferences(options: UseCanvasPreferencesOptions = {}) {
  const onSnapDisabledRef = useRef(options.onSnapDisabled);
  onSnapDisabledRef.current = options.onSnapDisabled;
  const onMarkDirtyRef = useRef(options.onMarkDirty);
  onMarkDirtyRef.current = options.onMarkDirty;
  const onExplicitPointerProfileRef = useRef(options.onExplicitPointerProfile);
  onExplicitPointerProfileRef.current = options.onExplicitPointerProfile;

  const [eraserMode, setEraserMode] = useState<EraserMode>(() => readPreference('eraserMode'));
  const [eraserRadius, setEraserRadius] = useState<number>(() => readPreference('eraserRadius'));
  const [highlighterWidth, setHighlighterWidth] = useState<number>(() =>
    readPreference('highlighterWidth'),
  );
  const [highlighterOpacity, setHighlighterOpacity] = useState<number>(() =>
    readPreference('highlighterOpacity'),
  );
  const [penLineStyle, setPenLineStyle] = useState<StrokeLineStyle>(() =>
    readPreference('penLineStyle'),
  );
  const [arrowStyle, setArrowStyle] = useState<ArrowStyle>(() => readPreference('arrowStyle'));
  const [snapGuidesEnabled, setSnapGuidesEnabled] = useState<boolean>(() =>
    readPreference('snapGuides'),
  );
  const [recentColors, setRecentColors] = useState<string[]>(() => readPreference('recentColors'));
  const [pointerProfile, setPointerProfile] = useState<PointerProfileMode>(() =>
    readPreference('pointerProfile'),
  );
  const [pressureCurve, setPressureCurve] = useState<PressureCurveMode>(() =>
    readPreference('pressureCurve'),
  );

  const handlePressureCurveChange = useCallback((next: PressureCurveMode) => {
    setPressureCurve(next);
    writePreference('pressureCurve', next);
  }, []);

  const handlePointerProfileChange = useCallback((next: PointerProfileMode) => {
    setPointerProfile(next);
    if (next !== 'auto') onExplicitPointerProfileRef.current?.();
    writePreference('pointerProfile', next);
  }, []);

  const handleHighlighterWidthChange = useCallback((w: number) => {
    setHighlighterWidth(w);
    writePreference('highlighterWidth', w);
  }, []);

  const handleEraserModeChange = useCallback((nextMode: EraserMode) => {
    setEraserMode(nextMode);
    writePreference('eraserMode', nextMode);
  }, []);

  const handleEraserRadiusChange = useCallback((radius: number) => {
    setEraserRadius(radius);
    writePreference('eraserRadius', radius);
  }, []);

  const handleHighlighterOpacityChange = useCallback((op: number) => {
    const clamped = clampHighlighterOpacity(op);
    setHighlighterOpacity(clamped);
    writePreference('highlighterOpacity', clamped);
  }, []);

  const handlePenLineStyleChange = useCallback((style: StrokeLineStyle) => {
    setPenLineStyle(style);
    writePreference('penLineStyle', style);
  }, []);

  const handleArrowStyleChange = useCallback((next: ArrowStyle) => {
    setArrowStyle(next);
    writePreference('arrowStyle', next);
  }, []);

  const handleSnapGuidesChange = useCallback((enabled: boolean) => {
    setSnapGuidesEnabled(enabled);
    if (!enabled) onSnapDisabledRef.current?.();
    writePreference('snapGuides', enabled);
    onMarkDirtyRef.current?.();
  }, []);

  const recentColorsRef = useRef(recentColors);
  recentColorsRef.current = recentColors;

  const rememberRecentColor = useCallback((normalized: string) => {
    const prev = recentColorsRef.current;
    const next = [normalized, ...prev.filter((c) => c.toLowerCase() !== normalized)].slice(
      0,
      MAX_RECENT_COLORS,
    );
    recentColorsRef.current = next;
    writePreference('recentColors', next);
    setRecentColors(next);
  }, []);

  return {
    eraserMode,
    eraserRadius,
    highlighterWidth,
    highlighterOpacity,
    penLineStyle,
    arrowStyle,
    snapGuidesEnabled,
    recentColors,
    pointerProfile,
    pressureCurve,
    handlePressureCurveChange,
    handlePointerProfileChange,
    handleHighlighterWidthChange,
    handleEraserModeChange,
    handleEraserRadiusChange,
    handleHighlighterOpacityChange,
    handlePenLineStyleChange,
    handleArrowStyleChange,
    handleSnapGuidesChange,
    rememberRecentColor,
  };
}
