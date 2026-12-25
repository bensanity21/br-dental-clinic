// scripts/layout.js - Shared public-site header/footer chrome.
// Pages include empty slots; importing this module hydrates them once.
// Portal shells (served at /admin and /patient) do NOT use this file.

const NAV_ITEMS = [
  { href: './', label: 'Home' },
  { href: './services', label: 'Services' },
  { href: './dentists', label: 'Dentists' },
  { href: './about', label: 'About &amp; Contact' },
  { href: './privacy', label: 'Privacy' },
];

const FOOTER_ITEMS = [
  { href: './services', label: 'Services' },
  { href: './dentists', label: 'Dentists' },
  { href: './about', label: 'About &amp; Contact' },
  { href: './privacy', label: 'Privacy' },
  { href: './terms', label: 'Terms' },
  { href: './login', label: 'Sign in' },
];

function currentPage() {
  let path = window.location.pathname.replace(/\/+$/, '').split('/').pop() || '';
  path = path.replace(/\.html$/, '');
  return path && path !== 'index' ? './' + path : './';
}

function navLinksHtml() {
  const active = currentPage();
  return NAV_ITEMS.map((item) => {
    const current = item.href === active ? ' aria-current="page"' : '';
    return `<a href="${item.href}"${current}>${item.label}</a>`;
  }).join('\n        ');
}

function footerLinksHtml() {
  return FOOTER_ITEMS.map((item) => `<a href="${item.href}">${item.label}</a>`).join('\n        ');
}

/** Inject shared nav + footer into #site-header-slot / #site-footer-slot. */
export function mountSiteChrome() {
  const header = document.getElementById('site-header-slot');
  if (header) {
    header.outerHTML = `
    <header class="site-nav" id="site-header">
      <div class="site-nav-inner">
        <a class="site-brand" href="./">
          <img src="brand-icon-96.png" alt="" width="40" height="40">
          <span data-clinic="name">BR Dental Clinic</span>
        </a>
        <button type="button" class="site-nav-toggle" id="site-nav-toggle"
                aria-expanded="false" aria-controls="site-nav-links" aria-label="Toggle navigation">
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <line x1="3" y1="6" x2="21" y2="6"></line><line x1="3" y1="12" x2="21" y2="12"></line><line x1="3" y1="18" x2="21" y2="18"></line>
          </svg>
        </button>
        <nav class="site-nav-links" id="site-nav-links" aria-label="Main">
        ${navLinksHtml()}
        </nav>
        <div class="site-nav-actions">
          <a class="btn btn-outline" href="./login">Sign in</a>
          <a class="btn btn-primary btn-book" href="./book" data-booking-link><svg class="btn-icon-svg" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4.5" width="18" height="16.5" rx="2.5"></rect><path d="M8 2.5v4M16 2.5v4M3 10h18"></path></svg>Book Now</a>
        </div>
      </div>
    </header>`;
  }

  const footer = document.getElementById('site-footer-slot');
  if (footer) {
    footer.outerHTML = `
  <footer class="site-footer" id="site-footer">
    <div class="site-footer-inner">
      <span>&copy; <span data-year>2026</span> <span data-clinic="name">BR Dental Clinic</span>. All rights reserved.</span>
      <nav class="site-footer-links" aria-label="Footer">
        ${footerLinksHtml()}
      </nav>
    </div>
  </footer>`;
  }
}

/** Give the sticky header a soft shadow once the page has scrolled. */
function watchHeaderScroll() {
  const header = document.getElementById('site-header');
  if (!header) return;
  const update = () => header.classList.toggle('is-scrolled', window.scrollY > 4);
  update();
  window.addEventListener('scroll', update, { passive: true });
}

/**
 * Fetch a public page as soon as the pointer, finger or keyboard reaches its
 * link. Chrome and Edge do this from speculation-rules.json (see .htaccess).
 */
function warmNextPage() {
  if (HTMLScriptElement.supports?.('speculationrules')) return;
  const pages = new Set([...NAV_ITEMS, ...FOOTER_ITEMS, { href: './book' }].map((item) => new URL(item.href, document.baseURI).pathname));
  const warm = (event) => {
    const link = event.target.closest?.('a[href]');
    if (!link || link.origin !== window.location.origin || link.pathname === window.location.pathname) return;
    if (!pages.delete(link.pathname)) return;
    const hint = document.createElement('link');
    hint.rel = 'prefetch';
    hint.href = link.href;
    document.head.append(hint);
  };
  ['pointerover', 'touchstart', 'focusin'].forEach((name) => document.addEventListener(name, warm, { passive: true }));
}

// Auto-mount when imported (modules run after the body slots exist).
mountSiteChrome();
watchHeaderScroll();
warmNextPage();
