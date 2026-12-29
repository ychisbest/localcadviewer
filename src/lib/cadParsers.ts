import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

export type SupportedFormat = 'step' | 'stp' | 'iges' | 'igs' | 'stl' | 'obj' | 'glb' | 'gltf';

export interface ParseTask {
  promise: Promise<THREE.Group>;
  cancel: () => void;
}

const DEFAULT_SOLID_EXTS = new Set(['step', 'stp', 'iges', 'igs']);
const ALL_SUPPORTED = new Set<SupportedFormat>([
  'step',
  'stp',
  'iges',
  'igs',
  'stl',
  'obj',
  'glb',
  'gltf',
]);

export const LARGE_FILE_WARN_BYTES = 35 * 1024 * 1024;
export const VERY_LARGE_FILE_BYTES = 85 * 1024 * 1024;

export function getExtension(filename: string): string {
  const parts = filename.toLowerCase().split('.');
  return parts.length > 1 ? parts[parts.length - 1] : '';
}

export function isSupportedFile(filename: string): boolean {
  return ALL_SUPPORTED.has(getExtension(filename) as SupportedFormat);
}

export function isSolidCadFile(filename: string): boolean {
  return DEFAULT_SOLID_EXTS.has(getExtension(filename));
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function disposeObject3D(obj: THREE.Object3D): void {
  obj.traverse((child) => {
    if (child instanceof THREE.Mesh || child instanceof THREE.LineSegments || child instanceof THREE.Line) {
      child.geometry?.dispose();
      const mat = child.material;
      if (Array.isArray(mat)) {
        mat.forEach((m) => m.dispose());
      } else {
        mat?.dispose();
      }
    }
  });
}

function makeStandardMaterial(colorHex?: number): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color: colorHex ?? 0xc4ccd4,
    metalness: 0.72,
    roughness: 0.3,
  });
}

function normalizeImportedGroup(group: THREE.Group, fallbackName: string): THREE.Group {
  group.name = fallbackName;
  let partCounter = 1;
  group.traverse((child) => {
    if (child instanceof THREE.Mesh) {
      child.castShadow = true;
      child.receiveShadow = true;
      if (!child.name) {
        child.name = `Body ${partCounter}`;
      }
      child.userData = {
        ...child.userData,
        partId: `part-${partCounter}`,
        basePos: child.position.clone(),
        explodeOffset: new THREE.Vector3(0, 0, 0),
      };
      partCounter++;
      if (child.geometry && !child.geometry.attributes.normal) {
        child.geometry.computeVertexNormals();
      }
    }
  });
  return group;
}

interface OcctMesh {
  name?: string;
  color?: [number, number, number];
  attributes: {
    position: { array: number[] };
    normal?: { array: number[] };
  };
  index?: { array: number[] };
}

interface OcctResult {
  success: boolean;
  meshes: OcctMesh[];
}

function buildGroupFromOcctResult(result: OcctResult, fileName: string): THREE.Group {
  const root = new THREE.Group();
  root.name = fileName;

  result.meshes.forEach((m, idx) => {
    if (!m?.attributes?.position?.array?.length) return;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(m.attributes.position.array, 3));
    if (m.attributes.normal?.array?.length) {
      geometry.setAttribute('normal', new THREE.Float32BufferAttribute(m.attributes.normal.array, 3));
    }
    if (m.index?.array?.length) {
      geometry.setIndex(m.index.array);
    }
    if (!geometry.attributes.normal) {
      geometry.computeVertexNormals();
    }

    let colorHex = 0xc5cdd6;
    if (m.color && m.color.length === 3) {
      const c = new THREE.Color(m.color[0], m.color[1], m.color[2]);
      colorHex = c.getHex();
    }
    const mat = new THREE.MeshStandardMaterial({
      color: colorHex,
      metalness: 0.65,
      roughness: 0.32,
    });
    const mesh = new THREE.Mesh(geometry, mat);
    mesh.name = m.name && m.name.trim() ? m.name.trim() : `Body ${idx + 1}`;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    root.add(mesh);
  });

  // Compute radial/axis explode offsets for multi-body assemblies
  const box = new THREE.Box3().setFromObject(root);
  const center = new THREE.Vector3();
  const size = new THREE.Vector3();
  box.getCenter(center);
  box.getSize(size);
  const maxDim = Math.max(size.x, size.y, size.z, 10);

  root.children.forEach((child, idx) => {
    const childBox = new THREE.Box3().setFromObject(child);
    const childCenter = new THREE.Vector3();
    childBox.getCenter(childCenter);
    const dir = childCenter.clone().sub(center);
    if (dir.lengthSq() < 1e-4) {
      dir.set(0, 0, idx % 2 === 0 ? 1 : -1);
    } else {
      dir.normalize();
    }
    child.userData = {
      ...child.userData,
      partId: `part-${idx + 1}`,
      basePos: child.position.clone(),
      explodeOffset: dir.multiplyScalar(maxDim * 0.38),
    };
  });

  return root;
}

export function parseCadFile(
  file: File,
  onProgress?: (phase: string) => void,
): ParseTask {
  const ext = getExtension(file.name);
  let activeWorker: Worker | null = null;
  let cancelled = false;

  const cancel = () => {
    cancelled = true;
    if (activeWorker) {
      activeWorker.terminate();
      activeWorker = null;
    }
  };

  const promise = (async (): Promise<THREE.Group> => {
    if (!isSupportedFile(file.name)) {
      throw new Error('Unsupported file type. Open a .step, .stp, .iges, .stl, .obj, or .glb file.');
    }

    onProgress?.('Reading file locally…');
    const buffer = await file.arrayBuffer();
    if (cancelled) throw new Error('Cancelled');

    if (ext === 'stl') {
      const loader = new STLLoader();
      const geo = loader.parse(buffer);
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, makeStandardMaterial(0xc8d0d8));
      mesh.name = file.name.replace(/\.[^.]+$/, '') || 'STL Mesh';
      const group = new THREE.Group();
      group.add(mesh);
      return normalizeImportedGroup(group, file.name);
    }

    if (ext === 'obj') {
      const text = new TextDecoder().decode(buffer);
      const loader = new OBJLoader();
      const obj = loader.parse(text);
      obj.traverse((child) => {
        if (child instanceof THREE.Mesh) {
          child.material = makeStandardMaterial(0xc8d0d8);
        }
      });
      return normalizeImportedGroup(obj, file.name);
    }

    if (ext === 'glb' || ext === 'gltf') {
      const loader = new GLTFLoader();
      const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
        loader.parse(buffer, '', resolve, reject);
      });
      if (cancelled) throw new Error('Cancelled');
      return normalizeImportedGroup(gltf.scene, file.name);
    }

    if (ext === 'step' || ext === 'stp' || ext === 'iges' || ext === 'igs') {
      const format = ext === 'iges' || ext === 'igs' ? 'iges' : 'step';
      const worker = new Worker('/vendor/occt/occt-worker.js');
      activeWorker = worker;

      const result = await new Promise<OcctResult>((resolve, reject) => {
        const reqId = Date.now();
        worker.onmessage = (ev) => {
          const msg = ev.data;
          if (!msg || msg.id !== reqId) return;
          if (msg.type === 'progress') {
            onProgress?.(msg.phase || 'Processing solid geometry…');
          } else if (msg.type === 'done') {
            worker.terminate();
            activeWorker = null;
            resolve(msg.result);
          } else if (msg.type === 'error') {
            worker.terminate();
            activeWorker = null;
            reject(new Error(msg.error || 'Could not parse CAD file.'));
          }
        };
        worker.onerror = (err) => {
          worker.terminate();
          activeWorker = null;
          reject(new Error(err.message || 'Local file reader failed unexpectedly.'));
        };
        worker.postMessage(
          {
            id: reqId,
            format,
            buffer,
            params: {
              linearUnit: 'millimeter',
              linearDeflectionType: 'bounding_box_ratio',
              linearDeflection: file.size > LARGE_FILE_WARN_BYTES ? 0.005 : 0.0025,
              angularDeflection: file.size > LARGE_FILE_WARN_BYTES ? 0.65 : 0.45,
            },
          },
          [buffer],
        );
      });

      if (cancelled) throw new Error('Cancelled');
      if (!result.meshes || result.meshes.length === 0) {
        throw new Error('This file contains no solid bodies to display.');
      }
      return buildGroupFromOcctResult(result, file.name);
    }

    throw new Error('Unsupported file format.');
  })();

  return { promise, cancel };
}
