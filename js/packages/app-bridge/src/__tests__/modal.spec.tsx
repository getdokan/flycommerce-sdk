import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const dashboard = 'https://store.flycommerce.com';
const posted: { action: string; payload: unknown }[] = [];
const parent = { postMessage: (message: { action: string; payload: unknown }) => posted.push(message) };

vi.spyOn(window, 'parent', 'get').mockReturnValue(parent as unknown as Window);
Object.defineProperty(document, 'referrer', { value: `${dashboard}/admin/apps/export/export` });
window.location.hash = '#nonce=n-modal';
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
);

const { createApp } = await import('../index.js');

const modalStates = () => posted.filter((message) => message.action === 'MODAL').map((message) => message.payload);
const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

function fromDashboard(data: Record<string, unknown>) {
  window.dispatchEvent(Object.assign(new Event('message'), { source: parent, origin: dashboard, data }));
}

/** Mounted the way Radix mounts a dialog: in a portal on body, open until data-state says closed. */
function openDialog({ modal = true, role = 'dialog', shown = true } = {}): HTMLElement {
  const portal = document.createElement('div');
  const dialog = document.createElement('div');
  dialog.setAttribute('role', role);
  dialog.setAttribute('data-state', 'open');
  if (modal) dialog.setAttribute('aria-modal', 'true');
  // jsdom has no layout, so nothing is rendered unless a test says so.
  dialog.getClientRects = () => (shown && dialog.style.display !== 'none' ? [new DOMRect(0, 0, 100, 100)] : []) as unknown as DOMRectList;

  portal.append(dialog);
  document.body.append(portal);
  return dialog;
}

describe('telling the dashboard a modal dialog is open', () => {
  let app: ReturnType<typeof createApp>;

  beforeAll(() => {
    app = createApp({ appId: 'export', parentOrigin: dashboard });
  });

  afterEach(async () => {
    document.body.replaceChildren();
    await settle();
    posted.length = 0;
  });

  it('says open when a modal dialog opens, and closed once it starts closing', async () => {
    const dialog = openDialog();
    await settle();
    expect(modalStates()).toEqual([{ open: true }]);

    dialog.setAttribute('data-state', 'closed');
    await settle();
    expect(modalStates()).toEqual([{ open: true }, { open: false }]);
  });

  it('says closed when the dialog is removed without animating out', async () => {
    const dialog = openDialog();
    await settle();
    dialog.parentElement?.remove();
    await settle();

    expect(modalStates()).toEqual([{ open: true }, { open: false }]);
  });

  it('stays open while a second modal sits on the first, and closes with the last', async () => {
    const dialog = openDialog();
    const alert = openDialog({ role: 'alertdialog' });
    await settle();

    alert.setAttribute('data-state', 'closed');
    await settle();
    expect(modalStates()).toEqual([{ open: true }]);

    dialog.setAttribute('data-state', 'closed');
    await settle();
    expect(modalStates()).toEqual([{ open: true }, { open: false }]);
  });

  it('leaves out dialogs that are not modal, like a popover or a docked chat', async () => {
    openDialog({ modal: false });
    await settle();

    expect(modalStates()).toEqual([]);
  });

  it('says closed when a dialog is hidden by its style rather than removed', async () => {
    const dialog = openDialog();
    await settle();
    dialog.style.display = 'none';
    await settle();

    expect(modalStates()).toEqual([{ open: true }, { open: false }]);
  });

  it('leaves out a modal dialog kept mounted but invisible', async () => {
    const dialog = openDialog();
    dialog.style.visibility = 'hidden';
    await settle();

    expect(modalStates()).toEqual([]);
  });

  it('leaves out a modal dialog kept mounted but not shown', async () => {
    openDialog({ shown: false });
    await settle();

    expect(modalStates()).toEqual([]);
  });

  it('presses outside the open dialog when the merchant clicks the dashboard backdrop', async () => {
    openDialog();
    await settle();
    const presses: string[] = [];
    const record = (event: Event) => presses.push(`${event.type}:${(event.target as Element).tagName}`);
    for (const type of ['pointerdown', 'mousedown', 'click']) document.addEventListener(type, record, true);
    const heard = vi.fn();
    const stop = app.on('MODAL_DISMISS', heard);

    fromDashboard({ source: 'flycom-dashboard', appId: 'export', event: 'MODAL_DISMISS' });

    expect(presses).toEqual(['pointerdown:BODY', 'mousedown:BODY', 'click:BODY']);
    expect(heard).toHaveBeenCalledOnce();
    stop();
    for (const type of ['pointerdown', 'mousedown', 'click']) document.removeEventListener(type, record, true);
  });

  it('presses nothing when no modal dialog is open, and tells the dashboard again that none is', () => {
    const presses = vi.fn();
    document.addEventListener('pointerdown', presses, true);
    document.addEventListener('click', presses, true);

    fromDashboard({ source: 'flycom-dashboard', appId: 'export', event: 'MODAL_DISMISS' });

    expect(presses).not.toHaveBeenCalled();
    expect(modalStates()).toEqual([{ open: false }]);
    document.removeEventListener('pointerdown', presses, true);
    document.removeEventListener('click', presses, true);
  });

  it('ignores a dismiss from anywhere but the dashboard', async () => {
    openDialog();
    await settle();
    const presses = vi.fn();
    document.addEventListener('pointerdown', presses, true);
    document.addEventListener('mousedown', presses, true);

    window.dispatchEvent(
      Object.assign(new Event('message'), {
        source: parent,
        origin: 'https://attacker.example',
        data: { source: 'flycom-dashboard', appId: 'export', event: 'MODAL_DISMISS' },
      })
    );

    expect(presses).not.toHaveBeenCalled();
    document.removeEventListener('pointerdown', presses, true);
    document.removeEventListener('mousedown', presses, true);
  });

  it('answers a sync with whether a dialog is open, so the dashboard keeps its backdrop after a late load', async () => {
    openDialog();
    await settle();
    posted.length = 0;

    fromDashboard({ source: 'flycom-dashboard', appId: 'export', event: 'MODAL_SYNC' });

    expect(modalStates()).toEqual([{ open: true }]);
  });

  it('notices a dialog hidden by a delayed transition, which no mutation follows', async () => {
    const dialog = openDialog();
    await settle();
    dialog.getClientRects = () => [] as unknown as DOMRectList;

    document.dispatchEvent(new Event('transitionend'));
    document.dispatchEvent(new Event('transitionend'));
    await new Promise((resolve) => requestAnimationFrame(resolve));

    expect(modalStates()).toEqual([{ open: true }, { open: false }]);
  });

  it('reads visibility itself, where checkVisibility ignores the newer option', async () => {
    const dialog = openDialog();
    // An older engine that checks only display and content-visibility.
    dialog.checkVisibility = () => true;
    dialog.style.visibility = 'hidden';
    await settle();

    expect(modalStates()).toEqual([]);
  });

  describe('once the frame gives back the room a dialog took', () => {
    const resizes = () => posted.filter((message) => message.action === 'RESIZE');
    const frameTo = (height: number) => {
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
      window.dispatchEvent(new Event('resize'));
    };
    const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));

    it('reports its height again, so content that grew while the frame was stretched is not lost', async () => {
      frameTo(218);
      const dialog = openDialog();
      await settle();
      frameTo(618);
      dialog.remove();
      await settle();
      await nextFrame();
      const before = resizes().length;

      frameTo(218);
      await nextFrame();

      expect(resizes().length).toBe(before + 1);
    });

    it('waits for the frame to shrink, not a stretch that lands after the dialog closed', async () => {
      frameTo(218);
      const dialog = openDialog();
      await settle();
      dialog.remove();
      await settle();
      await nextFrame();
      const before = resizes().length;

      frameTo(618);
      await nextFrame();

      expect(resizes().length).toBe(before);
    });
  });

  it('says closed when the app is torn down with a dialog still open', async () => {
    openDialog();
    await settle();

    app.destroy();

    expect(modalStates()).toEqual([{ open: true }, { open: false }]);
  });
});
