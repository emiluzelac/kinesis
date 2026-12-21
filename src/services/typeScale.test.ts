import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { styles } from './pdfLayout';

test('the PDF type scale is the on-screen scale at three quarters', () => {
  const css = readFileSync(new URL('../type.css', import.meta.url), 'utf8');
  const px = (name: string) => Number(css.match(new RegExp('--' + name + ': ([\\d.]+)'))?.[1]);
  const twins = { title: 'text-title', heading: 'text-heading', sub: 'text-lead', prose: 'text-body', small: 'text-small', label: 'text-small' } as const;
  const leading = { title: 'leading-tight', heading: 'leading-tight', sub: 'leading-snug', prose: 'leading-body', small: 'leading-body', label: 'leading-body' } as const;
  for (const [style, token] of Object.entries(twins) as [keyof typeof twins, string][]) {
    assert.equal(styles[style].size, px(token) * 0.75, style + ' size');
    assert.ok(Math.abs(styles[style].leading - styles[style].size * px(leading[style])) < 0.06, style + ' leading');
  }
});
