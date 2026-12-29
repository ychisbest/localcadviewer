import { useEffect, useRef, useState } from 'preact/hooks';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { buildSampleGearboxAssembly } from '../lib/sampleGearbox';
import {
  computeMetricsFromPositions,
  dropToBedPositions,
  encodeBinarySTL,
  estimatePrint,
  formatDim,
  formatDimensionsTriple,
  formatDistance,
  mirrorPositions,
  parseBinarySTLHeader,
  planeCutPositions,
  rotatePositions,
  scalePositions,
  type Axis,
  type FilamentMaterial,
  type MeshMetrics,
  type Unit,
} from '../lib/geometryCore';
import {
  disposeObject3D,
  formatFileSize,
  LARGE_FILE_WARN_BYTES,
  parseCadFile,
  type ParseTask,
} from '../lib/cadParsers';
import { exportModel, extractWorldPositions, type ExportFormat } from '../lib/cadExport';
import { trackEvent } from '../lib/telemetry';
import { copy, type RouteKey } from '../lib/copy';

type ActiveTool = 'orbit' | 'measure';
type DisplayMode = 'solid' | 'wireframe' | 'xray';

interface PartEntry {
  id: string;
  name: string;
  visible: boolean;
  color: string;
}

interface ToastState {
  kind: 'error' | 'warn' | 'ok';
  text: string;
  showRecover?: boolean;
}

interface Props {
  route: RouteKey;
}

const PRINT_BEDS = [
  { id: 'bambu', label: '256³ mm', x: 256, y: 256, z: 256 },
  { id: 'prusa', label: '250×210×220', x: 250, y: 210, z: 220 },
  { id: 'ender', label: '220×220×250', x: 220, y: 220, z: 250 },
] as const;

const ROUTE_PATHS: Array<{ key: RouteKey; label: string; href: string }> = [
  { key: 'home', label: copy.chrome.nav[0].label, href: copy.chrome.nav[0].href },
  { key: 'stlViewer', label: copy.chrome.nav[1].label, href: copy.chrome.nav[1].href },
  { key: 'stlEditor', label: copy.chrome.nav[2].label, href: copy.chrome.nav[2].href },
];

function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(size / 2, size / 2, 12, size / 2, size / 2, size / 2);
    grad.addColorStop(0, 'rgba(15, 23, 42, 0.28)');
    grad.addColorStop(0.48, 'rgba(15, 23, 42, 0.11)');
    grad.addColorStop(1, 'rgba(15, 23, 42, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  return tex;
}

function threeTriangulate(contour: Array<[number, number]>, holes: Array<Array<[number, number]>>): number[][] {
  const cVecs = contour.map(([x, y]) => new THREE.Vector2(x, y));
  const hVecs = holes.map((h) => h.map(([x, y]) => new THREE.Vector2(x, y)));
  return THREE.ShapeUtils.triangulateShape(cVecs, hVecs);
}

export default function CadWorkbench({ route }: Props) {
  const canvasHostRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Three.js mutable refs
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const modelGroupRef = useRef<THREE.Group | null>(null);
  const shadowPlaneRef = useRef<THREE.Mesh | null>(null);
  const clipPlaneRef = useRef<THREE.Plane>(new THREE.Plane(new THREE.Vector3(-1, 0, 0), 9999));
  const clipVisualRef = useRef<THREE.Mesh | null>(null);
  const measureGroupRef = useRef<THREE.Group | null>(null);
  const measurePointsRef = useRef<THREE.Vector3[]>([]);
  const parseTaskRef = useRef<ParseTask | null>(null);
  const explodeCurrentRef = useRef(0);
  const explodeTargetRef = useRef(0);
  const activeToolRef = useRef<ActiveTool>('orbit');
  const unitRef = useRef<Unit>('mm');
  const hasRealFileRef = useRef(false);
  const modelNameRef = useRef('gearbox_flange_mount.step');
  const actionCountRef = useRef(0);
  const undoStackRef = useRef<Float32Array[]>([]);

  // UI state
  const [modelName, setModelName] = useState('gearbox_flange_mount.step');
  const [modelSizeText, setModelSizeText] = useState('Sample part');
  const [isDefaultModel, setIsDefaultModel] = useState(true);
  const [unit, setUnit] = useState<Unit>('mm');
  const [activeTool, setActiveTool] = useState<ActiveTool>('orbit');
  const [displayMode, setDisplayMode] = useState<DisplayMode>('solid');
  const [exploded, setExploded] = useState(false);

  const [sectionOpen, setSectionOpen] = useState(false);
  const [sectionAxis, setSectionAxis] = useState<Axis>('x');
  const [sectionRatio, setSectionRatio] = useState(0.5); // 0..1 across bounds

  const [treeOpen, setTreeOpen] = useState(false);
  const [statsOpen, setStatsOpen] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);

  const [parts, setParts] = useState<PartEntry[]>([]);
  const [selectedPartId, setSelectedPartId] = useState<string | null>(null);

  const [metrics, setMetrics] = useState<MeshMetrics>(() => ({
    sizeX: 73.7,
    sizeY: 73.7,
    sizeZ: 27.7,
    minX: -36.85,
    minY: -36.85,
    minZ: -13.85,
    maxX: 36.85,
    maxY: 36.85,
    maxZ: 13.85,
    triangleCount: 15284,
    volumeCm3: 81.7,
    surfaceAreaCm2: 332,
  }));

  const [material, setMaterial] = useState<FilamentMaterial>('PLA');
  const [infill, setInfill] = useState(20);
  const [bedId, setBedId] = useState<(typeof PRINT_BEDS)[number]['id']>('bambu');

  // Measure HUD overlay state
  const [measureDistanceMm, setMeasureDistanceMm] = useState<number | null>(null);
  const [measureLabelPos, setMeasureLabelPos] = useState<{ x: number; y: number } | null>(null);

  // STL Editor controls
  const [scalePercent, setScalePercent] = useState('100');
  const [targetWidthMm, setTargetWidthMm] = useState('72');
  const [rotateDeg, setRotateDeg] = useState('90');
  const [cutAxis, setCutAxis] = useState<Axis>('y');
  const [cutRatio, setCutRatio] = useState(0.5);
  const [cutKeep, setCutKeep] = useState<'positive' | 'negative'>('negative');
  const [undoCount, setUndoCount] = useState(0);

  // Axis gizmo state
  const [axisLines, setAxisLines] = useState({
    x: [22, 0],
    y: [0, -22],
    z: [-16, 12],
  });

  // Loading / Drag / Toast
  const [isDragging, setIsDragging] = useState(false);
  const [loadingPhase, setLoadingPhase] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [webglError, setWebglError] = useState<string | null>(null);

  const showToast = (t: ToastState, autoDismissMs = 4200) => {
    setToast(t);
    if (autoDismissMs > 0) {
      window.setTimeout(() => {
        setToast((cur) => (cur === t ? null : cur));
      }, autoDismissMs);
    }
  };

  useEffect(() => {
    activeToolRef.current = activeTool;
  }, [activeTool]);

  useEffect(() => {
    unitRef.current = unit;
    if (metrics.sizeX > 0) {
      setTargetWidthMm(formatDim(metrics.sizeX, unit));
    }
  }, [unit]);

  useEffect(() => {
    explodeTargetRef.current = exploded ? 1 : 0;
  }, [exploded]);

  // Open appropriate drawer by default on desktop route visits (keep mobile uncluttered!)
  useEffect(() => {
    const isDesktop = typeof window !== 'undefined' && window.innerWidth >= 1024;
    if (isDesktop) {
      if (route === 'stlViewer') setStatsOpen(true);
      if (route === 'stlEditor') setEditorOpen(true);
    }
    trackEvent('page_view', { tab: route });
  }, [route]);

  const refreshMetricsFromGroup = (group: THREE.Group, syncWidthInput = true) => {
    const pos = extractWorldPositions(group, false);
    const m = computeMetricsFromPositions(pos);
    setMetrics(m);
    if (syncWidthInput && m.sizeX > 0) {
      setTargetWidthMm(m.sizeX.toFixed(1));
    }

    // Update shadow plane under model
    const shadow = shadowPlaneRef.current;
    if (shadow && m.triangleCount > 0) {
      const span = Math.max(m.sizeX, m.sizeZ, 30) * 2.1;
      shadow.scale.set(span, span, 1);
      shadow.position.set((m.minX + m.maxX) * 0.5, m.minY - 0.6, (m.minZ + m.maxZ) * 0.5);
    }
  };

  const applyClipPlaneState = (open: boolean, axis: Axis, ratio: number, curMetrics: MeshMetrics) => {
    const renderer = rendererRef.current;
    const group = modelGroupRef.current;
    const visual = clipVisualRef.current;
    if (!renderer || !group) return;

    if (!open) {
      renderer.localClippingEnabled = false;
      group.traverse((child) => {
        if (child instanceof THREE.Mesh) {
          const mats = Array.isArray(child.material) ? child.material : [child.material];
          mats.forEach((mat) => {
            mat.clippingPlanes = [];
            mat.clipShadows = false;
            mat.needsUpdate = true;
          });
        }
      });
      if (visual) visual.visible = false;
      return;
    }

    const min = axis === 'x' ? curMetrics.minX : axis === 'y' ? curMetrics.minY : curMetrics.minZ;
    const max = axis === 'x' ? curMetrics.maxX : axis === 'y' ? curMetrics.maxY : curMetrics.maxZ;
    const pos = min + (max - min) * ratio;

    const normal = new THREE.Vector3(
      axis === 'x' ? -1 : 0,
      axis === 'y' ? -1 : 0,
      axis === 'z' ? -1 : 0,
    );
    clipPlaneRef.current.set(normal, pos);
    renderer.localClippingEnabled = true;

    group.traverse((child) => {
      if (child instanceof THREE.Mesh) {
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        mats.forEach((mat) => {
          mat.clippingPlanes = [clipPlaneRef.current];
          mat.clipShadows = true;
          mat.side = THREE.DoubleSide;
          mat.needsUpdate = true;
        });
      }
    });

    if (visual) {
      const span = Math.max(curMetrics.sizeX, curMetrics.sizeY, curMetrics.sizeZ, 40) * 1.35;
      visual.visible = true;
      visual.scale.set(span, span, 1);
      const cx = (curMetrics.minX + curMetrics.maxX) * 0.5;
      const cy = (curMetrics.minY + curMetrics.maxY) * 0.5;
      const cz = (curMetrics.minZ + curMetrics.maxZ) * 0.5;
      visual.position.set(
        axis === 'x' ? pos : cx,
        axis === 'y' ? pos : cy,
        axis === 'z' ? pos : cz,
      );
      visual.rotation.set(
        axis === 'y' ? Math.PI / 2 : 0,
        axis === 'x' ? Math.PI / 2 : 0,
        0,
      );
    }
  };

  useEffect(() => {
    applyClipPlaneState(sectionOpen, sectionAxis, sectionRatio, metrics);
  }, [sectionOpen, sectionAxis, sectionRatio, metrics]);

  const applyDisplayMode = (mode: DisplayMode) => {
    const group = modelGroupRef.current;
    if (!group) return;
    group.traverse((child) => {
      if (child instanceof THREE.Mesh) {
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        mats.forEach((mat) => {
          if (mat instanceof THREE.MeshStandardMaterial) {
            mat.wireframe = mode === 'wireframe';
            mat.transparent = mode === 'xray';
            mat.opacity = mode === 'xray' ? 0.34 : 1.0;
            mat.depthWrite = mode !== 'xray';
            mat.needsUpdate = true;
          }
        });
      }
    });
  };

  useEffect(() => {
    applyDisplayMode(displayMode);
  }, [displayMode]);

  const clearMeasureVisuals = () => {
    measurePointsRef.current = [];
    setMeasureDistanceMm(null);
    setMeasureLabelPos(null);
    const mg = measureGroupRef.current;
    if (!mg) return;
    while (mg.children.length > 0) {
      const child = mg.children[0];
      mg.remove(child);
      if (child instanceof THREE.Mesh || child instanceof THREE.Line) {
        child.geometry.dispose();
        if (child.material instanceof THREE.Material) child.material.dispose();
      }
    }
  };

  const fitCameraToGroup = (group: THREE.Group, heroAngle = false) => {
    const camera = cameraRef.current;
    const controls = controlsRef.current;
    if (!camera || !controls) return;

    const box = new THREE.Box3().setFromObject(group);
    if (box.isEmpty()) return;

    const center = new THREE.Vector3();
    const size = new THREE.Vector3();
    box.getCenter(center);
    box.getSize(size);
    const vFov = (camera.fov * Math.PI) / 180;
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * Math.max(0.35, camera.aspect));
    const vDist = (Math.max(size.y, size.z) / (2 * Math.tan(vFov / 2))) * (heroAngle ? 1.85 : 1.72);
    const hDist = (Math.max(size.x, size.z) / (2 * Math.tan(hFov / 2))) * (heroAngle ? 1.62 : 1.52);
    const dist = Math.max(vDist, hDist);

    const dir = heroAngle
      ? new THREE.Vector3(0.76, 0.24, 0.92).normalize()
      : new THREE.Vector3(0.75, 0.45, 0.85).normalize();

    const maxDim = Math.max(size.x, size.y, size.z, 10);
    camera.near = Math.max(0.1, dist / 200);
    camera.far = dist * 25;
    camera.updateProjectionMatrix();

    camera.position.copy(center).addScaledVector(dir, dist);
    controls.target.copy(center);
    controls.maxDistance = dist * 6;
    controls.minDistance = maxDim * 0.12;
    controls.update();
  };

  const syncPartsFromGroup = (group: THREE.Group) => {
    const list: PartEntry[] = [];
    group.traverse((child) => {
      if (child instanceof THREE.Mesh) {
        const mat = child.material instanceof THREE.MeshStandardMaterial ? child.material : null;
        list.push({
          id: child.userData.partId || child.uuid,
          name: child.name || 'Part',
          visible: child.visible,
          color: mat ? '#' + mat.color.getHexString() : '#94a3b8',
        });
      }
    });
    setParts(list);
  };

  const setActiveModel = (
    newGroup: THREE.Group,
    name: string,
    sizeLabel: string,
    isSample: boolean,
  ) => {
    const scene = sceneRef.current;
    if (!scene) return;

    clearMeasureVisuals();
    undoStackRef.current = [];
    setUndoCount(0);
    setSelectedPartId(null);
    setExploded(false);
    explodeCurrentRef.current = 0;
    explodeTargetRef.current = 0;
    setSectionOpen(false);
    setSectionRatio(0.5);

    if (modelGroupRef.current) {
      scene.remove(modelGroupRef.current);
      disposeObject3D(modelGroupRef.current);
    }

    // Center model at origin nicely, keeping bottom slightly above Y=0 if imported
    const box = new THREE.Box3().setFromObject(newGroup);
    if (!box.isEmpty()) {
      const center = new THREE.Vector3();
      box.getCenter(center);
      newGroup.position.sub(center);
      newGroup.updateMatrixWorld(true);
    }

    scene.add(newGroup);
    modelGroupRef.current = newGroup;

    setModelName(name);
    modelNameRef.current = name;
    setModelSizeText(sizeLabel);
    setIsDefaultModel(isSample);
    hasRealFileRef.current = !isSample;

    syncPartsFromGroup(newGroup);
    applyDisplayMode(displayMode);
    refreshMetricsFromGroup(newGroup, true);
    fitCameraToGroup(newGroup, isSample);
  };

  const handleLoadSample = (isRecovery = false) => {
    const group = buildSampleGearboxAssembly();
    setActiveModel(group, 'gearbox_flange_mount.step', 'Sample part', true);
    setToast(null);
    if (isRecovery) {
      trackEvent('recovery_success', { action: 'load_sample', tab: route });
    } else {
      trackEvent('primary_action', { action: 'load_sample', tab: route }, true);
    }
  };

  // Replace current model with a single editable baked mesh (for STL Editor transforms & plane cuts)
  const replaceWithBakedPositions = (positions: Float32Array, label: string, pushUndo = true) => {
    const group = modelGroupRef.current;
    if (!group) return;

    if (pushUndo) {
      const prev = extractWorldPositions(group, false);
      undoStackRef.current.push(prev);
      if (undoStackRef.current.length > 12) undoStackRef.current.shift();
      setUndoCount(undoStackRef.current.length);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.computeVertexNormals();

    const mat = new THREE.MeshStandardMaterial({
      color: 0x9aa4b0,
      metalness: 0.82,
      roughness: 0.29,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = modelName.replace(/\.[^.]+$/, '') || 'Edited Part';
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData = {
      partId: 'edited-body',
      basePos: new THREE.Vector3(0, 0, 0),
      explodeOffset: new THREE.Vector3(0, 0, 0),
    };

    const nextGroup = new THREE.Group();
    nextGroup.name = modelName;
    nextGroup.add(mesh);

    const scene = sceneRef.current;
    if (scene) {
      scene.remove(group);
      disposeObject3D(group);
      scene.add(nextGroup);
      modelGroupRef.current = nextGroup;
    }

    setExploded(false);
    explodeCurrentRef.current = 0;
    explodeTargetRef.current = 0;
    syncPartsFromGroup(nextGroup);
    applyDisplayMode(displayMode);
    refreshMetricsFromGroup(nextGroup, true);
    clearMeasureVisuals();
    showToast({ kind: 'ok', text: label }, 2400);
  };

  // Initialize Three.js Studio Scene once
  useEffect(() => {
    const host = canvasHostRef.current;
    if (!host) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    } catch {
      setWebglError('Your browser could not start the 3D view. Please enable hardware acceleration or try a recent browser.');
      return;
    }

    const width = host.clientWidth || window.innerWidth;
    const height = host.clientHeight || window.innerHeight;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.96;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    host.appendChild(renderer.domElement);
    rendererRef.current = renderer;

    const scene = new THREE.Scene();
    sceneRef.current = scene;

    // Studio environment reflections for crisp machined metal realism
    const pmrem = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    const envTarget = pmrem.fromScene(roomEnv, 0.04);
    scene.environment = envTarget.texture;
    roomEnv.dispose();
    pmrem.dispose();

    const camera = new THREE.PerspectiveCamera(36, width / height, 0.5, 2000);
    cameraRef.current = camera;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.07;
    controls.rotateSpeed = 0.78;
    controls.zoomSpeed = 0.9;
    controlsRef.current = controls;

    // Clean studio key + rim + fill lights
    const hemi = new THREE.HemisphereLight(0xf8fafc, 0x94a3b8, 0.65);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xffffff, 2.05);
    keyLight.position.set(85, 110, 95);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.near = 20;
    keyLight.shadow.camera.far = 400;
    const d = 65;
    keyLight.shadow.camera.left = -d;
    keyLight.shadow.camera.right = d;
    keyLight.shadow.camera.top = d;
    keyLight.shadow.camera.bottom = -d;
    keyLight.shadow.bias = -0.0005;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0xe2e8f0, 0.95);
    rimLight.position.set(-90, 45, -75);
    scene.add(rimLight);

    // Subtle soft contact shadow plane underneath the model
    const shadowTex = createContactShadowTexture();
    const shadowGeo = new THREE.PlaneGeometry(1, 1);
    const shadowMat = new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      depthWrite: false,
    });
    const shadowPlane = new THREE.Mesh(shadowGeo, shadowMat);
    shadowPlane.rotation.x = -Math.PI / 2;
    scene.add(shadowPlane);
    shadowPlaneRef.current = shadowPlane;

    // Subtle translucent section cut helper plane
    const clipVisGeo = new THREE.PlaneGeometry(1, 1);
    const clipVisMat = new THREE.MeshBasicMaterial({
      color: 0x2563eb,
      transparent: true,
      opacity: 0.06,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const clipVisual = new THREE.Mesh(clipVisGeo, clipVisMat);
    clipVisual.visible = false;
    scene.add(clipVisual);
    clipVisualRef.current = clipVisual;

    // Measure 3D overlay group
    const measureGroup = new THREE.Group();
    scene.add(measureGroup);
    measureGroupRef.current = measureGroup;

    // Load built-in industrial gearbox flange assembly immediately
    const sample = buildSampleGearboxAssembly();
    setActiveModel(sample, 'gearbox_flange_mount.step', 'Sample part', true);

    // Pointer click handler for two-point caliper measurement
    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();
    let pointerDownPos = { x: 0, y: 0 };

    const onPointerDown = (e: PointerEvent) => {
      pointerDownPos = { x: e.clientX, y: e.clientY };
    };

    const onPointerUp = (e: PointerEvent) => {
      if (activeToolRef.current !== 'measure') return;
      const moved = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
      if (moved > 5) return; // orbit drag, not a pick click

      const group = modelGroupRef.current;
      const mg = measureGroupRef.current;
      if (!group || !mg) return;

      const rect = renderer.domElement.getBoundingClientRect();
      pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

      raycaster.setFromCamera(pointerNdc, camera);
      const visibleMeshes: THREE.Mesh[] = [];
      group.traverse((c) => {
        if (c instanceof THREE.Mesh && c.visible) visibleMeshes.push(c);
      });
      const rawHits = raycaster.intersectObjects(visibleMeshes, false);
      const hits = renderer.localClippingEnabled
        ? rawHits.filter((h) => clipPlaneRef.current.distanceToPoint(h.point) >= -0.05)
        : rawHits;
      if (!hits.length) return;

      const pt = hits[0].point.clone();
      if (measurePointsRef.current.length >= 2) {
        clearMeasureVisuals();
      }
      measurePointsRef.current.push(pt);

      const box = new THREE.Box3().setFromObject(group);
      const span = box.getSize(new THREE.Vector3()).length() || 60;
      const pinRadius = Math.max(0.45, span * 0.011);

      const pinGeo = new THREE.SphereGeometry(pinRadius, 16, 16);
      const pinMat = new THREE.MeshBasicMaterial({ color: 0x1d4ed8, depthTest: false });
      const pin = new THREE.Mesh(pinGeo, pinMat);
      pin.position.copy(pt);
      pin.renderOrder = 999;
      mg.add(pin);

      if (measurePointsRef.current.length === 2) {
        const [a, b] = measurePointsRef.current;
        const lineGeo = new THREE.BufferGeometry().setFromPoints([a, b]);
        const lineMat = new THREE.LineBasicMaterial({ color: 0x1d4ed8, depthTest: false });
        const line = new THREE.Line(lineGeo, lineMat);
        line.renderOrder = 998;
        mg.add(line);

        const dist = a.distanceTo(b);
        setMeasureDistanceMm(dist);
        trackEvent('primary_action', { action: 'measure_two_points', tab: route }, !hasRealFileRef.current);
      }
    };

    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointerup', onPointerUp);

    // Expose tiny diagnostic handle for automated journey verification
    (window as unknown as Record<string, unknown>).__lcvDebug = {
      getState: () => {
        const pos = modelGroupRef.current ? extractWorldPositions(modelGroupRef.current, false) : new Float32Array(0);
        const m = computeMetricsFromPositions(pos);
        return {
          modelName: modelNameRef.current,
          triangleCount: m.triangleCount,
          sizeX: Number(m.sizeX.toFixed(2)),
          sizeY: Number(m.sizeY.toFixed(2)),
          sizeZ: Number(m.sizeZ.toFixed(2)),
          volumeCm3: Number(m.volumeCm3.toFixed(2)),
          canvasW: renderer.domElement.width,
          canvasH: renderer.domElement.height,
        };
      },
      exportStlInfo: async () => {
        if (!modelGroupRef.current) return null;
        const pos = extractWorldPositions(modelGroupRef.current, false);
        const buf = encodeBinarySTL(pos);
        return { byteLength: buf.byteLength, ...parseBinarySTLHeader(buf) };
      },
    };

    const handleResize = () => {
      if (!host) return;
      const w = host.clientWidth || window.innerWidth;
      const h = host.clientHeight || window.innerHeight;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener('resize', handleResize);

    // Animation loop (explode lerp, 2D caliper label projection, axis triad orientation)
    let rafId = 0;
    const invQuat = new THREE.Quaternion();
    const vx = new THREE.Vector3();
    const vy = new THREE.Vector3();
    const vz = new THREE.Vector3();
    const midVec = new THREE.Vector3();
    let frameCounter = 0;

    const animate = () => {
      rafId = requestAnimationFrame(animate);
      controls.update();

      // Smooth explode interpolation
      if (Math.abs(explodeCurrentRef.current - explodeTargetRef.current) > 0.002) {
        explodeCurrentRef.current += (explodeTargetRef.current - explodeCurrentRef.current) * 0.12;
        const g = modelGroupRef.current;
        if (g) {
          g.traverse((c) => {
            if (c instanceof THREE.Mesh && c.userData.basePos && c.userData.explodeOffset) {
              c.position
                .copy(c.userData.basePos as THREE.Vector3)
                .addScaledVector(c.userData.explodeOffset as THREE.Vector3, explodeCurrentRef.current);
            }
          });
        }
      }

      renderer.render(scene, camera);

      // Update projected caliper label & XYZ triad every 2 frames to keep React light
      frameCounter++;
      if (frameCounter % 2 === 0) {
        invQuat.copy(camera.quaternion).invert();
        vx.set(1, 0, 0).applyQuaternion(invQuat);
        vy.set(0, 1, 0).applyQuaternion(invQuat);
        vz.set(0, 0, 1).applyQuaternion(invQuat);
        setAxisLines({
          x: [vx.x * 22, -vx.y * 22],
          y: [vy.x * 22, -vy.y * 22],
          z: [vz.x * 22, -vz.y * 22],
        });

        if (measurePointsRef.current.length === 2) {
          midVec
            .copy(measurePointsRef.current[0])
            .add(measurePointsRef.current[1])
            .multiplyScalar(0.5)
            .project(camera);
          const rect = renderer.domElement.getBoundingClientRect();
          setMeasureLabelPos({
            x: (midVec.x * 0.5 + 0.5) * rect.width,
            y: (-midVec.y * 0.5 + 0.5) * rect.height,
          });
        }
      }
    };
    animate();

    const handlePageHide = () => {
      cancelAnimationFrame(rafId);
    };
    window.addEventListener('pagehide', handlePageHide);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('resize', handleResize);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      parseTaskRef.current?.cancel();
      if (modelGroupRef.current) disposeObject3D(modelGroupRef.current);
      envTarget.dispose();
      shadowTex.dispose();
      shadowGeo.dispose();
      shadowMat.dispose();
      clipVisGeo.dispose();
      clipVisMat.dispose();
      controls.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === host) {
        host.removeChild(renderer.domElement);
      }
    };
  }, []);

  const handleFileImport = async (file: File) => {
    if (file.size > LARGE_FILE_WARN_BYTES) {
      showToast({
        kind: 'warn',
        text: `Large file (${formatFileSize(file.size)}). Opening locally may take a few seconds.`,
      }, 6000);
    }

    parseTaskRef.current?.cancel();
    setLoadingPhase('Reading file locally…');
    const task = parseCadFile(file, (phase) => setLoadingPhase(phase));
    parseTaskRef.current = task;

    try {
      const group = await task.promise;
      setActiveModel(group, file.name, formatFileSize(file.size), false);
      setLoadingPhase(null);
      showToast({ kind: 'ok', text: `Opened ${file.name} locally.` }, 2600);
      actionCountRef.current += 1;
      trackEvent(actionCountRef.current > 1 ? 'repeat_action' : 'first_result', { action: 'open_file', tab: route });
    } catch (err) {
      setLoadingPhase(null);
      const msg = err instanceof Error ? err.message : 'Could not open this file.';
      if (msg === 'Cancelled') return;
      showToast({ kind: 'error', text: msg, showRecover: true }, 0);
      trackEvent('validation_error', { reason: msg.slice(0, 60), tab: route });
    } finally {
      parseTaskRef.current = null;
    }
  };

  const handleExport = async (format: ExportFormat, suffix = '') => {
    const group = modelGroupRef.current;
    if (!group) return;
    setExportMenuOpen(false);
    try {
      const res = await exportModel(group, modelName, format, suffix);
      showToast({ kind: 'ok', text: `Saved ${res.filename} (${formatFileSize(res.byteLength)})` }, 3000);
      actionCountRef.current += 1;
      trackEvent(
        actionCountRef.current > 1 ? 'repeat_action' : 'task_complete',
        { action: `export_${format}`, tab: route },
        !hasRealFileRef.current,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Export failed.';
      showToast({ kind: 'error', text: msg }, 5000);
      trackEvent('validation_error', { reason: 'export_failed', tab: route });
    }
  };

  // Assembly tree actions
  const togglePartVisibility = (id: string) => {
    const group = modelGroupRef.current;
    if (!group) return;
    group.traverse((c) => {
      if (c instanceof THREE.Mesh && (c.userData.partId || c.uuid) === id) {
        c.visible = !c.visible;
      }
    });
    syncPartsFromGroup(group);
    refreshMetricsFromGroup(group, false);
  };

  const selectPart = (id: string) => {
    const nextId = selectedPartId === id ? null : id;
    setSelectedPartId(nextId);
    const group = modelGroupRef.current;
    if (!group) return;
    group.traverse((c) => {
      if (c instanceof THREE.Mesh && c.material instanceof THREE.MeshStandardMaterial) {
        const cid = c.userData.partId || c.uuid;
        if (nextId && cid === nextId) {
          c.material.emissive.setHex(0x1d4ed8);
          c.material.emissiveIntensity = 0.2;
        } else {
          c.material.emissive.setHex(0x000000);
          c.material.emissiveIntensity = 0;
        }
      }
    });
  };

  // STL Editor operations
  const applyScalePercent = (pct: number) => {
    const group = modelGroupRef.current;
    if (!group || !Number.isFinite(pct) || pct <= 1 || pct > 5000) {
      showToast({ kind: 'error', text: 'Enter a scale percentage between 2% and 5000%.' }, 4000);
      return;
    }
    const factor = pct / 100;
    const pos = extractWorldPositions(group, false);
    const scaled = scalePositions(pos, factor, factor, factor);
    replaceWithBakedPositions(scaled, `Scaled to ${pct}%`);
    setScalePercent('100');
  };

  const applyTargetWidth = () => {
    const group = modelGroupRef.current;
    const target = Number(targetWidthMm);
    if (!group || !Number.isFinite(target) || target <= 0.5 || metrics.sizeX <= 0) {
      showToast({ kind: 'error', text: 'Enter a valid target width above 0.5.' }, 4000);
      return;
    }
    const targetMm = unit === 'in' ? target * 25.4 : target;
    const factor = targetMm / metrics.sizeX;
    const pos = extractWorldPositions(group, false);
    const scaled = scalePositions(pos, factor, factor, factor);
    replaceWithBakedPositions(scaled, `Resized width to ${formatDim(targetMm, unit)} ${unit}`);
  };

  const applyRotate = (ax: Axis, deg: number) => {
    const group = modelGroupRef.current;
    if (!group || !Number.isFinite(deg)) return;
    const pos = extractWorldPositions(group, false);
    const rot = rotatePositions(
      pos,
      ax === 'x' ? deg : 0,
      ax === 'y' ? deg : 0,
      ax === 'z' ? deg : 0,
    );
    replaceWithBakedPositions(rot, `Rotated ${deg}° on ${ax.toUpperCase()}`);
  };

  const applyMirror = (ax: Axis) => {
    const group = modelGroupRef.current;
    if (!group) return;
    const pos = extractWorldPositions(group, false);
    const mir = mirrorPositions(pos, ax);
    replaceWithBakedPositions(mir, `Mirrored on ${ax.toUpperCase()}`);
  };

  const applyDropToBed = () => {
    const group = modelGroupRef.current;
    if (!group) return;
    const pos = extractWorldPositions(group, false);
    const dropped = dropToBedPositions(pos);
    replaceWithBakedPositions(dropped, 'Dropped flat onto build plate');
  };

  const applyPlaneCut = () => {
    const group = modelGroupRef.current;
    if (!group) return;
    const pos = extractWorldPositions(group, false);
    const m = computeMetricsFromPositions(pos);
    const min = cutAxis === 'x' ? m.minX : cutAxis === 'y' ? m.minY : m.minZ;
    const max = cutAxis === 'x' ? m.maxX : cutAxis === 'y' ? m.maxY : m.maxZ;
    const offset = min + (max - min) * cutRatio;

    const cut = planeCutPositions(pos, {
      axis: cutAxis,
      offset,
      keep: cutKeep,
      cap: true,
      triangulate: threeTriangulate,
    });
    if (cut.positions.length < 9) {
      showToast({ kind: 'error', text: 'Cut plane removed the entire part. Move the slider closer to center.' }, 4500);
      return;
    }
    replaceWithBakedPositions(
      cut.positions,
      `Plane cut applied (${cutAxis.toUpperCase()} axis · ${cut.cappedTriangles} cap faces)`,
    );
    trackEvent('primary_action', { action: 'plane_cut', tab: route }, !hasRealFileRef.current);
  };

  const handleUndo = () => {
    const prev = undoStackRef.current.pop();
    if (!prev) return;
    setUndoCount(undoStackRef.current.length);
    replaceWithBakedPositions(prev, 'Reverted last edit', false);
  };

  const printEst = estimatePrint(metrics, material, infill);
  const selectedBed = PRINT_BEDS.find((b) => b.id === bedId) || PRINT_BEDS[0];
  const fitsBed =
    metrics.sizeX <= selectedBed.x &&
    metrics.sizeY <= selectedBed.y &&
    metrics.sizeZ <= selectedBed.z;

  const cycleDisplayMode = () => {
    setDisplayMode((prev) => (prev === 'solid' ? 'wireframe' : prev === 'wireframe' ? 'xray' : 'solid'));
  };

  const displayLabel = displayMode === 'solid' ? 'Solid' : displayMode === 'wireframe' ? 'Wireframe' : 'X-Ray';

  const handleDragOver = (e: DragEvent) => {
    e.preventDefault();
    if (!isDragging) setIsDragging(true);
  };
  const handleDragLeave = (e: DragEvent) => {
    e.preventDefault();
    if (e.currentTarget === e.target) setIsDragging(false);
  };
  const handleDrop = (e: DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer?.files?.[0];
    if (file) void handleFileImport(file);
  };

  return (
    <section
      class="workbench-shell"
      aria-label="Interactive 3D CAD viewer and STL editor workspace"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Hidden local file picker */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".step,.stp,.iges,.igs,.stl,.obj,.glb,.gltf"
        style={{ display: 'none' }}
        onChange={(e) => {
          const input = e.currentTarget;
          const file = input.files?.[0];
          if (file) void handleFileImport(file);
          input.value = '';
        }}
      />

      {/* Full-screen 3D Canvas */}
      <div class="workbench-canvas-wrap" ref={canvasHostRef}>
        {webglError && (
          <div style={{ padding: '140px 24px', textAlign: 'center', color: '#475569' }}>
            {webglError}
          </div>
        )}
      </div>

      {/* Drag & drop overlay */}
      {isDragging && (
        <div class="drop-overlay">
          <span>Drop CAD or STL file to open locally</span>
          <span style={{ fontSize: '13px', fontWeight: 500 }}>Files stay on your device</span>
        </div>
      )}

      {/* Top Floating Capsule Navbar */}
      <header class="hud-nav">
        <div class="hud-nav-left">
          <a href="/" class="brand-mark">{copy.chrome.brandName}</a>
          <span class="privacy-pill">
            <span class="privacy-dot" aria-hidden="true" />
            <span>100% local in your browser</span>
          </span>
        </div>

        <nav class="hud-tabs" aria-label="Workspace mode">
          {ROUTE_PATHS.map((tab) => (
            <a
              key={tab.key}
              href={tab.href}
              class={`hud-tab ${route === tab.key ? 'active' : ''}`}
              aria-current={route === tab.key ? 'page' : undefined}
            >
              {tab.label}
            </a>
          ))}
        </nav>

        <div class="hud-nav-right">
          <button
            type="button"
            class="hud-chip-btn"
            onClick={() => fileInputRef.current?.click()}
            title="Open a local STEP, STP, IGES, STL, OBJ, or GLB file"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="17 8 12 3 7 8" />
              <line x1="12" y1="3" x2="12" y2="15" />
            </svg>
            <span class="btn-label-desktop">{copy.chrome.toolbar.openFile}</span>
          </button>

          <button
            type="button"
            class="hud-chip-btn hud-unit-pill"
            data-testid="unit-toggle"
            onClick={() => setUnit((u) => (u === 'mm' ? 'in' : 'mm'))}
            title="Toggle millimeters and inches"
          >
            {unit === 'mm' ? 'mm' : 'in'}
          </button>

          <button
            type="button"
            class="hud-icon-btn"
            onClick={() => modelGroupRef.current && fitCameraToGroup(modelGroupRef.current, isDefaultModel)}
            title={copy.chrome.toolbar.resetView}
            aria-label={copy.chrome.toolbar.resetView}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
              <path d="M3 3v5h5" />
            </svg>
          </button>
        </div>
      </header>

      {/* Secondary Floating Status Pills (File/Tree & Live Specs/Print Check) */}
      <div class="hud-status-row">
        <button
          type="button"
          class={`hud-meta-pill ${treeOpen ? 'active' : ''}`}
          data-testid="tree-toggle"
          onClick={() => setTreeOpen((o) => !o)}
          title="Toggle assembly tree"
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
            <polyline points="14 2 14 8 20 8" />
          </svg>
          <span class="pill-truncate">
            {modelName} <span class="hud-meta-extra">({modelSizeText})</span>
          </span>
        </button>

        <button
          type="button"
          class={`hud-meta-pill hud-mono ${statsOpen ? 'active' : ''}`}
          data-testid="stats-toggle"
          onClick={() => {
            setStatsOpen((o) => !o);
            if (!statsOpen && editorOpen && window.innerWidth < 1100) setEditorOpen(false);
          }}
          title="Toggle dimensions and 3D print pre-check"
        >
          <span class="pill-truncate">
            {formatDimensionsTriple(metrics.sizeX, metrics.sizeY, metrics.sizeZ, unit)}
            <span class="hud-meta-extra">
              {' · '}
              {metrics.volumeCm3.toFixed(1)} cm³
              {' · '}
              {Math.round(printEst.weightGrams)} g {material}
            </span>
          </span>
        </button>
      </div>

      {/* Assembly Tree Drawer (Left) */}
      {treeOpen && (
        <aside class="hud-drawer hud-drawer-left" aria-label="Assembly tree">
          <div class="hud-drawer-header">
            <span class="hud-drawer-title">{copy.chrome.toolbar.modelTree} ({parts.length})</span>
            <button type="button" class="tree-eye" onClick={() => setTreeOpen(false)} aria-label="Close">×</button>
          </div>
          <div class="tree-list">
            {parts.map((p) => (
              <div key={p.id} class={`tree-row ${selectedPartId === p.id ? 'selected' : ''}`}>
                <button type="button" class="tree-row-name" onClick={() => selectPart(p.id)}>
                  <span class="tree-dot" style={{ background: p.color }} aria-hidden="true" />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.name}</span>
                </button>
                <button
                  type="button"
                  class="tree-eye"
                  onClick={() => togglePartVisibility(p.id)}
                  aria-label={p.visible ? `Hide ${p.name}` : `Show ${p.name}`}
                  title={p.visible ? 'Hide part' : 'Show part'}
                >
                  {p.visible ? (
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                      <circle cx="12" cy="12" r="3" />
                    </svg>
                  ) : (
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                      <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
                      <line x1="1" y1="1" x2="23" y2="23" />
                    </svg>
                  )}
                </button>
              </div>
            ))}
          </div>
          <div class="drawer-section">
            <button type="button" class="action-btn" onClick={() => handleLoadSample(false)}>
              {copy.chrome.toolbar.loadSample}
            </button>
          </div>
        </aside>
      )}

      {/* Print Pre-Check & Bounding Box Drawer (Right) */}
      {statsOpen && !editorOpen && (
        <aside class="hud-drawer hud-drawer-right" aria-label="Dimensions and print check">
          <div class="hud-drawer-header">
            <span class="hud-drawer-title">Part Specs & Print Check</span>
            <button type="button" class="tree-eye" onClick={() => setStatsOpen(false)} aria-label="Close">×</button>
          </div>

          <div class="drawer-kv-grid">
            <div class="drawer-kv">
              <div class="drawer-kv-label">{copy.chrome.toolbar.triangles}</div>
              <div class="drawer-kv-value">{metrics.triangleCount.toLocaleString()}</div>
            </div>
            <div class="drawer-kv">
              <div class="drawer-kv-label">{copy.chrome.toolbar.volume}</div>
              <div class="drawer-kv-value">{metrics.volumeCm3.toFixed(1)} cm³</div>
            </div>
            <div class="drawer-kv">
              <div class="drawer-kv-label">Width (X)</div>
              <div class="drawer-kv-value">{formatDim(metrics.sizeX, unit)} {unit}</div>
            </div>
            <div class="drawer-kv">
              <div class="drawer-kv-label">Height (Y)</div>
              <div class="drawer-kv-value">{formatDim(metrics.sizeY, unit)} {unit}</div>
            </div>
          </div>

          <div class="drawer-kv" style={{ marginBottom: '10px' }}>
            <div class="drawer-kv-label">Depth (Z) · Surface area</div>
            <div class="drawer-kv-value">
              {formatDim(metrics.sizeZ, unit)} {unit} · {metrics.surfaceAreaCm2.toFixed(1)} cm²
            </div>
          </div>

          <div class="drawer-section">
            <div class="drawer-label-row">
              <span>Filament</span>
              <span class="hud-mono">{printEst.weightGrams.toFixed(1)} g · ~{printEst.formattedTime}</span>
            </div>
            <div class="seg-row">
              {(['PLA', 'PETG', 'ABS'] as FilamentMaterial[]).map((mat) => (
                <button
                  key={mat}
                  type="button"
                  class={`seg-btn ${material === mat ? 'active' : ''}`}
                  onClick={() => setMaterial(mat)}
                >
                  {mat}
                </button>
              ))}
            </div>
            <div class="drawer-label-row" style={{ marginTop: '6px' }}>
              <span>Infill</span>
              <span class="hud-mono">{infill}%</span>
            </div>
            <input
              type="range"
              min="5"
              max="100"
              step="5"
              value={infill}
              class="hud-slider"
              onInput={(e) => setInfill(Number(e.currentTarget.value))}
            />
          </div>

          <div class="drawer-section">
            <div class="drawer-label-row">
              <span>Build plate check</span>
            </div>
            <div class="seg-row">
              {PRINT_BEDS.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  class={`seg-btn ${bedId === b.id ? 'active' : ''}`}
                  onClick={() => setBedId(b.id)}
                >
                  {b.id === 'bambu' ? '256³' : b.id === 'prusa' ? 'MK4' : '220'}
                </button>
              ))}
            </div>
            <div class={`bed-status ${fitsBed ? 'ok' : 'warn'}`}>
              <span>{fitsBed ? '✓' : '!'}</span>
              <span>{fitsBed ? `Fits ${selectedBed.label}` : `Exceeds ${selectedBed.label}`}</span>
            </div>
          </div>
        </aside>
      )}

      {/* STL Editor Drawer (Right) */}
      {editorOpen && (
        <aside class="hud-drawer hud-drawer-right" aria-label="STL Editor controls">
          <div class="hud-drawer-header">
            <span class="hud-drawer-title">STL Editor</span>
            <div style={{ display: 'flex', gap: '4px' }}>
              <button
                type="button"
                class="seg-btn"
                style={{ flex: 'none', padding: '0 8px', height: '24px' }}
                disabled={undoCount === 0}
                onClick={handleUndo}
              >
                Undo{undoCount > 0 ? ` (${undoCount})` : ''}
              </button>
              <button type="button" class="tree-eye" onClick={() => setEditorOpen(false)} aria-label="Close">×</button>
            </div>
          </div>

          <div>
            <div class="drawer-label-row">
              <span>{copy.chrome.toolbar.scale}</span>
              <span class="hud-mono">{formatDim(metrics.sizeX, unit)} {unit} wide</span>
            </div>
            <div class="mini-input-row">
              <input
                type="number"
                class="mini-input"
                value={scalePercent}
                aria-label="Scale percent"
                onInput={(e) => setScalePercent(e.currentTarget.value)}
              />
              <button
                type="button"
                class="seg-btn"
                style={{ flex: 'none', padding: '0 10px', height: '30px' }}
                data-testid="apply-scale"
                onClick={() => applyScalePercent(Number(scalePercent))}
              >
                Apply %
              </button>
            </div>
            <div class="seg-row">
              <button type="button" class="seg-btn" onClick={() => applyScalePercent(50)}>50%</button>
              <button type="button" class="seg-btn" onClick={() => applyScalePercent(125)}>125%</button>
              <button type="button" class="seg-btn" onClick={() => applyScalePercent(200)}>200%</button>
            </div>
            <div class="mini-input-row">
              <input
                type="number"
                step="0.5"
                class="mini-input"
                value={targetWidthMm}
                aria-label="Target width"
                onInput={(e) => setTargetWidthMm(e.currentTarget.value)}
              />
              <button
                type="button"
                class="seg-btn"
                style={{ flex: 'none', padding: '0 10px', height: '30px' }}
                onClick={applyTargetWidth}
              >
                Set {unit}
              </button>
            </div>
          </div>

          <div class="drawer-section">
            <div class="drawer-label-row">
              <span>{copy.chrome.toolbar.rotate}</span>
              <span class="hud-mono">{rotateDeg}°</span>
            </div>
            <div class="mini-input-row">
              <input
                type="number"
                class="mini-input"
                value={rotateDeg}
                aria-label="Rotation angle in degrees"
                onInput={(e) => setRotateDeg(e.currentTarget.value)}
              />
              <button type="button" class="seg-btn" onClick={() => applyRotate('x', Number(rotateDeg) || 90)}>X</button>
              <button type="button" class="seg-btn" onClick={() => applyRotate('y', Number(rotateDeg) || 90)}>Y</button>
              <button type="button" class="seg-btn" onClick={() => applyRotate('z', Number(rotateDeg) || 90)}>Z</button>
            </div>
          </div>

          <div class="drawer-section">
            <div class="drawer-label-row">
              <span>{copy.chrome.toolbar.mirror} & bed</span>
            </div>
            <div class="seg-row">
              <button type="button" class="seg-btn" onClick={() => applyMirror('x')}>Flip X</button>
              <button type="button" class="seg-btn" onClick={() => applyMirror('y')}>Flip Y</button>
              <button type="button" class="seg-btn" onClick={() => applyMirror('z')}>Flip Z</button>
            </div>
            <button type="button" class="action-btn" onClick={applyDropToBed}>Drop flat to bed</button>
          </div>

          <div class="drawer-section">
            <div class="drawer-label-row">
              <span>{copy.chrome.toolbar.planeCut}</span>
              <span class="hud-mono">{Math.round(cutRatio * 100)}%</span>
            </div>
            <div class="seg-row">
              {(['x', 'y', 'z'] as Axis[]).map((ax) => (
                <button
                  key={ax}
                  type="button"
                  class={`seg-btn ${cutAxis === ax ? 'active' : ''}`}
                  onClick={() => setCutAxis(ax)}
                >
                  {ax.toUpperCase()}
                </button>
              ))}
            </div>
            <input
              type="range"
              min="0.1"
              max="0.9"
              step="0.02"
              value={cutRatio}
              class="hud-slider"
              onInput={(e) => setCutRatio(Number(e.currentTarget.value))}
            />
            <div class="seg-row" style={{ marginTop: '6px' }}>
              <button
                type="button"
                class={`seg-btn ${cutKeep === 'negative' ? 'active' : ''}`}
                onClick={() => setCutKeep('negative')}
              >
                Keep lower
              </button>
              <button
                type="button"
                class={`seg-btn ${cutKeep === 'positive' ? 'active' : ''}`}
                onClick={() => setCutKeep('positive')}
              >
                Keep upper
              </button>
            </div>
            <button
              type="button"
              class="action-btn accent"
              data-testid="apply-plane-cut"
              onClick={applyPlaneCut}
            >
              Apply plane cut
            </button>
          </div>

          <div class="drawer-section">
            <button
              type="button"
              class="action-btn primary"
              onClick={() => void handleExport('stl', '_edited')}
            >
              {copy.chrome.toolbar.downloadEditedStl}
            </button>
          </div>
        </aside>
      )}

      {/* Projected 3D Caliper Distance Badge */}
      {measureDistanceMm !== null && measureLabelPos && (
        <div
          class="measure-label-3d"
          data-testid="measure-badge"
          style={{ left: `${measureLabelPos.x}px`, top: `${measureLabelPos.y}px` }}
        >
          {formatDistance(measureDistanceMm, unit)}
        </div>
      )}

      {/* Loading / Progress Toast */}
      {loadingPhase && (
        <div class="hud-toast" role="status" aria-live="polite">
          <span>{loadingPhase}</span>
          <button
            type="button"
            class="seg-btn"
            style={{ flex: 'none', padding: '0 10px', height: '26px' }}
            onClick={() => {
              parseTaskRef.current?.cancel();
              setLoadingPhase(null);
            }}
          >
            Cancel
          </button>
        </div>
      )}

      {/* Error / Warning / Confirmation Toast */}
      {!loadingPhase && toast && (
        <div class={`hud-toast ${toast.kind}`} role="alert" data-testid="hud-toast">
          <span>{toast.text}</span>
          {toast.showRecover && (
            <button
              type="button"
              class="seg-btn"
              style={{ flex: 'none', padding: '0 10px', height: '26px' }}
              data-testid="recover-sample"
              onClick={() => handleLoadSample(true)}
            >
              {copy.chrome.toolbar.loadSample}
            </button>
          )}
          <button
            type="button"
            class="tree-eye"
            onClick={() => setToast(null)}
            aria-label="Dismiss"
          >
            ×
          </button>
        </div>
      )}

      {/* Sub-bar directly above toolbar for Section Cut or Measure Prompt */}
      {sectionOpen && (
        <div class="hud-subbar" data-testid="section-subbar">
          <div style={{ display: 'flex', gap: '3px' }}>
            {(['x', 'y', 'z'] as Axis[]).map((ax) => (
              <button
                key={ax}
                type="button"
                class={`seg-btn ${sectionAxis === ax ? 'active' : ''}`}
                style={{ padding: '0 8px', height: '26px', flex: 'none' }}
                onClick={() => setSectionAxis(ax)}
              >
                {ax.toUpperCase()}
              </button>
            ))}
          </div>
          <input
            type="range"
            min="0.05"
            max="0.95"
            step="0.01"
            value={sectionRatio}
            class="hud-slider"
            style={{ width: '128px' }}
            aria-label="Section cut offset"
            onInput={(e) => setSectionRatio(Number(e.currentTarget.value))}
          />
          <button
            type="button"
            class="seg-btn"
            style={{ padding: '0 8px', height: '26px', flex: 'none' }}
            onClick={() => {
              setSectionRatio(0.5);
              setSectionOpen(false);
            }}
          >
            Reset
          </button>
        </div>
      )}

      {!sectionOpen && activeTool === 'measure' && (
        <div class="hud-subbar" data-testid="measure-subbar">
          <span>
            {measureDistanceMm !== null
              ? `Distance: ${formatDistance(measureDistanceMm, unit)}`
              : 'Click any two points on the part surface'}
          </span>
          {measureDistanceMm !== null && (
            <button
              type="button"
              class="seg-btn"
              style={{ padding: '0 8px', height: '26px', flex: 'none' }}
              onClick={clearMeasureVisuals}
            >
              Clear
            </button>
          )}
        </div>
      )}

      {/* Bottom-Left XYZ Axis Triad & Scale Bar */}
      <div class="hud-axis-corner" aria-hidden="true">
        <svg width="56" height="56" viewBox="-28 -28 56 56">
          <line x1="0" y1="0" x2={axisLines.x[0]} y2={axisLines.x[1]} stroke="#ef4444" stroke-width="1.8" stroke-linecap="round" />
          <text x={axisLines.x[0] * 1.24} y={axisLines.x[1] * 1.24 + 3} font-size="9" font-weight="600" fill="#ef4444" text-anchor="middle">X</text>
          <line x1="0" y1="0" x2={axisLines.y[0]} y2={axisLines.y[1]} stroke="#22c55e" stroke-width="1.8" stroke-linecap="round" />
          <text x={axisLines.y[0] * 1.24} y={axisLines.y[1] * 1.24 + 3} font-size="9" font-weight="600" fill="#22c55e" text-anchor="middle">Y</text>
          <line x1="0" y1="0" x2={axisLines.z[0]} y2={axisLines.z[1]} stroke="#3b82f6" stroke-width="1.8" stroke-linecap="round" />
          <text x={axisLines.z[0] * 1.24} y={axisLines.z[1] * 1.24 + 3} font-size="9" font-weight="600" fill="#3b82f6" text-anchor="middle">Z</text>
          <circle cx="0" cy="0" r="2.2" fill="#475569" />
        </svg>
        <div class="scale-bar">
          <span class="scale-bar-label">{unit === 'mm' ? '10 mm' : '0.5 in'}</span>
          <div class="scale-bar-line" />
        </div>
      </div>

      {/* Bottom-Center Floating Frosted Engineering Toolbar */}
      <div class="hud-toolbar-wrap">
        <div class="hud-toolbar" role="toolbar" aria-label="3D inspection and editing tools">
          <div class="tool-scroll-group">
            <button
              type="button"
              class={`tool-btn ${activeTool === 'orbit' ? 'active' : ''}`}
              aria-label="Orbit"
              title="Orbit"
              onClick={() => setActiveTool('orbit')}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="9" />
                <ellipse cx="12" cy="12" rx="9" ry="4" />
              </svg>
              <span class="tool-text-hide-sm">Orbit</span>
            </button>

            <button
              type="button"
              class={`tool-btn ${activeTool === 'measure' ? 'active' : ''}`}
              data-testid="tool-measure"
              aria-label="Measure"
              title="Measure"
              onClick={() => {
                setSectionOpen(false);
                setActiveTool((t) => (t === 'measure' ? 'orbit' : 'measure'));
              }}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M21.3 15.3a2.4 2.4 0 0 1 0 3.4l-2.6 2.6a2.4 2.4 0 0 1-3.4 0L2.7 8.7a2.4 2.4 0 0 1 0-3.4l2.6-2.6a2.4 2.4 0 0 1 3.4 0Z" />
                <path d="m14.5 12.5 2-2" />
                <path d="m11.5 9.5 2-2" />
                <path d="m8.5 6.5 2-2" />
              </svg>
              <span class="tool-text-hide-sm">Measure</span>
            </button>

            <button
              type="button"
              class={`tool-btn ${sectionOpen ? 'active' : ''}`}
              data-testid="tool-section"
              aria-label="Section"
              title="Section"
              onClick={() => setSectionOpen((o) => !o)}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="3" y="3" width="18" height="18" rx="2" />
                <line x1="12" y1="3" x2="12" y2="21" stroke-dasharray="2 2" />
              </svg>
              <span class="tool-text-hide-sm">Section</span>
            </button>

            <button
              type="button"
              class={`tool-btn ${exploded ? 'active' : ''}`}
              data-testid="tool-explode"
              aria-label="Explode"
              title="Explode"
              onClick={() => setExploded((e) => !e)}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
              </svg>
              <span class="tool-text-hide-sm">Explode</span>
            </button>

            <button
              type="button"
              class={`tool-btn ${displayMode !== 'solid' ? 'active' : ''}`}
              data-testid="tool-display"
              aria-label={displayLabel}
              title={displayLabel}
              onClick={cycleDisplayMode}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <polygon points="12 2 2 7 12 12 22 7 12 2" />
                <polyline points="2 17 12 22 22 17" />
                <polyline points="2 12 12 17 22 12" />
              </svg>
              <span class="tool-text-hide-sm">{displayLabel}</span>
            </button>

            <button
              type="button"
              class={`tool-btn ${editorOpen ? 'active' : ''}`}
              data-testid="tool-edit"
              aria-label="Edit"
              title="Edit"
              onClick={() => {
                setEditorOpen((o) => !o);
                if (!editorOpen) setStatsOpen(false);
              }}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M12 20h9" />
                <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4Z" />
              </svg>
              <span class="tool-text-hide-sm">Edit</span>
            </button>
          </div>

          <div class="export-split">
            <button
              type="button"
              class="export-primary"
              data-primary
              data-testid="export-stl-btn"
              onClick={() => void handleExport('stl')}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" y1="15" x2="12" y2="3" />
              </svg>
              <span>Export .STL</span>
            </button>
            <button
              type="button"
              class="export-caret"
              aria-label="More export formats"
              onClick={() => setExportMenuOpen((o) => !o)}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <polyline points="18 15 12 9 6 15" />
              </svg>
            </button>

            {exportMenuOpen && (
              <div class="export-menu" role="menu">
                <button type="button" role="menuitem" onClick={() => void handleExport('stl')}>
                  {copy.chrome.toolbar.exportStl} <span>.stl</span>
                </button>
                <button type="button" role="menuitem" onClick={() => void handleExport('obj')}>
                  {copy.chrome.toolbar.exportObj} <span>.obj</span>
                </button>
                <button type="button" role="menuitem" onClick={() => void handleExport('glb')}>
                  {copy.chrome.toolbar.exportGlb} <span>.glb</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
