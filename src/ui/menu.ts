/** Context menu (right-click quick actions), rendered into whichever window the click came from. */

export interface MenuItem {
  label: string;
  /** Right-aligned detail, e.g. the command it sends. */
  hint?: string;
  action?: () => void;
  /** Opens a nested list (levels, headings…). */
  submenu?: () => MenuItem[];
  disabled?: boolean;
  /** Marks the current value in a list. */
  current?: boolean;
  separator?: boolean;
  /** Called while the pointer is on the item, e.g. to draw where a heading would take the aircraft. */
  preview?: () => void;
}

export class ContextMenu {
  private el: HTMLElement | null = null;
  private sub: HTMLElement | null = null;
  private cleanup: (() => void) | null = null;
  /** Called when no item with a preview is under the pointer any more (or the menu closes). */
  onPreviewEnd: () => void = () => {};

  /** Opens the menu at a client position of `doc`'s window. A single list (e.g. a field menu) opens scrolled to its current item. */
  open(doc: Document, x: number, y: number, title: string, items: MenuItem[]) {
    this.close();
    const el = this.list(doc, items, title);
    doc.body.append(el);
    this.el = el;
    this.place(el, x, y);
    el.querySelector<HTMLElement>('.current')?.scrollIntoView({ block: 'center' });

    const win = doc.defaultView!;
    const onDown = (e: Event) => {
      const t = e.target as Node;
      if (!this.el?.contains(t) && !this.sub?.contains(t)) this.close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') this.close();
    };
    const onBlur = () => this.close();
    // Defer so the opening click does not close it again.
    win.setTimeout(() => {
      doc.addEventListener('pointerdown', onDown, true);
      doc.addEventListener('keydown', onKey, true);
      win.addEventListener('blur', onBlur);
      win.addEventListener('resize', onBlur);
    }, 0);
    this.cleanup = () => {
      doc.removeEventListener('pointerdown', onDown, true);
      doc.removeEventListener('keydown', onKey, true);
      win.removeEventListener('blur', onBlur);
      win.removeEventListener('resize', onBlur);
    };
  }

  close() {
    this.onPreviewEnd();
    this.cleanup?.();
    this.cleanup = null;
    this.el?.remove();
    this.sub?.remove();
    this.el = this.sub = null;
  }

  get isOpen() {
    return this.el !== null;
  }

  private list(doc: Document, items: MenuItem[], title?: string): HTMLElement {
    const el = doc.createElement('div');
    el.className = 'ctx-menu';
    el.setAttribute('role', 'menu');
    if (title) {
      const h = doc.createElement('div');
      h.className = 'ctx-title';
      h.textContent = title;
      el.append(h);
    }
    for (const it of items) {
      if (it.separator) {
        el.append(Object.assign(doc.createElement('div'), { className: 'ctx-sep' }));
        continue;
      }
      const row = doc.createElement('button');
      row.type = 'button';
      row.className = ['ctx-item', it.current ? 'current' : '', it.submenu ? 'has-sub' : ''].join(' ');
      row.disabled = !!it.disabled;
      row.setAttribute('role', 'menuitem');
      const l = doc.createElement('span');
      l.textContent = it.label;
      row.append(l);
      if (it.hint || it.submenu) {
        const h = doc.createElement('span');
        h.className = 'ctx-hint';
        h.textContent = it.submenu ? '›' : it.hint!;
        row.append(h);
      }
      if (it.submenu) {
        const openSub = () => this.openSub(doc, row, it.submenu!());
        row.addEventListener('pointerenter', () => {
          this.onPreviewEnd();
          openSub();
        });
        row.addEventListener('click', openSub);
      } else {
        row.addEventListener('pointerenter', () => {
          this.closeSub(el);
          if (it.preview) it.preview();
          else this.onPreviewEnd();
        });
        row.addEventListener('pointerleave', () => this.onPreviewEnd());
        row.addEventListener('click', () => {
          this.close();
          it.action?.();
        });
      }
      el.append(row);
    }
    return el;
  }

  private closeSub(parent: HTMLElement) {
    if (this.sub && parent === this.el) {
      this.sub.remove();
      this.sub = null;
      this.el?.querySelectorAll('.open').forEach((x) => x.classList.remove('open'));
    }
  }

  private openSub(doc: Document, row: HTMLElement, items: MenuItem[]) {
    this.sub?.remove();
    this.el?.querySelectorAll('.open').forEach((x) => x.classList.remove('open'));
    row.classList.add('open');
    const sub = this.list(doc, items);
    sub.classList.add('ctx-sub');
    doc.body.append(sub);
    this.sub = sub;
    const r = row.getBoundingClientRect();
    this.place(sub, r.right + 2, r.top - 4, r.left);
    sub.querySelector<HTMLElement>('.current')?.scrollIntoView({ block: 'center' });
  }

  /** Keep the menu inside the window; flip to the left of `flipX` when there is no room on the right. */
  private place(el: HTMLElement, x: number, y: number, flipX?: number) {
    const win = el.ownerDocument.defaultView!;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let left = x;
    if (left + w > win.innerWidth - 4) left = flipX !== undefined ? flipX - w - 2 : win.innerWidth - w - 4;
    const top = Math.max(4, Math.min(y, win.innerHeight - h - 4));
    el.style.left = `${Math.max(4, left)}px`;
    el.style.top = `${top}px`;
  }
}
