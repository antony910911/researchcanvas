// 由 public/icon.svg 產生 PWA 所需 PNG 圖示（需要 Playwright；只在修改圖示時執行）
const { chromium } = require('playwright');
const { readFileSync } = require('node:fs');
const path = require('node:path');

(async () => {
  const pub = path.join(__dirname, '..', 'public');
  const svg = readFileSync(path.join(pub, 'icon.svg'), 'utf8');
  const browser = await chromium.launch();
  const page = await browser.newPage();
  for (const [name, size] of [['icon-192.png', 192], ['icon-512.png', 512], ['apple-touch-icon.png', 180]]) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<style>html,body{margin:0;background:#f4f4f2}</style>${svg.replace('<svg ', `<svg width="${size}" height="${size}" `)}`);
    await page.screenshot({ path: path.join(pub, name) });
  }
  await browser.close();
})();
