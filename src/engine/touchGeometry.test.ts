import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computePinchCameraUpdate,
  computePinchSnapshot,
  shouldRejectPalmTouch,
  snapHighlighterEndpoint,
} from './touchGeometry';

test('computePinchSnapshot and computePinchCameraUpdate keep world midpoint anchored and clamp zoom', () => {
  const prev = computePinchSnapshot({ x: 300, y: 200 }, { x: 500, y: 200 });
  assert.equal(prev.dist, 200);
  assert.deepEqual({ x: prev.midX, y: prev.midY }, { x: 400, y: 200 });

  const next = computePinchSnapshot({ x: 250, y: 250 }, { x: 650, y: 250 });
  const prevZoom = 1;
  const prevPan = { x: 20, y: -10 };
  const updated = computePinchCameraUpdate(prev, next, 0, 0, 800, 600, prevZoom, prevPan);
  assert.equal(updated.zoom, 2);

  // World point under previous midpoint must match world point under new midpoint
  const prevWorldX = (prev.midX - 400 - prevPan.x) / prevZoom;
  const prevWorldY = (prev.midY - 300 - prevPan.y) / prevZoom;
  const nextWorldX = (next.midX - 400 - updated.pan.x) / updated.zoom;
  const nextWorldY = (next.midY - 300 - updated.pan.y) / updated.zoom;
  assert.ok(Math.abs(prevWorldX - nextWorldX) < 1e-9);
  assert.ok(Math.abs(prevWorldY - nextWorldY) < 1e-9);

  // Clamps zoom upper & lower bounds
  const zoomedMax = computePinchCameraUpdate(
    prev,
    computePinchSnapshot({ x: 0, y: 0 }, { x: 4000, y: 0 }),
    0,
    0,
    800,
    600,
    2,
    { x: 0, y: 0 },
  );
  assert.equal(zoomedMax.zoom, 4);

  const zoomedMin = computePinchCameraUpdate(
    prev,
    computePinchSnapshot({ x: 0, y: 0 }, { x: 1, y: 0 }),
    0,
    0,
    800,
    600,
    1,
    { x: 0, y: 0 },
  );
  assert.equal(zoomedMin.zoom, 0.25);
});

test('shouldRejectPalmTouch rejects recent/active pen palms while allowing 2nd finger pinch', () => {
  assert.equal(shouldRejectPalmTouch(1000, 850, false, 0), true);
  assert.equal(shouldRejectPalmTouch(1000, 850, false, 1), true);
  assert.equal(shouldRejectPalmTouch(1200, 800, true, 0), true);
  assert.equal(shouldRejectPalmTouch(1200, 800, true, 1), false);
  assert.equal(shouldRejectPalmTouch(1200, 0, false, 0), false);
});

test('snapHighlighterEndpoint snaps horizontal, snaps vertical, and keeps diagonal free', () => {
  assert.deepEqual(snapHighlighterEndpoint({ x: 100, y: 100 }, { x: 300, y: 120 }), {
    x: 300,
    y: 100,
  });
  assert.deepEqual(snapHighlighterEndpoint({ x: 100, y: 100 }, { x: 115, y: 300 }), {
    x: 100,
    y: 300,
  });
  assert.deepEqual(snapHighlighterEndpoint({ x: 100, y: 100 }, { x: 250, y: 250 }), {
    x: 250,
    y: 250,
  });
});
