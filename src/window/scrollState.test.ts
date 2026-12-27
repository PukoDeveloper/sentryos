// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { captureScrollPositions, restoreScrollPositions } from './scrollState';

it('restores positions inside open shadow roots without overwriting subsequent user scrolls', () => {
    const root = document.createElement('div');
    const original = document.createElement('div');
    original.dataset.controlId = 'editor';
    const oldInput = document.createElement('textarea');
    original.attachShadow({ mode: 'open' }).appendChild(oldInput);
    root.appendChild(original);
    oldInput.scrollTop = 90;
    const positions = captureScrollPositions(root);

    const replacement = document.createElement('div');
    replacement.dataset.controlId = 'editor';
    const input = document.createElement('textarea');
    replacement.attachShadow({ mode: 'open' }).appendChild(input);
    root.replaceChildren(replacement);
    const nodeMap = new Map([['editor', replacement]]);
    const applied = restoreScrollPositions(root, nodeMap, positions);
    expect(input.scrollTop).toBe(90);
    input.scrollTop = 20;
    restoreScrollPositions(root, nodeMap, positions, applied);
    expect(input.scrollTop).toBe(20);
});
