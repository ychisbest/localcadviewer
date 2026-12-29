import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  computeMetricsFromPositions,
  dropToBedPositions,
  encodeBinarySTL,
  estimatePrint,
  formatDistance,
  mirrorPositions,
  parseBinarySTLHeader,
  planeCutPositions,
  rotatePositions,
  scalePositions,
} from '../src/lib/geometryCore.ts';

/** Creates an outward-wound unit cube spanning [0..size] on X, Y, Z. */
function makeBoxPositions(sx = 10, sy = 10, sz = 10) {
  const x0 = 0, x1 = sx;
  const y0 = 0, y1 = sy;
  const z0 = 0, z1 = sz;

  const tris = [
    // +Z front
    x0, y0, z1, x1, y0, z1, x1, y1, z1,
    x0, y0, z1, x1, y1, z1, x0, y1, z1,
    // -Z back
    x1, y0, z0, x0, y0, z0, x0, y1, z0,
    x1, y0, z0, x0, y1, z0, x1, y1, z0,
    // +X right
    x1, y0, z1, x1, y0, z0, x1, y1, z0,
    x1, y0, z1, x1, y1, z0, x1, y1, z1,
    // -X left
    x0, y0, z0, x0, y0, z1, x0, y1, z1,
    x0, y0, z0, x0, y1, z1, x0, y1, z0,
    // +Y top
    x0, y1, z1, x1, y1, z1, x1, y1, z0,
    x0, y1, z1, x1, y1, z0, x0, y1, z0,
    // -Y bottom
    x0, y0, z0, x1, y0, z0, x1, y0, z1,
    x0, y0, z0, x1, y0, z1, x0, y0, z1,
  ];
  return new Float32Array(tris);
}

test('computeMetricsFromPositions calculates exact box volume, area, and bounding box', () => {
  const box = makeBoxPositions(20, 30, 40);
  const m = computeMetricsFromPositions(box);
  assert.equal(m.triangleCount, 12);
  assert.ok(Math.abs(m.sizeX - 20) < 1e-4);
  assert.ok(Math.abs(m.sizeY - 30) < 1e-4);
  assert.ok(Math.abs(m.sizeZ - 40) < 1e-4);
  // 20 * 30 * 40 mm³ = 24,000 mm³ = 24 cm³
  assert.ok(Math.abs(m.volumeCm3 - 24) < 1e-3, `expected 24 cm³, got ${m.volumeCm3}`);
  // 2 * (600 + 800 + 1200) mm² = 5200 mm² = 52 cm²
  assert.ok(Math.abs(m.surfaceAreaCm2 - 52) < 1e-3);
});

test('estimatePrint returns positive PLA weight and time and formats mm/in', () => {
  const m = computeMetricsFromPositions(makeBoxPositions(50, 50, 20));
  const est = estimatePrint(m, 'PLA', 20);
  assert.ok(est.weightGrams > 0 && est.weightGrams < m.volumeCm3 * 1.24 + 0.01);
  assert.ok(est.estimatedMinutes > 0);
  assert.equal(formatDistance(25.4, 'mm'), '25.40 mm');
  assert.equal(formatDistance(25.4, 'in'), '1.000 in');
});

test('scale, rotate, mirror, and dropToBed preserve exact dimensions and outward volume', () => {
  const box = makeBoxPositions(10, 20, 30);
  const scaled = scalePositions(box, 2, 1.5, 1);
  const sm = computeMetricsFromPositions(scaled);
  assert.ok(Math.abs(sm.sizeX - 20) < 1e-4);
  assert.ok(Math.abs(sm.sizeY - 30) < 1e-4);
  assert.ok(Math.abs(sm.sizeZ - 30) < 1e-4);
  assert.ok(Math.abs(sm.volumeCm3 - 18) < 1e-3);

  const rotated = rotatePositions(box, 0, 0, 90);
  const rm = computeMetricsFromPositions(rotated);
  assert.ok(Math.abs(rm.sizeX - 20) < 1e-3);
  assert.ok(Math.abs(rm.sizeY - 10) < 1e-3);

  const mirrored = mirrorPositions(box, 'x');
  const mm = computeMetricsFromPositions(mirrored);
  assert.ok(Math.abs(mm.volumeCm3 - 6) < 1e-3);

  const dropped = dropToBedPositions(rotated);
  const dm = computeMetricsFromPositions(dropped);
  assert.ok(Math.abs(dm.minY) < 1e-4);
});

test('planeCutPositions cleanly cuts and caps box at midpoint with exact half volume', () => {
  const box = makeBoxPositions(20, 20, 20);
  const cut = planeCutPositions(box, {
    axis: 'y',
    offset: 10,
    keep: 'negative',
    cap: true,
  });
  assert.ok(cut.cutSegments >= 4, 'expected cut segments around perimeter');
  assert.ok(cut.cappedTriangles >= 2, 'expected cap triangles to seal cut face');
  const m = computeMetricsFromPositions(cut.positions);
  assert.ok(Math.abs(m.sizeX - 20) < 1e-3);
  assert.ok(Math.abs(m.sizeY - 10) < 1e-3);
  assert.ok(Math.abs(m.sizeZ - 20) < 1e-3);
  // Half of 8 cm³ = 4 cm³
  assert.ok(Math.abs(m.volumeCm3 - 4) < 0.05, `expected ~4 cm³, got ${m.volumeCm3}`);
});

test('encodeBinarySTL writes valid binary STL header and exact triangle byte length', () => {
  const box = makeBoxPositions(10, 10, 10);
  const buf = encodeBinarySTL(box);
  const info = parseBinarySTLHeader(buf);
  assert.equal(info.triangleCount, 12);
  assert.equal(info.validSize, true);
  assert.ok(info.header.includes('localcadviewer.com'));
});
