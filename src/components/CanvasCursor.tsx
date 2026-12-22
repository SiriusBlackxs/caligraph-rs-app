import React from 'react';
import type { CanvasTool, EraserMode } from '../engine/types';

export type PointerProfileMode = 'auto' | 'mouse' | 'tablet';
export type ActivePointerKind = 'mouse' | 'tablet';

const SHAPE_TOOLS = new Set<CanvasTool>(['line', 'arrow', 'rect', 'ellipse']);

interface CanvasCursorProps {
  rootRef: React.RefObject<HTMLDivElement | null>;
  pressureGroupRef: React.RefObject<SVGGElement | null>;
  nibBodyRef: React.RefObject<SVGGElement | null>;
  pointerKind: ActivePointerKind;
  tool: CanvasTool;
  isDark: boolean;
  inkColor: string;
  highlighterColor: string;
  baseWidth: number;
  highlighterWidth?: number;
  eraserMode?: EraserMode;
  eraserRadius?: number;
  zoom: number;
}

/**
 * Hardware-accelerated dual custom pointer overlay rendered directly in the
 * canvas coordinate space with (0, 0) anchored exactly on the contact point.
 * Position, opacity, and live stylus pressure scaling are mutated imperatively
 * via refs so 144Hz pointer moves incur zero React re-renders.
 */
export const CanvasCursor: React.FC<CanvasCursorProps> = React.memo(
  ({
    rootRef,
    pressureGroupRef,
    nibBodyRef,
    pointerKind,
    tool,
    isDark,
    inkColor,
    highlighterColor,
    baseWidth,
    highlighterWidth = 22,
    eraserMode = 'stroke',
    eraserRadius = 16,
    zoom,
  }) => {
    // Primary foreground + subtle contrast halo keep the cursor legible over
    // both empty paper/chalkboard and existing strokes of the same shade.
    const primaryStroke = isDark ? '#f8fafc' : '#18181b';
    const haloStroke = isDark ? 'rgba(12, 14, 19, 0.85)' : 'rgba(255, 255, 255, 0.9)';
    const accent = isDark ? '#fbbf24' : '#d97706';

    const inkRadius = Math.max(2.2, Math.min(9.5, baseWidth * zoom * 0.62));
    const eraseRadius = Math.max(6, Math.min(54, eraserRadius * zoom));
    const isPrecisionEraser = eraserMode === 'precision';
    const hlHalfLen = Math.max(8, Math.min(28, highlighterWidth * zoom * 0.52));
    const hlHalfThick = Math.max(2.6, Math.min(7.5, highlighterWidth * zoom * 0.16));

    const isShape = SHAPE_TOOLS.has(tool);
    const gap = Math.max(5.5, inkRadius + 3.5);
    const armEnd = gap + 7.5;

    return (
      <div
        ref={rootRef}
        aria-hidden="true"
        data-testid="custom-canvas-cursor"
        data-pointer-kind={pointerKind}
        data-cursor-tool={tool}
        className="pointer-events-none absolute top-0 left-0 z-10 will-change-transform"
        style={{
          transform: 'translate3d(-9999px, -9999px, 0)',
          opacity: 0,
          transition: 'opacity 90ms ease-out',
        }}
      >
        <svg
          width="112"
          height="112"
          viewBox="-56 -56 112 112"
          className="overflow-visible -ml-[56px] -mt-[56px] block"
        >
          {pointerKind === 'mouse' ? (
            /* ── MOUSE: Precision Drafting Reticle ─────────────────────────── */
            tool === 'highlighter' ? (
              <g>
                <g transform="rotate(-28)">
                  <rect
                    x={-hlHalfLen}
                    y={-hlHalfThick}
                    width={hlHalfLen * 2}
                    height={hlHalfThick * 2}
                    rx={1.5}
                    fill={highlighterColor}
                    fillOpacity={0.45}
                    stroke={haloStroke}
                    strokeWidth={2.4}
                  />
                  <rect
                    x={-hlHalfLen}
                    y={-hlHalfThick}
                    width={hlHalfLen * 2}
                    height={hlHalfThick * 2}
                    rx={1.5}
                    fill="none"
                    stroke={primaryStroke}
                    strokeOpacity={0.85}
                    strokeWidth={1}
                  />
                </g>
                <circle r={1.6} fill={primaryStroke} stroke={haloStroke} strokeWidth={1.2} />
              </g>
            ) : tool === 'eraser' ? (
              <g>
                <circle
                  r={eraseRadius}
                  fill={
                    isPrecisionEraser
                      ? isDark
                        ? 'rgba(251, 191, 36, 0.12)'
                        : 'rgba(217, 119, 6, 0.10)'
                      : isDark
                        ? 'rgba(248, 250, 252, 0.08)'
                        : 'rgba(24, 24, 27, 0.06)'
                  }
                  stroke={haloStroke}
                  strokeWidth={2.6}
                  strokeDasharray={isPrecisionEraser ? undefined : '4 3'}
                />
                <circle
                  r={eraseRadius}
                  fill="none"
                  stroke={isPrecisionEraser ? accent : primaryStroke}
                  strokeOpacity={0.92}
                  strokeWidth={1.3}
                  strokeDasharray={isPrecisionEraser ? undefined : '4 3'}
                />
                {isPrecisionEraser ? (
                  <circle r={1.6} fill={accent} stroke={haloStroke} strokeWidth={0.9} />
                ) : (
                  <>
                    <path d="M -3.5 0 H 3.5 M 0 -3.5 V 3.5" stroke={haloStroke} strokeWidth={2.4} strokeLinecap="round" />
                    <path d="M -3.5 0 H 3.5 M 0 -3.5 V 3.5" stroke={primaryStroke} strokeWidth={1} strokeLinecap="round" />
                  </>
                )}
              </g>
            ) : isShape ? (
              <g>
                <path
                  d="M -14 0 H -4 M 4 0 H 14 M 0 -14 V -4 M 0 4 V 14"
                  stroke={haloStroke}
                  strokeWidth={3}
                  strokeLinecap="round"
                />
                <path
                  d="M -14 0 H -4 M 4 0 H 14 M 0 -14 V -4 M 0 4 V 14"
                  stroke={primaryStroke}
                  strokeWidth={1.2}
                  strokeLinecap="round"
                />
                <circle r={1.8} fill={accent} stroke={haloStroke} strokeWidth={1} />
              </g>
            ) : (
              /* Pen precision crosshair + ink-thickness core */
              <g>
                <path
                  d={`M ${-armEnd} 0 H ${-gap} M ${gap} 0 H ${armEnd} M 0 ${-armEnd} V ${-gap} M 0 ${gap} V ${armEnd}`}
                  stroke={haloStroke}
                  strokeWidth={2.8}
                  strokeLinecap="round"
                />
                <path
                  d={`M ${-armEnd} 0 H ${-gap} M ${gap} 0 H ${armEnd} M 0 ${-armEnd} V ${-gap} M 0 ${gap} V ${armEnd}`}
                  stroke={primaryStroke}
                  strokeOpacity={0.9}
                  strokeWidth={1.15}
                  strokeLinecap="round"
                />
                <g ref={pressureGroupRef}>
                  <circle
                    r={inkRadius}
                    fill={inkColor}
                    stroke={haloStroke}
                    strokeWidth={1.6}
                  />
                  <circle
                    r={inkRadius}
                    fill="none"
                    stroke={primaryStroke}
                    strokeOpacity={0.55}
                    strokeWidth={0.75}
                  />
                </g>
              </g>
            )
          ) : (
            /* ── GRAPHICS TABLET: Minimal Pressure-Reactive Stylus Nib ─────── */
            tool === 'highlighter' ? (
              <g>
                <g ref={pressureGroupRef}>
                  <g transform="rotate(-28)">
                    <rect
                      x={-hlHalfLen}
                      y={-hlHalfThick}
                      width={hlHalfLen * 2}
                      height={hlHalfThick * 2}
                      rx={hlHalfThick}
                      fill={highlighterColor}
                      fillOpacity={0.38}
                      stroke={highlighterColor}
                      strokeOpacity={0.95}
                      strokeWidth={1.3}
                    />
                  </g>
                </g>
                <g ref={nibBodyRef} style={{ transition: 'opacity 80ms ease-out' }}>
                  <circle r={1.8} fill={primaryStroke} opacity={0.85} />
                </g>
              </g>
            ) : tool === 'eraser' ? (
              <g>
                <g ref={pressureGroupRef}>
                  <circle
                    r={eraseRadius}
                    fill={
                      isPrecisionEraser
                        ? isDark
                          ? 'rgba(251, 191, 36, 0.14)'
                          : 'rgba(217, 119, 6, 0.12)'
                        : isDark
                          ? 'rgba(248, 250, 252, 0.1)'
                          : 'rgba(24, 24, 27, 0.07)'
                    }
                    stroke={haloStroke}
                    strokeWidth={2.5}
                    strokeDasharray={isPrecisionEraser ? undefined : '4 3'}
                  />
                  <circle
                    r={eraseRadius}
                    fill="none"
                    stroke={isPrecisionEraser ? accent : primaryStroke}
                    strokeOpacity={0.9}
                    strokeWidth={1.35}
                    strokeDasharray={isPrecisionEraser ? undefined : '4 3'}
                  />
                </g>
                <g ref={nibBodyRef}>
                  <circle r={isPrecisionEraser ? 1.8 : 2} fill={isPrecisionEraser ? accent : primaryStroke} opacity={0.8} />
                </g>
              </g>
            ) : isShape ? (
              <g>
                <g ref={pressureGroupRef}>
                  <path
                    d="M 0 -7 L 7 0 L 0 7 L -7 0 Z"
                    fill="none"
                    stroke={haloStroke}
                    strokeWidth={2.6}
                  />
                  <path
                    d="M 0 -7 L 7 0 L 0 7 L -7 0 Z"
                    fill="none"
                    stroke={accent}
                    strokeWidth={1.35}
                  />
                </g>
                <circle r={1.6} fill={inkColor} stroke={haloStroke} strokeWidth={0.9} />
              </g>
            ) : (
              /* Pen: pressure-reactive contact ring + subtle floating stylus nib */
              <g>
                <g ref={pressureGroupRef}>
                  <circle
                    r={Math.max(4.5, inkRadius + 2.8)}
                    fill={inkColor}
                    fillOpacity={0.14}
                    stroke={haloStroke}
                    strokeWidth={2.4}
                  />
                  <circle
                    r={Math.max(4.5, inkRadius + 2.8)}
                    fill="none"
                    stroke={accent}
                    strokeOpacity={0.9}
                    strokeWidth={1.25}
                  />
                  <circle
                    r={Math.max(1.8, inkRadius * 0.6)}
                    fill={inkColor}
                    stroke={haloStroke}
                    strokeWidth={0.9}
                  />
                </g>

                {/* Minimal angled stylus nib anchored exactly at (0, 0), fades when touching */}
                <g ref={nibBodyRef} style={{ transition: 'opacity 75ms ease-out' }}>
                  <g transform="rotate(38)">
                    {/* Nib cone touching contact point (0, 0) */}
                    <path
                      d="M 0 0 L -3.6 -9.5 L 3.6 -9.5 Z"
                      fill={isDark ? '#18181b' : '#faf9f5'}
                      stroke={haloStroke}
                      strokeWidth={2.2}
                      strokeLinejoin="round"
                    />
                    <path
                      d="M 0 0 L -3.6 -9.5 L 3.6 -9.5 Z"
                      fill={isDark ? '#e4e4e7' : '#27272a'}
                      stroke={primaryStroke}
                      strokeOpacity={0.9}
                      strokeWidth={0.9}
                      strokeLinejoin="round"
                    />
                    {/* Minimalist short stylus barrel accent */}
                    <rect
                      x={-3.6}
                      y={-21}
                      width={7.2}
                      height={11.5}
                      rx={2}
                      fill={isDark ? '#27272a' : '#f4f4f5'}
                      stroke={primaryStroke}
                      strokeOpacity={0.78}
                      strokeWidth={1}
                    />
                    <rect
                      x={-3.6}
                      y={-12}
                      width={7.2}
                      height={2.4}
                      fill={accent}
                    />
                    {/* Tiny tip dot */}
                    <circle r={1.25} cx={0} cy={0} fill={inkColor} />
                  </g>
                </g>
              </g>
            )
          )}
        </svg>
      </div>
    );
  },
);

CanvasCursor.displayName = 'CanvasCursor';
