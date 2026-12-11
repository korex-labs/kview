// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import SettingsItemHeader, { SettingsSortCard, SettingsSortList } from "./SettingsItemHeader";
import { moveItemById } from "./reorder";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.runOnlyPendingTimers(); vi.useRealTimers(); vi.restoreAllMocks(); });

function List({ scope, onMove }: { scope: string; onMove: (from: string, to: string) => void }) {
  const [rows, setRows] = React.useState(() => "ABCDE".split("").map(id => ({ id })));
  return <section aria-label={scope}><SettingsSortList>{rows.map(({ id }) =>
    <SettingsSortCard key={id} listId={scope} itemId={id} data-card={id}>
      <SettingsItemHeader title={id} listId={scope} itemId={id} itemIds={rows.map(row => row.id)}
        onMove={(from, to) => { onMove(from, to); setRows(prev => moveItemById(prev, from, to)); }}>
        <button>Edit {id}</button>
      </SettingsItemHeader><p>Body {id}</p>
    </SettingsSortCard>)}
  </SettingsSortList></section>;
}

function setup() {
  // jsdom has no layout. Only cards receive a measurable rectangle; a header-only
  // droppable would not collide with any of the pointer destinations below.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (!this.hasAttribute("data-card")) return new DOMRect();
    const index = Array.from(this.parentElement!.querySelectorAll('[data-card]')).indexOf(this);
    return new DOMRect(this.closest('section')?.ariaLabel === 'right' ? 200 : 0, index * 90, 150, 80);
  });
  const move = vi.fn();
  render(<><List scope="left" onMove={move} /><List scope="right" onMove={move} /></>);
  function list(name: string) {
    const region = screen.getByRole('region', { name });
    const view = within(region);
    return { handle: (id: string) => view.getByRole('button', { name: `Move ${id}` }),
      body: (id: string) => view.getByText(`Body ${id}`),
      order: () => Array.from(region.querySelectorAll<HTMLElement>('[data-card]'), el => el.dataset.card).join('') };
  }
  return { move, left: list('left'), right: list('right') };
}

function point(x: number, y: number) { return { pointerId: 1, isPrimary: true, button: 0, clientX: x, clientY: y }; }
function start(node: HTMLElement, y = 8) {
  fireEvent.pointerDown(node, point(10, y));
  fireEvent.pointerMove(document, point(20, y));
}

it('previews distant moves over the card body in both directions, committing only on release', async () => {
  const { move, left } = setup();
  for (const [target, startY, endY, before, after] of [
    ['E', 8, 425, 'ABCDE', 'BCDEA'], ['B', 368, 65, 'BCDEA', 'ABCDE'],
  ] as const) {
    start(left.handle('A'), startY);
    const overlay = screen.getByTestId('settings-drag-overlay');
    expect(overlay.textContent).toBe('A');
    const initialTransform = overlay.parentElement!.style.transform;
    fireEvent.pointerMove(left.body(target), point(70, endY));
    expect(overlay.parentElement!.style.transform).not.toBe(initialTransform);
    expect(left.order()).toBe(before);
    expect(left.body(target).closest<HTMLElement>('[data-card]')!.style.transform).toMatch(/translate/);
    expect(left.body('A').closest('[data-card]')!.getAttribute('data-placeholder')).toBe('true');
    await act(async () => { fireEvent.pointerUp(document, point(70, endY)); });
    expect(move).toHaveBeenLastCalledWith('A', target);
    expect(left.order()).toBe(after);
    expect(screen.queryByTestId('settings-drag-overlay')).toBeNull();
  }
  expect(move).toHaveBeenCalledTimes(2);
});

it('does not arm from the body or a sibling action; Escape cancels before Settings handles it', async () => {
  const { move, left } = setup();
  for (const node of [left.body('A'), left.body('A').parentElement!.querySelector('button:last-child')!]) {
    start(node as HTMLElement);
    expect(screen.queryByTestId('settings-drag-overlay')).toBeNull();
    fireEvent.pointerUp(document, point(20, 8));
  }
  start(left.handle('A'));
  fireEvent.pointerMove(left.body('E'), point(20, 425));
  expect(screen.getByTestId('settings-drag-overlay')).toBeTruthy();
  const close = vi.fn();
  const shortcut = (e: KeyboardEvent) => { if (!e.defaultPrevented) close(); };
  window.addEventListener('keydown', shortcut);
  try { await act(async () => { fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' }); }); }
  finally { window.removeEventListener('keydown', shortcut); }
  expect(close).not.toHaveBeenCalled();
  expect(screen.queryByTestId('settings-drag-overlay')).toBeNull();
  expect(move).not.toHaveBeenCalled();
  expect(left.order()).toBe('ABCDE');
});

it('clears the previous valid target over a different list with identical IDs', () => {
  const { left, right, move } = setup();
  start(left.handle('A'));
  fireEvent.pointerMove(left.body('E'), point(20, 425));
  expect(left.body('E').closest<HTMLElement>('[data-card]')!.style.transform).toMatch(/translate/);
  fireEvent.pointerMove(right.body('E'), point(220, 425));
  fireEvent.pointerUp(document, point(220, 425));
  expect(move).not.toHaveBeenCalled();
  expect(left.order()).toBe('ABCDE');
  expect(right.order()).toBe('ABCDE');
});

it.each(['outside', 'pointercancel'] as const)('abandons a preview on %s', async reason => {
  const { left, move } = setup();
  start(left.handle('A'));
  fireEvent.pointerMove(left.body('E'), point(20, 425));
  expect(left.body('E').closest<HTMLElement>('[data-card]')!.style.transform).toMatch(/translate/);
  if (reason === 'outside') {
    fireEvent.pointerMove(document.body, point(600, 500));
    await act(async () => { fireEvent.pointerUp(document, point(600, 500)); });
  } else {
    await act(async () => { fireEvent.pointerCancel(document, point(20, 425)); });
  }
  expect(move).not.toHaveBeenCalled();
  expect(screen.queryByTestId('settings-drag-overlay')).toBeNull();
  expect(left.order()).toBe('ABCDE');
});

it('offers a direct position menu without dragging; Escape dismisses it without a move', () => {
  const { left, move } = setup();
  left.handle('A').focus();
  fireEvent.click(left.handle('A'));
  fireEvent.keyDown(document.activeElement!, { key: 'End' });
  expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Position 5' }));
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(move).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(left.handle('A'));
  fireEvent.click(left.handle('A'));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Position 5' }));
  expect(move).toHaveBeenCalledExactlyOnceWith('A', 'E');
  expect(left.order()).toBe('BCDEA');
});
