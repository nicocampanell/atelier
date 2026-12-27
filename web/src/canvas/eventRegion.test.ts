/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

// jsdom has no event regions, so this only guards the pieces: without a hit-testable box behind the
// cards, WebKit goes back to rebuilding a per-card region while zooming.
it('keeps a hit-testable box behind the cards of a large canvas', () => {
  const rule = /\.canvas-cover \{([^}]*)\}/.exec(readFileSync('src/canvas/canvas.css', 'utf8'))?.[1] ?? '';
  expect(rule).toContain('width: 120000px');
  expect(rule).not.toContain('pointer-events');
  const canvas = readFileSync('src/canvas/Canvas.tsx', 'utf8');
  expect(canvas.indexOf('className="canvas-cover"')).toBeGreaterThan(0);
  expect(canvas.indexOf('className="canvas-cover"')).toBeLessThan(canvas.indexOf('className="board-layer"'));
});
