// Real user journey verification invoked by site-design-library/scan.mjs via ego-browser.
export async function journey(page, capture, size) {
  // 1. Verify real 3D WebGL model loaded with substantial triangle count
  const initial = await page.evaluate(() => window.__lcvDebug?.getState());
  if (!initial || !initial.triangleCount || initial.triangleCount < 1000) {
    throw new Error(`3D sample model failed to render (${JSON.stringify(initial)})`);
  }

  // 2. Toggle unit mm -> in, open section cut, open editor drawer, and apply a real plane cut
  await page.click('[data-testid="unit-toggle"]');
  await page.click('[data-testid="tool-section"]');
  await page.click('[data-testid="tool-edit"]');
  await page.waitForSelector('[data-testid="apply-plane-cut"]', { timeout: 5000 });
  await page.click('[data-testid="apply-plane-cut"]');

  await new Promise((r) => setTimeout(r, 250));
  const afterCut = await page.evaluate(() => window.__lcvDebug?.getState());
  if (!afterCut || afterCut.volumeCm3 >= initial.volumeCm3 * 0.85) {
    throw new Error(`Plane cut did not reduce volume as expected (${initial.volumeCm3} -> ${afterCut?.volumeCm3})`);
  }

  // Verify real binary STL export bytes, header, and triangle count > 0
  const stlInfo = await page.evaluate(() => window.__lcvDebug?.exportStlInfo());
  if (!stlInfo || !stlInfo.validSize || stlInfo.triangleCount <= 100 || stlInfo.byteLength < 5000) {
    throw new Error(`Exported binary STL invalid (${JSON.stringify(stlInfo)})`);
  }

  // Close drawer on mobile before capturing result so [data-primary] remains clearly unblocked
  if (size.startsWith('375') || size.startsWith('390')) {
    await page.click('[data-testid="tool-edit"]');
    await new Promise((r) => setTimeout(r, 150));
  }
  await capture('result', '[data-primary]');

  // Close section cut before edge case
  await page.click('[data-testid="tool-section"]');

  // 3. Edge case: unsupported file triggers friendly validation error toast + recovery button
  await page.evaluate(() => {
    const input = document.querySelector('input[type="file"]');
    if (!input) throw new Error('missing file input');
    const dt = new DataTransfer();
    dt.items.add(new File(['not a valid cad'], 'broken.xyz', { type: 'text/plain' }));
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.waitForSelector('[data-testid="recover-sample"]', { timeout: 5000 });
  await capture('edge', '[data-testid="recover-sample"]');

  // 4. Recovery: click "Load sample part" to restore clean full assembly model
  await page.click('[data-testid="recover-sample"]');
  await new Promise((r) => setTimeout(r, 250));
  const recovered = await page.evaluate(() => window.__lcvDebug?.getState());
  if (!recovered || recovered.triangleCount < 10000) {
    throw new Error(`Recovery failed to restore sample assembly (${JSON.stringify(recovered)})`);
  }
  // Reset unit back to mm for clean final screenshot
  await page.click('[data-testid="unit-toggle"]');
  await capture('recovery', '[data-primary]');
}
