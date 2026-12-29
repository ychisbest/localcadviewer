import * as THREE from 'three';
import { STLExporter } from 'three/examples/jsm/exporters/STLExporter.js';
import { OBJExporter } from 'three/examples/jsm/exporters/OBJExporter.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';

export type ExportFormat = 'stl' | 'obj' | 'glb';

function sanitizeBaseName(fileName: string): string {
  const base = fileName.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9._-]+/g, '_');
  return base || 'model';
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 1500);
}

/**
 * Collects currently visible meshes into a clean temporary group with baked world positions
 * (excluding any explode offset preview? No — we keep exact visible positions so export matches canvas!).
 */
function buildExportClone(root: THREE.Group): THREE.Group {
  root.updateMatrixWorld(true);
  const cloneRoot = new THREE.Group();
  root.traverse((child) => {
    if (child instanceof THREE.Mesh && child.visible && child.geometry) {
      const clonedGeo = child.geometry.clone();
      clonedGeo.applyMatrix4(child.matrixWorld);
      const mesh = new THREE.Mesh(
        clonedGeo,
        child.material instanceof THREE.Material ? child.material.clone() : new THREE.MeshStandardMaterial(),
      );
      mesh.name = child.name || 'body';
      cloneRoot.add(mesh);
    }
  });
  return cloneRoot;
}

export function extractWorldPositions(root: THREE.Group, includeHidden = false): Float32Array {
  root.updateMatrixWorld(true);
  const chunks: Float32Array[] = [];
  let totalFloats = 0;

  root.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    if (!includeHidden && !child.visible) return;
    const geo = child.geometry;
    if (!geo || !geo.attributes.position) return;

    const nonIdx = geo.index ? geo.toNonIndexed() : geo;
    const posAttr = nonIdx.attributes.position;
    const arr = new Float32Array(posAttr.count * 3);
    const v = new THREE.Vector3();
    for (let i = 0; i < posAttr.count; i++) {
      v.fromBufferAttribute(posAttr, i).applyMatrix4(child.matrixWorld);
      arr[i * 3] = v.x;
      arr[i * 3 + 1] = v.y;
      arr[i * 3 + 2] = v.z;
    }
    if (geo.index) nonIdx.dispose();
    chunks.push(arr);
    totalFloats += arr.length;
  });

  const merged = new Float32Array(totalFloats);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.length;
  }
  return merged;
}

export async function exportModel(
  root: THREE.Group,
  sourceName: string,
  format: ExportFormat,
  suffix = '',
): Promise<{ filename: string; byteLength: number; blob: Blob }> {
  const base = sanitizeBaseName(sourceName) + suffix;
  const exportGroup = buildExportClone(root);

  try {
    if (format === 'stl') {
      const exporter = new STLExporter();
      const result = exporter.parse(exportGroup, { binary: true });
      const arrayBuf = result.buffer.slice(result.byteOffset, result.byteOffset + result.byteLength);
      const blob = new Blob([arrayBuf], { type: 'application/octet-stream' });
      const filename = `${base}.stl`;
      triggerDownload(blob, filename);
      return { filename, byteLength: blob.size, blob };
    }

    if (format === 'obj') {
      const exporter = new OBJExporter();
      const text = exporter.parse(exportGroup);
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      const filename = `${base}.obj`;
      triggerDownload(blob, filename);
      return { filename, byteLength: blob.size, blob };
    }

    const exporter = new GLTFExporter();
    const arrayBuffer = await new Promise<ArrayBuffer>((resolve, reject) => {
      exporter.parse(
        exportGroup,
        (output) => {
          if (output instanceof ArrayBuffer) resolve(output);
          else reject(new Error('Expected binary GLB output'));
        },
        (err) => reject(err),
        { binary: true },
      );
    });
    const blob = new Blob([arrayBuffer], { type: 'model/gltf-binary' });
    const filename = `${base}.glb`;
    triggerDownload(blob, filename);
    return { filename, byteLength: blob.size, blob };
  } finally {
    exportGroup.traverse((child) => {
      if (child instanceof THREE.Mesh) {
        child.geometry.dispose();
        if (child.material instanceof THREE.Material) child.material.dispose();
      }
    });
  }
}
