/* Dedicated lazy worker for local STEP / STP / IGES parsing.
 * Loaded only on demand when a user opens a CAD solid file.
 */
let enginePromise = null;

function getEngine() {
  if (!enginePromise) {
    importScripts('/vendor/occt/occt-import-js.js');
    enginePromise = occtimportjs({
      locateFile(path) {
        return '/vendor/occt/' + path;
      },
    });
  }
  return enginePromise;
}

self.onmessage = async function (ev) {
  const { id, format, buffer, params } = ev.data || {};
  try {
    self.postMessage({ id, type: 'progress', phase: 'Preparing local CAD reader…' });
    const occt = await getEngine();
    self.postMessage({ id, type: 'progress', phase: 'Reading solid geometry…' });
    const bytes = new Uint8Array(buffer);
    const result = occt.ReadFile(format, bytes, params || {
      linearUnit: 'millimeter',
      linearDeflectionType: 'bounding_box_ratio',
      linearDeflection: 0.0025,
      angularDeflection: 0.45,
    });
    if (!result || !result.success) {
      self.postMessage({
        id,
        type: 'error',
        error: 'Could not read solid geometry from this file. Check that it is a valid STEP or IGES file.',
      });
      return;
    }
    self.postMessage({ id, type: 'done', result });
  } catch (err) {
    self.postMessage({
      id,
      type: 'error',
      error: err && err.message ? String(err.message) : 'Failed to process CAD file locally.',
    });
  }
};
