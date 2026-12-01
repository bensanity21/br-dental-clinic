# QA verification checklist & defense log

Use this during the defense. Complete automated checks first, then fill the
manual tables. **Do not claim mobile/cross-browser sign-off until the tables
below are filled in live.**

---

## A. Automated commands (record exact output)

Run from `C:\xampp\htdocs\brdentalclinic`:

| # | Command | Expected | Result (fill in) |
|---|---------|----------|------------------|
| A1 | `C:\xampp\php\php.exe tests\run.php` | **ALL PASSED** (300+ assertions: API, archive sync, error helpers, email-verify UX) | ______ |
| A2 | `C:\xampp\php\php.exe tests\check-htaccess.php` | **File protection OK** | ______ |
| A3 | `node --test tests\security-dom.test.mjs` | **5 pass / 0 fail** | ______ |
| A4 | `node --test tests\html-structure.test.mjs` | **8 pass / 0 fail** (viewport, lang, skip-link, labels, buttons, media queries, stepper/fieldsets, local links) | ______ |
| A5 | PHP lint `api/ includes/ tests/ database/ tools/` | **0 failures** | ______ |
| A6 | `node --check` on `scripts/**/*.js` | **0 failures** | ______ |

**Automated coverage note (headless):** A4 asserts one viewport per page,
`lang="en"`, skip-link presence, form label/aria associations, button accessible
names, ≥20 `@media` rules, booking stepper + admin fieldsets, and zero broken
local `href`/`src` targets. It does **not** replace visual checks in B–D.

**Shared chrome:** Public pages hydrate nav/footer via `scripts/layout.js`
(`#site-header-slot` / `#site-footer-slot`), including **Privacy** on every
public page (including `about.html`). Portal shells keep their own sidebar.

---

## B. Desktop walkthrough — Chrome @ 1440px and 1280px

Open `http://localhost/brdentalclinic/` (or your host URL). DevTools → device toolbar.

| # | Step | 1440px | 1280px | Notes |
|---|------|--------|--------|-------|
| B1 | Home (`index.html`): layout, nav, footer **Privacy** link | ☐ | ☐ | |
| B2 | Public: services / dentists / about — no console errors | ☐ | ☐ | |
| B3 | `login.html`: skip-link (Tab first), empty-submit field errors | ☐ | ☐ | |
| B4 | Sign-in (admin MFA if enrolled) → portal loads | ☐ | ☐ | |
| B5 | **3-step booking** (`user.html`): stepper highlights Service→Date/Time→Confirm | ☐ | ☐ | |
| B6 | Book a test appointment (or cancel if one exists) + confirm modal | ☐ | ☐ | |
| B7 | Portal views: appointments table, empty states, pagination | ☐ | ☐ | |
| B8 | Admin **Settings**: three `<fieldset>` groups readable; save clinic details | ☐ | ☐ | |
| B9 | 404: visit `/no-such-page` → styled page, skip-link, relative assets | ☐ | ☐ | |
| B10 | Logout → protected URL redirects to login | ☐ | ☐ | |

---

## C. Mobile walkthrough — Chrome @ 375px (iPhone-class width)

| # | Step | Pass? | Notes |
|---|------|-------|-------|
| C1 | Home + login: no horizontal scroll | ☐ | |
| C2 | Booking: stepper stacks vertically; fields full-width | ☐ | |
| C3 | Settings cards stack; fieldsets still clear | ☐ | |
| C4 | Primary buttons ≥ ~44px tap height | ☐ | |
| C5 | 404 page usable | ☐ | |

---

## D. Multi-browser spot check

| Browser | Pages (min: index, login, booking or admin) | Pass? | Date |
|---------|-----------------------------------------------|-------|------|
| Chrome | | ☐ | |
| Edge | | ☐ | |
| Firefox | | ☐ | |
| Safari (if available) | | ☐ | |

---

## E. Environment / ops

| # | Item | Pass? |
|---|------|-------|
| E1 | Forced PHP warning → no path in HTTP body (`display_errors` off) | ☐ |
| E2 | `robots.txt`, `sitemap.xml`, `privacy.html` load | ☐ |
| E3 | Backup `tools/backup-daily.bat` paths → `brdentalclinic` | ☐ |
| E4 | `composer audit` (if Composer on host) → note advisories | ☐ |

---

## Defense sign-off

| Field | Value |
|-------|-------|
| Automated A1–A6 | All green? **Y / N** — counts: ______ |
| Desktop B1–B10 | Complete? **Y / N** |
| Mobile C1–C5 | Complete? **Y / N** |
| Browsers D | Completed: ______ |
| Reviewer | _________________ |
| Date | _________ |

**Known manual-only residual:** multi-browser and 375px visual QA cannot be
fully automated; record evidence above (screenshots optional but recommended).
