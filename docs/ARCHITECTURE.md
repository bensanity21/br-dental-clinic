# System architecture

How a request moves through BR Dental Clinic — useful for defense and onboarding.

## Request flow

```mermaid
flowchart LR
  subgraph Client
    HTML[HTML pages<br/>index / login / admin / user]
    JS[scripts/*.js<br/>portal · site · modules]
    API[scripts/api.js<br/>fetch + CSRF + JSON]
  end

  subgraph Server
    HT[.htaccess<br/>headers · rewrite · deny rules]
    EP[api/*.php<br/>JSON endpoints]
    INC[includes/*<br/>auth · db · session · response · encryption]
    PDO[(MySQL / MariaDB<br/>clinic database)]
  end

  HTML --> JS --> API
  API -->|X-CSRF-Token + cookies| HT
  HT --> EP
  EP --> INC
  INC --> PDO
  EP -->|{success, message, data}| API
  API --> JS
```

## Layer responsibilities

| Layer | Location | Responsibility |
|-------|----------|----------------|
| Presentation (public) | `*.html` root, `css/public.css`, `scripts/site*.js` | Marketing pages, no PHI |
| Presentation (portal) | `admin.html`, `user.html`, `css/portal.css`, `scripts/portal.js` + `scripts/modules/*` | Role-based dashboards |
| API client | `scripts/api.js` | Cookies, CSRF header, 401 handling, JSON contract |
| HTTP API | `api/**/*.php` | Validation, authz (`requireLogin` / `requireRole`), JSON responses |
| Domain / shared | `includes/**/*.php` | Sessions, PDO, encryption, mail, rate limits, activity log |
| Data | `clinic.sql`, `database/migrate-*.sql` | Schema, FKs, unique constraints |
| Quality | `tests/**` | API suite, DOM XSS tests, `.htaccess` protection checks |

## Security boundaries

- **AuthN/AuthZ:** `includes/auth.php` — session + role re-checked against DB on every protected request.
- **CSRF:** `X-CSRF-Token` required on authenticated mutations; pre-auth POSTs require JSON + same-origin.
- **SQL:** PDO prepared statements (`ATTR_EMULATE_PREPARES=false`); dynamic identifiers allowlisted or schema-checked (`api/archives/restore.php`).
- **Secrets:** `config/secrets.local.php` and `.env` are gitignored; production uses environment variables.

## Frontend module map

```text
portal.js (orchestrator)
├── portal-context.js      shared ctx + escapeHtml + re-exports
├── modal.js / toast.js    UI primitives
├── api.js                 HTTP
└── modules/
    ├── users.js           accounts + archives UI
    ├── records.js         clinical records
    ├── profile.js         patient profile/settings
    ├── reports.js         reports + CSV export
    ├── activity.js        audit log
    └── availability.js    dentist schedule
site*.js                   public marketing pages only (no portal.js)
layout.js                  shared public nav/footer chrome
```

## Testing entry points

```bash
php tests/run.php                 # full API suite (incl. archive + error-helper checks)
php tests/check-htaccess.php      # Apache file protection
node --test tests/security-dom.test.mjs
node --test tests/html-structure.test.mjs
```
