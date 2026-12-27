import type { Page } from '@playwright/test';

/** What a phone can open without a dialog: the pages drawn by the server and the sections of the start page. */
export const PUBLIC = ['/pair', '/#all', '/#retro-home', '/#retro', '/#patches', '/#saves', '/#tools', '/#vita-home', '/#vita', '/no-such-page'];

/**
 * What reads as broken on a phone, in words: text cut in the middle of a word, a short label folded onto a
 * second line, a page wider than the screen, text over text, and a note glued to the button above it.
 */
export function findBroken(page: Page, within = 'body'): Promise<string[]> {
  return page.evaluate((within) => {
    const root = document.querySelector(within)!;
    const out = new Set<string>();
    const W = document.documentElement.clientWidth;
    const name = (el: Element) => {
      const parts: string[] = [];
      for (let e: Element | null = el; e && e !== document.body && parts.length < 3; e = e.parentElement) {
        parts.unshift(e.id ? `#${e.id}` : e.tagName.toLowerCase() + [...e.classList].slice(0, 2).map((c) => `.${c}`).join(''));
      }
      return parts.join(' ');
    };
    const shown = (el: Element) => (el as HTMLElement).checkVisibility({ opacityProperty: true, visibilityProperty: true });
    // Cut on purpose: a scrolling strip, a clamped title, a label kept for screen readers.
    const floating = (el: Element) => { for (let e: Element | null = el; e && e !== root; e = e.parentElement) if (/fixed|sticky|absolute/.test(getComputedStyle(e).position)) return true; return false; };
    const cut = (el: Element) => {
      for (let e: Element | null = el; e && e !== document.body; e = e.parentElement) {
        const s = getComputedStyle(e);
        if (/auto|scroll/.test(s.overflowX) && e.scrollWidth > e.clientWidth + 1) return true;
        if (s.overflow === 'hidden' && (e.clientWidth <= 2 || e.clientHeight <= 2)) return true;
        if (s.overflow === 'hidden' && (s.textOverflow === 'ellipsis' || s.webkitLineClamp !== 'none')) return true;
        if (s.clipPath !== 'none') return true;
      }
      return false;
    };
    if (document.documentElement.scrollWidth > W + 1) out.add(`page ${document.documentElement.scrollWidth}px wide on ${W}`);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
      const el = n.parentElement!, text = n.data;
      if (!text.trim() || /^(SCRIPT|STYLE|OPTION|NOSCRIPT|TEXTAREA|TITLE)$/.test(el.tagName) || el.closest('svg,pre,select') || !shown(el) || cut(el)) continue;
      const s = getComputedStyle(el);
      range.selectNodeContents(n);
      const all = [...range.getClientRects()].filter((r) => r.width > 0);
      if (!all.length) continue;
      const over = Math.max(...all.map((r) => r.right));
      if (over > W + 1 || Math.min(...all.map((r) => r.left)) < -1) out.add(`off screen: ${name(el)} "${text.trim().slice(0, 30)}"`);
      const lines = new Set(all.map((r) => Math.round(r.top))).size;
      if (lines > 1 && text.length < 400 && s.wordBreak !== 'break-all') {
        let before = NaN;
        for (let i = 0; i < text.length; i++) {
          if (/\s/.test(text[i])) { before = NaN; continue; }
          range.setStart(n, i); range.setEnd(n, i + 1);
          const r = range.getBoundingClientRect();
          if (!r.width) continue;
          const word = (c: string) => /[\p{L}\p{N}]/u.test(c) && !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(c);
          if (r.top - before > r.height * 0.5 && i > 0 && word(text[i]) && word(text[i - 1])) {
            const w = text.slice(0, i).match(/\S*$/)![0] + '|' + text.slice(i).match(/^\S*/)![0];
            // A name no line could hold has to break somewhere.
            if (w.length < 20 && !w.includes('_')) out.add(`word cut: ${name(el)} "${w}"`);
          }
          before = r.top;
        }
      }
      const box = el.closest('button,.button,[role=button],[role=tab],.tag,.pill,.chip,.badge,th,label') ?? (parseFloat(s.borderTopLeftRadius) > 6 && s.backgroundColor !== 'rgba(0, 0, 0, 0)' ? el : null);
      if (box && lines > 1 && text.trim().length <= 12) out.add(`label folded: ${name(el)} "${text.trim()}"`);
    }
    for (const b of root.querySelectorAll('button,.button,a.btn,input:not([type=hidden]),select')) {
      const next = b.nextElementSibling;
      if (!next || !shown(b) || !shown(next) || cut(b) || !next.textContent!.trim() || next.matches('button,.button,a.btn')) continue;
      const a = b.getBoundingClientRect(), c = next.getBoundingClientRect();
      if (c.left < a.right && c.right > a.left && c.top >= a.bottom - 1 && c.top - a.bottom < 6 && !/absolute|fixed/.test(getComputedStyle(next).position)
        && a.height > 20 && c.height > 8 && getComputedStyle(b).borderTopWidth + getComputedStyle(b).backgroundColor !== '0pxrgba(0, 0, 0, 0)') out.add(`glued: ${name(b)} and ${name(next)} (${Math.round(c.top - a.bottom)}px)`);
    }
    // A hint the field is too narrow for, with nothing to say it goes on.
    const pen = document.createElement('canvas').getContext('2d')!;
    for (const f of root.querySelectorAll<HTMLInputElement>('input[placeholder]')) {
      const s = getComputedStyle(f);
      if (!shown(f) || f.value || s.textOverflow === 'ellipsis') continue;
      pen.font = `${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
      if (pen.measureText(f.placeholder).width > f.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight) + 1) out.add(`hint clipped: ${name(f)} "${f.placeholder}"`);
    }
    // Two pieces of text drawn over each other.
    const leaves = [...root.querySelectorAll('*')].filter((e) => [...e.childNodes].some((c) => c.nodeType === 3 && c.textContent!.trim()) && !e.closest('svg,select,script,style,option') && shown(e) && !cut(e) && !floating(e)).slice(0, 700)
      .map((e) => { range.selectNodeContents(e); return { e, r: range.getBoundingClientRect() }; });
    for (let i = 0; i < leaves.length; i++) for (let j = i + 1; j < leaves.length; j++) {
      const { e: a, r: p } = leaves[i], { e: b, r: q } = leaves[j];
      if (a.contains(b) || b.contains(a)) continue;
      const w = Math.min(p.right, q.right) - Math.max(p.left, q.left), h = Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top);
      if (w > 4 && h > 6 && getComputedStyle(a).display !== 'inline' && getComputedStyle(b).display !== 'inline') out.add(`over each other: ${name(a)} and ${name(b)}`);
    }
    return [...out];
  }, within);
}
