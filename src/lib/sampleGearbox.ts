import * as THREE from 'three';

export interface AssemblyPartInfo {
  id: string;
  name: string;
  color: string;
  explodeOffset: THREE.Vector3;
}

/**
 * Generates a realistic, CNC-machined gearbox flange & involute spur gear assembly
 * matching the Clean Glass HUD concept silhouette:
 * - Flange Housing (72 x 72 mm 4-bolt scalloped mounting plate with counterbored holes)
 * - Spur Gear (48-tooth precision spur gear with central recess & rim chamfer)
 * - Bearing Hub (stepped lathe-turned cylindrical bearing seat)
 * - Shaft Keyway Collar (inner steel bushing with machined 12 o'clock keyway slot)
 */
export function buildSampleGearboxAssembly(): THREE.Group {
  const root = new THREE.Group();
  root.name = 'gearbox_flange_mount';

  const aluminumMat = new THREE.MeshStandardMaterial({
    color: 0xaab3be,
    metalness: 0.84,
    roughness: 0.31,
  });

  const gearSteelMat = new THREE.MeshStandardMaterial({
    color: 0x98a2ae,
    metalness: 0.88,
    roughness: 0.27,
  });

  const bearingHubMat = new THREE.MeshStandardMaterial({
    color: 0xb4bcc6,
    metalness: 0.82,
    roughness: 0.25,
  });

  const keywayMat = new THREE.MeshStandardMaterial({
    color: 0x7f8996,
    metalness: 0.86,
    roughness: 0.34,
  });

  // 1. Flange Housing (72 x 72 mm scalloped square mounting plate)
  const flangeShape = new THREE.Shape();
  const half = 36;
  const cornerR = 8;
  const waistPull = 33.2; // gentle scalloped inward curve between bolt ears
  flangeShape.moveTo(-half + cornerR, half);
  flangeShape.quadraticCurveTo(0, waistPull, half - cornerR, half);
  flangeShape.absarc(half - cornerR, half - cornerR, cornerR, Math.PI / 2, 0, true);
  flangeShape.quadraticCurveTo(waistPull, 0, half, -half + cornerR);
  flangeShape.absarc(half - cornerR, -half + cornerR, cornerR, 0, -Math.PI / 2, true);
  flangeShape.quadraticCurveTo(0, -waistPull, -half + cornerR, -half);
  flangeShape.absarc(-half + cornerR, -half + cornerR, cornerR, -Math.PI / 2, -Math.PI, true);
  flangeShape.quadraticCurveTo(-waistPull, 0, -half, half - cornerR);
  flangeShape.absarc(-half + cornerR, half - cornerR, cornerR, Math.PI, Math.PI / 2, true);

  // Center bore hole
  const centerHole = new THREE.Path();
  centerHole.absarc(0, 0, 12.5, 0, Math.PI * 2, true);
  flangeShape.holes.push(centerHole);

  // 4 mounting bolt holes at corners
  const boltOffset = 26.8;
  const boltR = 3.6;
  for (const [bx, by] of [
    [-boltOffset, boltOffset],
    [boltOffset, boltOffset],
    [boltOffset, -boltOffset],
    [-boltOffset, -boltOffset],
  ]) {
    const hole = new THREE.Path();
    hole.absarc(bx, by, boltR, 0, Math.PI * 2, true);
    flangeShape.holes.push(hole);
  }

  const flangeGeo = new THREE.ExtrudeGeometry(flangeShape, {
    depth: 7.2,
    bevelEnabled: true,
    bevelThickness: 0.9,
    bevelSize: 0.85,
    bevelSegments: 3,
    curveSegments: 24,
  });
  flangeGeo.translate(0, 0, -13.6);
  flangeGeo.computeVertexNormals();
  const flangeMesh = new THREE.Mesh(flangeGeo, aluminumMat);
  flangeMesh.name = 'Flange Housing';
  flangeMesh.castShadow = true;
  flangeMesh.receiveShadow = true;
  flangeMesh.userData = {
    partId: 'flange-housing',
    basePos: new THREE.Vector3(0, 0, 0),
    explodeOffset: new THREE.Vector3(0, 0, -18),
  };
  root.add(flangeMesh);

  // 2. Precision 48-Tooth Spur Gear
  const teeth = 48;
  const rootR = 29.0;
  const tipR = 33.4;
  const gearShape = new THREE.Shape();
  const step = (Math.PI * 2) / teeth;

  for (let i = 0; i < teeth; i++) {
    const a0 = i * step;
    const a1 = a0 + step * 0.16;
    const a2 = a0 + step * 0.34;
    const a3 = a0 + step * 0.62;
    const a4 = a0 + step * 0.80;

    const p0x = Math.cos(a0) * rootR;
    const p0y = Math.sin(a0) * rootR;
    if (i === 0) gearShape.moveTo(p0x, p0y);
    else gearShape.lineTo(p0x, p0y);
    gearShape.lineTo(Math.cos(a1) * rootR, Math.sin(a1) * rootR);
    gearShape.lineTo(Math.cos(a2) * tipR, Math.sin(a2) * tipR);
    gearShape.lineTo(Math.cos(a3) * tipR, Math.sin(a3) * tipR);
    gearShape.lineTo(Math.cos(a4) * rootR, Math.sin(a4) * rootR);
  }
  gearShape.closePath();

  const gearBore = new THREE.Path();
  gearBore.absarc(0, 0, 22.8, 0, Math.PI * 2, true);
  gearShape.holes.push(gearBore);

  const gearGeo = new THREE.ExtrudeGeometry(gearShape, {
    depth: 10.6,
    bevelEnabled: true,
    bevelThickness: 0.55,
    bevelSize: 0.35,
    bevelSegments: 2,
    curveSegments: 8,
  });
  gearGeo.translate(0, 0, -5.0);
  gearGeo.computeVertexNormals();
  const gearMesh = new THREE.Mesh(gearGeo, gearSteelMat);
  gearMesh.name = 'Spur Gear (48T)';
  gearMesh.castShadow = true;
  gearMesh.receiveShadow = true;
  gearMesh.userData = {
    partId: 'spur-gear',
    basePos: new THREE.Vector3(0, 0, 0),
    explodeOffset: new THREE.Vector3(0, 0, 2),
  };
  root.add(gearMesh);

  // 3. Turned Bearing Hub (LatheGeometry stepped shoulder & recessed web)
  const lathePts: THREE.Vector2[] = [
    new THREE.Vector2(12.6, -5.2),
    new THREE.Vector2(24.0, -5.2),
    new THREE.Vector2(24.0, 2.0),
    new THREE.Vector2(22.6, 3.0),
    new THREE.Vector2(19.6, 3.0),
    new THREE.Vector2(19.6, 6.2),
    new THREE.Vector2(18.5, 7.2),
    new THREE.Vector2(15.2, 7.2),
    new THREE.Vector2(15.2, 11.4),
    new THREE.Vector2(14.3, 12.6),
    new THREE.Vector2(12.6, 12.6),
    new THREE.Vector2(12.6, -5.2),
  ];
  const hubGeo = new THREE.LatheGeometry(lathePts, 64);
  // Rotate so Lathe Y-axis aligns with assembly Z-axis
  hubGeo.rotateX(Math.PI / 2);
  hubGeo.computeVertexNormals();
  const hubMesh = new THREE.Mesh(hubGeo, bearingHubMat);
  hubMesh.name = 'Bearing Hub';
  hubMesh.castShadow = true;
  hubMesh.receiveShadow = true;
  hubMesh.userData = {
    partId: 'bearing-hub',
    basePos: new THREE.Vector3(0, 0, 0),
    explodeOffset: new THREE.Vector3(0, 0, 18),
  };
  root.add(hubMesh);

  // 4. Inner Shaft Sleeve with crisp 12 o'clock Keyway Slot
  const sleeveShape = new THREE.Shape();
  sleeveShape.absarc(0, 0, 12.6, 0, Math.PI * 2, false);

  // Inner bore with rectangular keyway notch at top
  const boreR = 8.4;
  const kwHalfW = 2.5;
  const kwTopY = boreR + 2.6;
  const kwAngle = Math.asin(kwHalfW / boreR);
  const borePath = new THREE.Path();
  borePath.moveTo(kwHalfW, Math.cos(kwAngle) * boreR);
  borePath.lineTo(kwHalfW, kwTopY);
  borePath.lineTo(-kwHalfW, kwTopY);
  borePath.lineTo(-kwHalfW, Math.cos(kwAngle) * boreR);
  borePath.absarc(0, 0, boreR, Math.PI / 2 + kwAngle, Math.PI / 2 - kwAngle + Math.PI * 2, false);
  sleeveShape.holes.push(borePath);

  const sleeveGeo = new THREE.ExtrudeGeometry(sleeveShape, {
    depth: 18.4,
    bevelEnabled: true,
    bevelThickness: 0.4,
    bevelSize: 0.3,
    bevelSegments: 2,
    curveSegments: 48,
  });
  sleeveGeo.translate(0, 0, -5.6);
  sleeveGeo.computeVertexNormals();
  const sleeveMesh = new THREE.Mesh(sleeveGeo, keywayMat);
  sleeveMesh.name = 'Shaft Keyway Sleeve';
  sleeveMesh.castShadow = true;
  sleeveMesh.receiveShadow = true;
  sleeveMesh.userData = {
    partId: 'shaft-keyway',
    basePos: new THREE.Vector3(0, 0, 0),
    explodeOffset: new THREE.Vector3(0, 0, 34),
  };
  root.add(sleeveMesh);

  // Rotate slightly so it rests horizontally like a CAD showcase matching lcv-ui-d.png
  // Flange sits behind along -Z, gear & stepped hub face forward toward camera (+Z/+X)
  root.updateMatrixWorld(true);
  return root;
}
