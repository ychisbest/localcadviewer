export type Axis = 'x' | 'y' | 'z';
export type Unit = 'mm' | 'in';
export type FilamentMaterial = 'PLA' | 'PETG' | 'ABS';

export const MM_PER_INCH = 25.4;

export const FILAMENT_DENSITY_G_CM3: Record<FilamentMaterial, number> = {
  PLA: 1.24,
  PETG: 1.27,
  ABS: 1.04,
};

export interface MeshMetrics {
  sizeX: number; // mm
  sizeY: number; // mm
  sizeZ: number; // mm
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
  triangleCount: number;
  volumeCm3: number;
  surfaceAreaCm2: number;
}

export interface PrintEstimate {
  material: FilamentMaterial;
  infillPercent: number;
  weightGrams: number;
  estimatedMinutes: number;
  formattedTime: string;
}

export function formatDim(mm: number, unit: Unit): string {
  if (unit === 'in') {
    return (mm / MM_PER_INCH).toFixed(2);
  }
  return mm >= 100 ? mm.toFixed(1) : mm.toFixed(1);
}

export function formatUnitLabel(unit: Unit): string {
  return unit === 'in' ? 'in' : 'mm';
}

export function formatDimensionsTriple(
  sizeX: number,
  sizeY: number,
  sizeZ: number,
  unit: Unit,
): string {
  return `${formatDim(sizeX, unit)} × ${formatDim(sizeY, unit)} × ${formatDim(sizeZ, unit)} ${unit}`;
}

export function formatDistance(mm: number, unit: Unit): string {
  if (unit === 'in') {
    return `${(mm / MM_PER_INCH).toFixed(3)} in`;
  }
  return `${mm.toFixed(2)} mm`;
}

export function computeMetricsFromPositions(positions: Float32Array | number[]): MeshMetrics {
  const len = positions.length;
  const triCount = Math.floor(len / 9);
  if (triCount === 0) {
    return {
      sizeX: 0,
      sizeY: 0,
      sizeZ: 0,
      minX: 0,
      minY: 0,
      minZ: 0,
      maxX: 0,
      maxY: 0,
      maxZ: 0,
      triangleCount: 0,
      volumeCm3: 0,
      surfaceAreaCm2: 0,
    };
  }

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let signedVolMm3 = 0;
  let areaMm2 = 0;

  for (let i = 0; i < triCount * 9; i += 9) {
    const ax = positions[i];
    const ay = positions[i + 1];
    const az = positions[i + 2];
    const bx = positions[i + 3];
    const by = positions[i + 4];
    const bz = positions[i + 5];
    const cx = positions[i + 6];
    const cy = positions[i + 7];
    const cz = positions[i + 8];

    if (ax < minX) minX = ax;
    if (bx < minX) minX = bx;
    if (cx < minX) minX = cx;
    if (ax > maxX) maxX = ax;
    if (bx > maxX) maxX = bx;
    if (cx > maxX) maxX = cx;

    if (ay < minY) minY = ay;
    if (by < minY) minY = by;
    if (cy < minY) minY = cy;
    if (ay > maxY) maxY = ay;
    if (by > maxY) maxY = by;
    if (cy > maxY) maxY = cy;

    if (az < minZ) minZ = az;
    if (bz < minZ) minZ = bz;
    if (cz < minZ) minZ = cz;
    if (az > maxZ) maxZ = az;
    if (bz > maxZ) maxZ = bz;
    if (cz > maxZ) maxZ = cz;

    // Tetrahedron signed volume: dot(a, cross(b, c)) / 6
    const bcyX = by * cz - bz * cy;
    const bcyY = bz * cx - bx * cz;
    const bcyZ = bx * cy - by * cx;
    signedVolMm3 += (ax * bcyX + ay * bcyY + az * bcyZ) / 6;

    // Triangle area: 0.5 * |cross(b - a, c - a)|
    const abx = bx - ax;
    const aby = by - ay;
    const abz = bz - az;
    const acx = cx - ax;
    const acy = cy - ay;
    const acz = cz - az;
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    areaMm2 += 0.5 * Math.sqrt(nx * nx + ny * ny + nz * nz);
  }

  return {
    sizeX: Math.max(0, maxX - minX),
    sizeY: Math.max(0, maxY - minY),
    sizeZ: Math.max(0, maxZ - minZ),
    minX,
    minY,
    minZ,
    maxX,
    maxY,
    maxZ,
    triangleCount: triCount,
    volumeCm3: Math.abs(signedVolMm3) / 1000,
    surfaceAreaCm2: areaMm2 / 100,
  };
}

export function estimatePrint(
  metrics: MeshMetrics,
  material: FilamentMaterial = 'PLA',
  infillPercent = 20,
): PrintEstimate {
  const clampedInfill = Math.max(0, Math.min(100, infillPercent));
  const density = FILAMENT_DENSITY_G_CM3[material];

  // Practical shell + infill model:
  // ~1.2 mm outer wall shell approximation capped at solid volume.
  const shellVolCm3 = Math.min(metrics.volumeCm3, metrics.surfaceAreaCm2 * 0.12);
  const innerVolCm3 = Math.max(0, metrics.volumeCm3 - shellVolCm3);
  const effectiveVolCm3 = shellVolCm3 + innerVolCm3 * (clampedInfill / 100);

  const weightGrams = effectiveVolCm3 * density;
  // ~12 cm³/hour practical average FDM volumetric speed (including travel/layers)
  const rawMinutes = effectiveVolCm3 > 0 ? Math.max(8, Math.round((effectiveVolCm3 / 11.5) * 60)) : 0;
  const hrs = Math.floor(rawMinutes / 60);
  const mins = rawMinutes % 60;
  const formattedTime = hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;

  return {
    material,
    infillPercent: clampedInfill,
    weightGrams,
    estimatedMinutes: rawMinutes,
    formattedTime,
  };
}

export function scalePositions(
  positions: Float32Array,
  sx: number,
  sy: number,
  sz: number,
): Float32Array {
  const out = new Float32Array(positions.length);
  const negFlip = sx * sy * sz < 0;
  for (let i = 0; i < positions.length; i += 9) {
    out[i] = positions[i] * sx;
    out[i + 1] = positions[i + 1] * sy;
    out[i + 2] = positions[i + 2] * sz;
    if (negFlip) {
      // Swap vertex 1 and 2 to keep outward winding
      out[i + 3] = positions[i + 6] * sx;
      out[i + 4] = positions[i + 7] * sy;
      out[i + 5] = positions[i + 8] * sz;
      out[i + 6] = positions[i + 3] * sx;
      out[i + 7] = positions[i + 4] * sy;
      out[i + 8] = positions[i + 5] * sz;
    } else {
      out[i + 3] = positions[i + 3] * sx;
      out[i + 4] = positions[i + 4] * sy;
      out[i + 5] = positions[i + 5] * sz;
      out[i + 6] = positions[i + 6] * sx;
      out[i + 7] = positions[i + 7] * sy;
      out[i + 8] = positions[i + 8] * sz;
    }
  }
  return out;
}

export function rotatePositions(
  positions: Float32Array,
  degX: number,
  degY: number,
  degZ: number,
): Float32Array {
  const rx = (degX * Math.PI) / 180;
  const ry = (degY * Math.PI) / 180;
  const rz = (degZ * Math.PI) / 180;
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);

  const out = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    let x = positions[i];
    let y = positions[i + 1];
    let z = positions[i + 2];

    // Rotate X
    let ny = y * cx - z * sx;
    let nz = y * sx + z * cx;
    y = ny;
    z = nz;

    // Rotate Y
    let nx = x * cy + z * sy;
    nz = -x * sy + z * cy;
    x = nx;
    z = nz;

    // Rotate Z
    nx = x * cz - y * sz;
    ny = x * sz + y * cz;
    x = nx;
    y = ny;

    out[i] = x;
    out[i + 1] = y;
    out[i + 2] = z;
  }
  return out;
}

export function mirrorPositions(positions: Float32Array, axis: Axis): Float32Array {
  return scalePositions(
    positions,
    axis === 'x' ? -1 : 1,
    axis === 'y' ? -1 : 1,
    axis === 'z' ? -1 : 1,
  );
}

export function dropToBedPositions(positions: Float32Array): Float32Array {
  if (positions.length < 3) return new Float32Array(positions);
  let minY = Infinity;
  for (let i = 1; i < positions.length; i += 3) {
    if (positions[i] < minY) minY = positions[i];
  }
  const out = new Float32Array(positions);
  for (let i = 1; i < out.length; i += 3) {
    out[i] -= minY;
  }
  return out;
}

type Vec2 = [number, number];
type Vec3 = [number, number, number];

function axisIndex(axis: Axis): 0 | 1 | 2 {
  return axis === 'x' ? 0 : axis === 'y' ? 1 : 2;
}

// Right-handed 2D basis (u, v) for plane orthogonal to axis:
// x-plane: u = z, v = y  (u x v = x? Wait: z x y = -x; use u = y, v = z so u x v = +x)
// y-plane: u = z, v = x  (z x x = +y)
// z-plane: u = x, v = y  (x x y = +z)
function to2D(p: Vec3, axis: Axis): Vec2 {
  if (axis === 'x') return [p[1], p[2]];
  if (axis === 'y') return [p[2], p[0]];
  return [p[0], p[1]];
}

function from2D(u: number, v: number, offset: number, axis: Axis): Vec3 {
  if (axis === 'x') return [offset, u, v];
  if (axis === 'y') return [v, offset, u];
  return [u, v, offset];
}

function polygonArea2D(pts: Vec2[]): number {
  let area = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    area += (pts[j][0] + pts[i][0]) * (pts[j][1] - pts[i][1]);
  }
  return -area * 0.5;
}

function pointInPolygon2D(pt: Vec2, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1];
    const xj = poly[j][0], yj = poly[j][1];
    const intersect =
      yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi + 1e-18) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function cross2D(a: Vec2, b: Vec2, c: Vec2): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function defaultTriangulateWithHoles(contour: Vec2[], holes: Vec2[][]): number[][] {
  // Simple robust ear-clipping after normalizing contour CCW; ignores holes only if bridge fails.
  const pts: Vec2[] = contour.slice();
  if (polygonArea2D(pts) < 0) pts.reverse();

  // Basic hole bridging for common ring/bore cross-sections
  for (const rawHole of holes) {
    const hole = rawHole.slice();
    if (polygonArea2D(hole) > 0) hole.reverse();
    if (hole.length < 3) continue;
    let maxIdx = 0;
    for (let i = 1; i < hole.length; i++) {
      if (hole[i][0] > hole[maxIdx][0]) maxIdx = i;
    }
    const hx = hole[maxIdx][0];
    const hy = hole[maxIdx][1];
    let bestOuterIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < pts.length; i++) {
      if (pts[i][0] >= hx - 1e-6) {
        const d = (pts[i][0] - hx) ** 2 + (pts[i][1] - hy) ** 2;
        if (d < bestDist) {
          bestDist = d;
          bestOuterIdx = i;
        }
      }
    }
    const merged: Vec2[] = [];
    for (let i = 0; i <= bestOuterIdx; i++) merged.push(pts[i]);
    for (let i = 0; i <= hole.length; i++) merged.push(hole[(maxIdx + i) % hole.length]);
    for (let i = bestOuterIdx; i < pts.length; i++) merged.push(pts[i]);
    pts.length = 0;
    pts.push(...merged);
  }

  const allPts = pts;
  const indices = allPts.map((_, i) => i);
  const tris: number[][] = [];
  let guard = indices.length * indices.length + 10;

  while (indices.length > 3 && guard-- > 0) {
    let clipped = false;
    for (let i = 0; i < indices.length; i++) {
      const i0 = indices[(i + indices.length - 1) % indices.length];
      const i1 = indices[i];
      const i2 = indices[(i + 1) % indices.length];
      const a = allPts[i0], b = allPts[i1], c = allPts[i2];
      if (cross2D(a, b, c) <= 1e-9) continue;
      let contains = false;
      for (let k = 0; k < indices.length; k++) {
        const ik = indices[k];
        if (ik === i0 || ik === i1 || ik === i2) continue;
        const p = allPts[ik];
        const c1 = cross2D(a, b, p);
        const c2 = cross2D(b, c, p);
        const c3 = cross2D(c, a, p);
        if (c1 >= -1e-9 && c2 >= -1e-9 && c3 >= -1e-9) {
          contains = true;
          break;
        }
      }
      if (!contains) {
        tris.push([i0, i1, i2]);
        indices.splice(i, 1);
        clipped = true;
        break;
      }
    }
    if (!clipped) break;
  }
  if (indices.length === 3) tris.push([indices[0], indices[1], indices[2]]);
  return tris;
}

function quantKey(p: Vec2): string {
  return `${Math.round(p[0] * 1000)},${Math.round(p[1] * 1000)}`;
}

function stitchSegmentsToLoops(segments: Array<[Vec2, Vec2]>): Vec2[][] {
  if (segments.length === 0) return [];
  const adj = new Map<string, Array<{ segIdx: number; end: Vec2; used: boolean }>>();
  const segObjs = segments.map((s) => ({ a: s[0], b: s[1], used: false }));

  const addAdj = (k: string, segIdx: number, end: Vec2) => {
    let list = adj.get(k);
    if (!list) {
      list = [];
      adj.set(k, list);
    }
    list.push({ segIdx, end, used: false });
  };

  segObjs.forEach((s, idx) => {
    if (quantKey(s.a) === quantKey(s.b)) {
      s.used = true;
      return;
    }
    addAdj(quantKey(s.a), idx, s.b);
    addAdj(quantKey(s.b), idx, s.a);
  });

  const loops: Vec2[][] = [];
  for (let i = 0; i < segObjs.length; i++) {
    if (segObjs[i].used) continue;
    segObjs[i].used = true;
    const loop: Vec2[] = [segObjs[i].a, segObjs[i].b];
    const startKey = quantKey(segObjs[i].a);
    let cur = segObjs[i].b;
    let curKey = quantKey(cur);
    let steps = 0;

    while (curKey !== startKey && steps++ < segments.length + 5) {
      const nextList = adj.get(curKey);
      if (!nextList) break;
      let foundNext: Vec2 | null = null;
      for (const cand of nextList) {
        if (!segObjs[cand.segIdx].used) {
          segObjs[cand.segIdx].used = true;
          foundNext = cand.end;
          break;
        }
      }
      if (!foundNext) break;
      cur = foundNext;
      curKey = quantKey(cur);
      if (curKey !== startKey) loop.push(cur);
    }

    if (loop.length >= 3 && Math.abs(polygonArea2D(loop)) > 1e-6) {
      loops.push(loop);
    }
  }
  return loops;
}

export interface PlaneCutOptions {
  axis: Axis;
  offset: number;
  keep: 'positive' | 'negative';
  cap?: boolean;
  triangulate?: (contour: Vec2[], holes: Vec2[][]) => number[][];
}

export interface PlaneCutResult {
  positions: Float32Array;
  cutSegments: number;
  cappedTriangles: number;
}

export function planeCutPositions(
  positions: Float32Array,
  options: PlaneCutOptions,
): PlaneCutResult {
  const { axis, offset, keep, cap = true } = options;
  const idx = axisIndex(axis);
  const sign = keep === 'positive' ? 1 : -1;
  const eps = 1e-5;

  const out: number[] = [];
  const rawSegments: Array<[Vec2, Vec2]> = [];

  const pushTri = (a: Vec3, b: Vec3, c: Vec3) => {
    out.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  };

  const interp = (a: Vec3, b: Vec3, da: number, db: number): Vec3 => {
    const t = da / (da - db);
    return [
      a[0] + (b[0] - a[0]) * t,
      a[1] + (b[1] - a[1]) * t,
      a[2] + (b[2] - a[2]) * t,
    ];
  };

  for (let i = 0; i < positions.length; i += 9) {
    const v0: Vec3 = [positions[i], positions[i + 1], positions[i + 2]];
    const v1: Vec3 = [positions[i + 3], positions[i + 4], positions[i + 5]];
    const v2: Vec3 = [positions[i + 6], positions[i + 7], positions[i + 8]];

    const d0 = (v0[idx] - offset) * sign;
    const d1 = (v1[idx] - offset) * sign;
    const d2 = (v2[idx] - offset) * sign;

    const k0 = d0 >= -eps;
    const k1 = d1 >= -eps;
    const k2 = d2 >= -eps;
    const keptCount = (k0 ? 1 : 0) + (k1 ? 1 : 0) + (k2 ? 1 : 0);

    if (keptCount === 3) {
      pushTri(v0, v1, v2);
      // If an edge lies right on the cut plane, collect it
      if (Math.abs(d0) <= eps && Math.abs(d1) <= eps) rawSegments.push([to2D(v0, axis), to2D(v1, axis)]);
      if (Math.abs(d1) <= eps && Math.abs(d2) <= eps) rawSegments.push([to2D(v1, axis), to2D(v2, axis)]);
      if (Math.abs(d2) <= eps && Math.abs(d0) <= eps) rawSegments.push([to2D(v2, axis), to2D(v0, axis)]);
      continue;
    }
    if (keptCount === 0) continue;

    // Rotate vertex list so `a` is the lone vertex on its side
    let a: Vec3, b: Vec3, c: Vec3, da: number, db: number, dc: number;
    let aKept: boolean;
    if (keptCount === 1) {
      aKept = true;
      if (k0) {
        [a, b, c, da, db, dc] = [v0, v1, v2, d0, d1, d2];
      } else if (k1) {
        [a, b, c, da, db, dc] = [v1, v2, v0, d1, d2, d0];
      } else {
        [a, b, c, da, db, dc] = [v2, v0, v1, d2, d0, d1];
      }
      const pAB = interp(a, b, da, db);
      const pAC = interp(a, c, da, dc);
      pAB[idx] = offset;
      pAC[idx] = offset;
      pushTri(a, pAB, pAC);
      rawSegments.push([to2D(pAB, axis), to2D(pAC, axis)]);
    } else {
      aKept = false;
      if (!k0) {
        [a, b, c, da, db, dc] = [v0, v1, v2, d0, d1, d2];
      } else if (!k1) {
        [a, b, c, da, db, dc] = [v1, v2, v0, d1, d2, d0];
      } else {
        [a, b, c, da, db, dc] = [v2, v0, v1, d2, d0, d1];
      }
      const pAB = interp(a, b, da, db);
      const pAC = interp(a, c, da, dc);
      pAB[idx] = offset;
      pAC[idx] = offset;
      pushTri(pAB, b, c);
      pushTri(pAB, c, pAC);
      rawSegments.push([to2D(pAC, axis), to2D(pAB, axis)]);
    }
    void aKept;
  }

  let cappedTriangles = 0;
  if (cap && rawSegments.length >= 3) {
    // Deduplicate collinear zero-length segments and stitch into closed loops
    const loops = stitchSegmentsToLoops(rawSegments);
    // Sort by absolute area descending so outers come before holes
    const loopInfo = loops
      .map((pts) => ({ pts, absArea: Math.abs(polygonArea2D(pts)) }))
      .sort((a, b) => b.absArea - a.absArea);

    const outers: Array<{ pts: Vec2[]; holes: Vec2[][] }> = [];
    for (const info of loopInfo) {
      let depth = 0;
      let parentOuter: { pts: Vec2[]; holes: Vec2[][] } | null = null;
      const samplePt = info.pts[0];
      for (const existing of outers) {
        if (pointInPolygon2D(samplePt, existing.pts)) {
          depth++;
          parentOuter = existing;
        }
      }
      // Also check nested holes to determine even-odd parity accurately
      let holeDepth = 0;
      for (const existing of outers) {
        for (const h of existing.holes) {
          if (pointInPolygon2D(samplePt, h)) holeDepth++;
        }
      }
      const totalDepth = depth + holeDepth;
      if (totalDepth % 2 === 1 && parentOuter) {
        parentOuter.holes.push(info.pts);
      } else {
        outers.push({ pts: info.pts, holes: [] });
      }
    }

    // Target normal for cap faces points outward (opposite of keep direction)
    const desiredNormalSign = -sign;

    for (const group of outers) {
      const contour = group.pts.slice();
      if (polygonArea2D(contour) < 0) contour.reverse();
      const holes = group.holes.map((h) => {
        const hc = h.slice();
        if (polygonArea2D(hc) > 0) hc.reverse();
        return hc;
      });

      const vertices2D: Vec2[] = [...contour, ...holes.flat()];
      let tris: number[][];
      if (options.triangulate) {
        tris = options.triangulate(contour, holes);
      } else {
        tris = defaultTriangulateWithHoles(contour, holes);
      }

      for (const tri of tris) {
        let p0: Vec2, p1: Vec2, p2: Vec2;
        if (options.triangulate) {
          p0 = vertices2D[tri[0]];
          p1 = vertices2D[tri[1]];
          p2 = vertices2D[tri[2]];
        } else {
          // defaultTriangulateWithHoles bridges vertices into a single array: re-run on combined pts
          const bridged = mergeHoleVertices(contour, holes);
          p0 = bridged[tri[0]];
          p1 = bridged[tri[1]];
          p2 = bridged[tri[2]];
        }
        if (!p0 || !p1 || !p2) continue;

        const w0 = from2D(p0[0], p0[1], offset, axis);
        const w1 = from2D(p1[0], p1[1], offset, axis);
        const w2 = from2D(p2[0], p2[1], offset, axis);

        // Ensure cap triangle winding matches desired outward normal along axis
        const c2d = cross2D(p0, p1, p2);
        if (Math.abs(c2d) < 1e-10) continue;
        // Because to2D/from2D forms a right-handed basis (u x v = +axis),
        // CCW triangle (c2d > 0) has normal +axis.
        if ((desiredNormalSign > 0 && c2d > 0) || (desiredNormalSign < 0 && c2d < 0)) {
          pushTri(w0, w1, w2);
        } else {
          pushTri(w0, w2, w1);
        }
        cappedTriangles++;
      }
    }
  }

  return {
    positions: new Float32Array(out),
    cutSegments: rawSegments.length,
    cappedTriangles,
  };
}

function mergeHoleVertices(contour: Vec2[], holes: Vec2[][]): Vec2[] {
  const pts = contour.slice();
  if (polygonArea2D(pts) < 0) pts.reverse();
  for (const rawHole of holes) {
    const hole = rawHole.slice();
    if (polygonArea2D(hole) > 0) hole.reverse();
    if (hole.length < 3) continue;
    let maxIdx = 0;
    for (let i = 1; i < hole.length; i++) {
      if (hole[i][0] > hole[maxIdx][0]) maxIdx = i;
    }
    const hx = hole[maxIdx][0];
    const hy = hole[maxIdx][1];
    let bestOuterIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < pts.length; i++) {
      if (pts[i][0] >= hx - 1e-6) {
        const d = (pts[i][0] - hx) ** 2 + (pts[i][1] - hy) ** 2;
        if (d < bestDist) {
          bestDist = d;
          bestOuterIdx = i;
        }
      }
    }
    const merged: Vec2[] = [];
    for (let i = 0; i <= bestOuterIdx; i++) merged.push(pts[i]);
    for (let i = 0; i <= hole.length; i++) merged.push(hole[(maxIdx + i) % hole.length]);
    for (let i = bestOuterIdx; i < pts.length; i++) merged.push(pts[i]);
    pts.length = 0;
    pts.push(...merged);
  }
  return pts;
}

export function encodeBinarySTL(positions: Float32Array, headerText = 'localcadviewer.com binary STL'): ArrayBuffer {
  const triCount = Math.floor(positions.length / 9);
  const bufferLength = 84 + triCount * 50;
  const buffer = new ArrayBuffer(bufferLength);
  const view = new DataView(buffer);

  // 80-byte header
  for (let i = 0; i < Math.min(80, headerText.length); i++) {
    view.setUint8(i, headerText.charCodeAt(i) & 0x7f);
  }
  view.setUint32(80, triCount, true);

  let offset = 84;
  for (let i = 0; i < triCount * 9; i += 9) {
    const ax = positions[i], ay = positions[i + 1], az = positions[i + 2];
    const bx = positions[i + 3], by = positions[i + 4], bz = positions[i + 5];
    const cx = positions[i + 6], cy = positions[i + 7], cz = positions[i + 8];

    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const nLen = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
    nx /= nLen;
    ny /= nLen;
    nz /= nLen;

    view.setFloat32(offset, nx, true); offset += 4;
    view.setFloat32(offset, ny, true); offset += 4;
    view.setFloat32(offset, nz, true); offset += 4;

    view.setFloat32(offset, ax, true); offset += 4;
    view.setFloat32(offset, ay, true); offset += 4;
    view.setFloat32(offset, az, true); offset += 4;

    view.setFloat32(offset, bx, true); offset += 4;
    view.setFloat32(offset, by, true); offset += 4;
    view.setFloat32(offset, bz, true); offset += 4;

    view.setFloat32(offset, cx, true); offset += 4;
    view.setFloat32(offset, cy, true); offset += 4;
    view.setFloat32(offset, cz, true); offset += 4;

    view.setUint16(offset, 0, true); offset += 2;
  }

  return buffer;
}

export function parseBinarySTLHeader(buffer: ArrayBuffer): { header: string; triangleCount: number; validSize: boolean } {
  if (buffer.byteLength < 84) {
    return { header: '', triangleCount: 0, validSize: false };
  }
  const bytes = new Uint8Array(buffer, 0, 80);
  let header = '';
  for (let i = 0; i < 80; i++) {
    if (bytes[i] === 0) break;
    header += String.fromCharCode(bytes[i]);
  }
  const view = new DataView(buffer);
  const triangleCount = view.getUint32(80, true);
  return {
    header: header.trim(),
    triangleCount,
    validSize: buffer.byteLength === 84 + triangleCount * 50,
  };
}
