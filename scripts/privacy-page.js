// scripts/privacy-page.js - Privacy policy page chrome, clinic info, TOC spy, print.
import './layout.js?v=2';
import { initSiteNav, initBookingLinks, stampYear, loadClinicInfo } from './site.js?v=10';

initSiteNav();
initBookingLinks();
stampYear();
loadClinicInfo();

/** Highlight the TOC entry for the section currently in view. */
function initTocSpy() {
  const links = Array.from(document.querySelectorAll('[data-toc-link]'));
  if (!links.length) return;

  const sections = links
    .map((link) => {
      const id = (link.getAttribute('href') || '').replace(/^#/, '');
      const el = id ? document.getElementById(id) : null;
      return el ? { id, el, link } : null;
    })
    .filter(Boolean);
  if (!sections.length) return;

  const setActive = (id) => {
    links.forEach((link) => {
      const match = (link.getAttribute('href') || '') === '#' + id;
      link.classList.toggle('is-active', match);
      if (match) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    });
  };

  setActive(sections[0].id);

  const observer = new IntersectionObserver(
    (entries) => {
      const visible = entries
        .filter((entry) => entry.isIntersecting)
        .sort((a, b) => b.intersectionRatio - a.intersectionRatio);
      if (visible[0]) setActive(visible[0].target.id);
    },
    {
      rootMargin: '-20% 0px -55% 0px',
      threshold: [0.1, 0.25, 0.5],
    }
  );

  sections.forEach(({ el }) => observer.observe(el));
}

/** Print / PDF action in the TOC footer. */
function initPrint() {
  const btn = document.getElementById('privacy-print-btn');
  if (!btn) return;
  btn.addEventListener('click', () => window.print());
}

initTocSpy();
initPrint();
