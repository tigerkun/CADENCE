import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import React from 'react';
import { renderToString } from 'react-dom/server';
import { windowSlice, useListWindow } from '../useListWindow';

describe('windowSlice', () => {
  it('returns first shown items', () => {
    const items = [1, 2, 3, 4, 5, 6, 7, 8];
    assert.deepStrictEqual(windowSlice(items, 3), [1, 2, 3]);
  });

  it('clamps at items.length', () => {
    assert.deepStrictEqual(windowSlice([1, 2], 5), [1, 2]);
  });

  it('handles shown 0', () => {
    assert.deepStrictEqual(windowSlice([1, 2, 3], 0), []);
  });

  it('handles empty items', () => {
    assert.deepStrictEqual(windowSlice([], 5), []);
  });

  it('negative shown treated as 0', () => {
    assert.deepStrictEqual(windowSlice([1, 2], -1), []);
  });
});

describe('useListWindow (initial render)', () => {
  function Probe<T>({ items, initial, step }: { items: T[]; initial?: number; step?: number }) {
    const result = useListWindow(items, { initial, step });
    return React.createElement('div', null,
      React.createElement('span', null, String(result.visible.length)),
      React.createElement('span', null, String(result.hasMore)),
      React.createElement('span', null, String(result.shown))
    );
  }

  it('renders initial count by default (6)', () => {
    const html = renderToString(React.createElement(Probe, { items: [1, 2, 3, 4, 5, 6, 7, 8] }));
    assert.ok(html.includes('<span>6</span>'));
    assert.ok(html.includes('<span>true</span>'));
  });

  it('clamps initial to items.length', () => {
    const html = renderToString(React.createElement(Probe, { items: [1, 2] }));
    assert.ok(html.includes('<span>2</span>'));
    assert.ok(html.includes('<span>false</span>'));
  });

  it('uses custom initial and step', () => {
    const html = renderToString(React.createElement(Probe, { items: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], initial: 4, step: 4 }));
    assert.ok(html.includes('<span>4</span>'));
    assert.ok(html.includes('<span>true</span>'));
  });

  it('empty items renders nothing and no more', () => {
    const html = renderToString(React.createElement(Probe, { items: [] }));
    assert.ok(html.includes('<span>0</span>'));
    assert.ok(html.includes('<span>false</span>'));
  });
});
