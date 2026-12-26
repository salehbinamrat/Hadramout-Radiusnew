import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const gcssPath = path.resolve(__dirname, '../src/app/globals.css');

function hexToRgb(hex) {
  const clean = hex.replace('#', '');
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function luminance([r, g, b]) {
  const [rs, gs, bs] = [r, g, b].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * rs + 0.7152 * gs + 0.0722 * bs;
}

function contrastRatio(hexA, hexB) {
  const l1 = luminance(hexToRgb(hexA));
  const l2 = luminance(hexToRgb(hexB));
  const [bright, dark] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (bright + 0.05) / (dark + 0.05);
}

test('Frontend Light Mode: Glossy Olive-Turquoise & Pure White tokens meet WCAG 2.2 AAA text & UI border contrast', () => {
  const css = fs.readFileSync(gcssPath, 'utf8');
  assert.match(css, /--background:\s*#ffffff;/i);
  assert.match(css, /--foreground:\s*#0a2423;/i);
  assert.match(css, /--border:\s*#6e9a94;/i);
  assert.match(css, /--hr-option-bg:\s*#e6f3f0;/i);
  assert.match(css, /--hr-option-hover:\s*#cee8e3;/i);

  assert.ok(contrastRatio('#0a2423', '#ffffff') >= 14.0, 'Primary ink on crisp white must exceed 14:1');
  assert.ok(contrastRatio('#2d5451', '#ffffff') >= 7.0, 'Muted ink on crisp white must meet AAA >= 7:1');
  assert.ok(contrastRatio('#6e9a94', '#ffffff') >= 3.0, 'Prominent border on crisp white must meet WCAG 1.4.11 >= 3:1');
  assert.ok(contrastRatio('#0a2423', '#e6f3f0') >= 12.0, 'Option text on option background must exceed 12:1');
  assert.ok(contrastRatio('#083d3a', '#cee8e3') >= 9.0, 'Active option text on active background must exceed 9:1');
});
