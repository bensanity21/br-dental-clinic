// scripts/layout.js - Shared public-site header/footer chrome.
// Pages include empty slots; importing this module hydrates them once.
// Portal shells (admin.html / user.html) do NOT use this file.

const NAV_ITEMS = [
  { href: 'index.html', label: 'Home' },
  { href: 'services.html', label: 'Services' },
  { href: 'dentists.html', label: 'Dentists' },
  { href: 'about.html', label: 'About &amp; Contact' },
  { href: 'privacy.html', label: 'Privacy' },
];

const FOOTER_ITEMS = [
  { href: 'services.html', label: 'Services' },
  { href: 'dentists.html', label: 'Dentists' },
  { href: 'about.html', label: 'About &amp; Contact' },
  { href: 'privacy.html', label: 'Privacy' },
  { href: 'login.html', label: 'Sign in' },
];

function currentPage() {
  const path = window.location.pathname.split('/').pop() || 'index.html';
  return path === '' ? 'index.html' : path;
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
        <a class="site-brand" href="index.html">
          <img src="brand-icon.png" alt="" width="40" height="40">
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
          <a class="btn btn-outline" href="login.html">Sign in</a>
          <a class="btn btn-primary" href="login.html?intent=booking" data-booking-link>Book now</a>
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

// Auto-mount when imported (modules run after the body slots exist).
mountSiteChrome();
