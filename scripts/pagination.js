// scripts/pagination.js - the one pagination control used by every staff list.
//
// Layout (bottom of a list): "Showing 1–10 of 48 patients" · Previous 1 … 4 5 6 … 20 Next · Rows per page.
// A compact copy (range + Previous/Next) can also sit above the list.
// It is always shown: one page shows "1" active with Previous/Next disabled,
// and an empty list shows "Showing 0 of 0".
//
// The pager owns the page and page-size state of ONE list. The list asks it
// for params() when loading, and hands back the server's pagination block
// with update(). Filters call reset() so the next load starts at page 1.

const escapeText = (value) => String(value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

/** Page buttons to show: 1 … 4 5 6 … 20 (a lone hidden page is shown, not "…"). */
export function pageWindow(page, pages) {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
  const wanted = new Set([1, pages, page - 1, page, page + 1]);
  if (page <= 3) [2, 3, 4].forEach((n) => wanted.add(n));
  if (page >= pages - 2) [pages - 3, pages - 2, pages - 1].forEach((n) => wanted.add(n));
  const sorted = [...wanted].filter((n) => n >= 1 && n <= pages).sort((a, b) => a - b);
  const out = [];
  sorted.forEach((n, i) => {
    const prev = sorted[i - 1];
    if (prev !== undefined && n - prev === 2) out.push(prev + 1);
    else if (prev !== undefined && n - prev > 2) out.push('…');
    out.push(n);
  });
  return out;
}

function resolve(target) {
  if (!target) return null;
  return typeof target === 'string' ? document.getElementById(target) : target;
}

/**
 * @param {{
 *   bottom: string|HTMLElement,          // container for the full pager
 *   top?: string|HTMLElement,            // optional compact pager above the list
 *   noun?: string, nounSingular?: string, // "patients" / "patient"
 *   sizes?: number[],                     // rows-per-page options
 *   pageSize?: number,
 *   label?: string,                       // accessible name, e.g. "Patient pages"
 *   onChange: () => void,                 // reload the list (page or size changed)
 * }} options
 */
export function createPager(options) {
  const sizes = options.sizes?.length ? options.sizes : [10, 25, 50];
  const noun = options.noun || 'records';
  const nounSingular = options.nounSingular || noun.replace(/s$/, '');
  const label = options.label || 'Pages';
  const state = { page: 1, pageSize: options.pageSize && sizes.includes(options.pageSize) ? options.pageSize : sizes[0], total: 0, pages: 1 };
  let wired = false;

  const containers = () => [resolve(options.bottom), resolve(options.top)].filter(Boolean);

  function go(page) {
    const next = Math.min(Math.max(1, Number(page) || 1), Math.max(1, state.pages));
    if (next === state.page) return;
    state.page = next;
    options.onChange();
  }

  function wire() {
    if (wired) return;
    wired = true;
    containers().forEach((root) => {
      root.addEventListener('click', (event) => {
        const button = event.target.closest('[data-pager-page]');
        if (!button || button.disabled || !root.contains(button)) return;
        event.preventDefault();
        go(button.getAttribute('data-pager-page'));
      });
      root.addEventListener('change', (event) => {
        const select = event.target.closest('[data-pager-size]');
        if (!select) return;
        const size = Number(select.value);
        if (!sizes.includes(size) || size === state.pageSize) return;
        state.pageSize = size;
        state.page = 1;
        options.onChange();
      });
    });
  }

  function rangeText() {
    if (!state.total) return 'Showing 0 of 0 ' + noun;
    const start = (state.page - 1) * state.pageSize + 1;
    const end = Math.min(state.total, state.page * state.pageSize);
    return 'Showing ' + start + '–' + end + ' of ' + state.total + ' ' + (state.total === 1 ? nounSingular : noun);
  }

  function navButtons(compact) {
    const prevDisabled = state.page <= 1 ? ' disabled' : '';
    const nextDisabled = state.page >= state.pages ? ' disabled' : '';
    const prev = '<button type="button" class="pager-btn pager-step" data-pager-page="' + (state.page - 1) + '"' + prevDisabled +
      ' aria-label="Previous page"><span aria-hidden="true">‹</span><span class="pager-step-text">Previous</span></button>';
    const next = '<button type="button" class="pager-btn pager-step" data-pager-page="' + (state.page + 1) + '"' + nextDisabled +
      ' aria-label="Next page"><span class="pager-step-text">Next</span><span aria-hidden="true">›</span></button>';
    if (compact) {
      return prev + '<span class="pager-of">Page ' + state.page + ' of ' + state.pages + '</span>' + next;
    }
    const numbers = pageWindow(state.page, state.pages).map((n) => n === '…'
      ? '<span class="pager-gap" aria-hidden="true">…</span>'
      : '<button type="button" class="pager-btn pager-num' + (n === state.page ? ' is-active" aria-current="page"' : '"') +
        ' data-pager-page="' + n + '" aria-label="Page ' + n + '">' + n + '</button>').join('');
    return prev + numbers + next;
  }

  function render() {
    wire();
    const bottom = resolve(options.bottom);
    const top = resolve(options.top);
    const range = escapeText(rangeText());
    if (bottom) {
      bottom.classList.add('pager');
      bottom.setAttribute('aria-label', label);
      bottom.innerHTML =
        '<p class="pager-range" aria-live="polite">' + range + '</p>' +
        '<div class="pager-nav">' + navButtons(false) + '</div>' +
        '<label class="pager-size"><span>Rows per page</span><select data-pager-size>' +
          sizes.map((size) => '<option value="' + size + '"' + (size === state.pageSize ? ' selected' : '') + '>' + size + '</option>').join('') +
        '</select></label>';
    }
    if (top) {
      top.classList.add('pager', 'pager--compact');
      top.setAttribute('aria-label', label + ' (top)');
      top.innerHTML = '<p class="pager-range">' + range + '</p><div class="pager-nav">' + navButtons(true) + '</div>';
    }
  }

  return {
    /** Query values for the API: { page, limit }. */
    params() { return { page: String(state.page), limit: String(state.pageSize) }; },
    get page() { return state.page; },
    get pageSize() { return state.pageSize; },
    /** Row number of the first row on this page, minus one (page 2 of 10 → 10). */
    offset() { return (state.page - 1) * state.pageSize; },
    /** Back to page 1 (search, filter, sort, tab changes). Does not reload. */
    reset() { state.page = 1; },
    /** Jump to a page the server chose (e.g. a focused record). */
    setPage(page) { state.page = Math.max(1, Number(page) || 1); },
    /**
     * Take the server's pagination block ({ page, total, total_pages }) and draw.
     * When the current page no longer exists (the last row on it was removed),
     * it moves to the last page that does and reloads; returns true then.
     */
    update(pagination, rowCount = null) {
      const total = Math.max(0, Number(pagination?.total) || 0);
      const pages = Math.max(1, Math.ceil(total / state.pageSize));
      const serverPage = Number(pagination?.page) || state.page;
      state.total = total;
      state.pages = pages;
      if (total > 0 && (state.page > pages || (rowCount === 0 && state.page > 1))) {
        state.page = Math.min(pages, Math.max(1, state.page - 1));
        render();
        options.onChange();
        return true;
      }
      state.page = Math.min(Math.max(1, serverPage), pages);
      render();
      return false;
    },
    /** Client-side paging over a full array (when the data is already local). */
    slice(rows) {
      const total = rows.length;
      state.total = total;
      state.pages = Math.max(1, Math.ceil(total / state.pageSize));
      state.page = Math.min(state.page, state.pages);
      render();
      return rows.slice(this.offset(), this.offset() + state.pageSize);
    },
    render,
  };
}
