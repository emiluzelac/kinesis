import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FaceScanSquareLinear, BodyLinear, HandShakeLinear } from '@emiluzelac/icona';
import * as icons from './SignalIcons';
import { previewLayers } from './TrackingStill';

test('the preview and player use the exact Icona tracking glyphs', () => {
  assert.deepEqual(previewLayers, [
    ['face', 'Face', FaceScanSquareLinear],
    ['body', 'Body', BodyLinear],
    ['hands', 'Hands', HandShakeLinear],
  ]);
});

test('Kinesis glyphs share the Icona Linear grid and are decorative by default', () => {
  for (const Icon of Object.values(icons)) {
    const markup = renderToStaticMarkup(createElement(Icon));
    assert.match(markup, /viewBox="0 0 24 24"/);
    assert.match(markup, /stroke="currentColor"/);
    assert.match(markup, /stroke-width="1.5"/);
    assert.match(markup, /aria-hidden="true"/);
    assert.match(markup, /data-icona="\w+Linear"/);
  }
});

test('a titled signal supports Icona sizing, color and accessible name', () => {
  const markup = renderToStaticMarkup(createElement(icons.BodySignal, {
    size: 18, color: 'purple', title: 'Pose landmarks',
  }));
  assert.match(markup, /width="18" height="18"/);
  assert.match(markup, /color="purple"/);
  assert.match(markup, /role="img"/);
  assert.match(markup, /<title>Pose landmarks<\/title>/);
  assert.doesNotMatch(markup, /aria-hidden/);
});
