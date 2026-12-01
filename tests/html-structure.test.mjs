import assert from 'node:assert/strict';
import { readdir, readFile, access } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

async function htmlFiles() {
  const entries = await readdir(root);
  return entries.filter((n) => n.endsWith('.html')).sort();
}

async function read(name) {
  return readFile(join(root, name), 'utf8');
}

/** Extract href/src that are local (not http, mailto, tel, #, data, javascript). */
function localRefs(html) {
  const refs = [];
  const re = /(?:href|src)=["']([^"']+)["']/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const u = m[1];
    if (/^(https?:|mailto:|tel:|#|data:|javascript:)/i.test(u)) continue;
    const path = u.split(/[?#]/)[0];
    if (path) refs.push(path);
  }
  return refs;
}

test('every root HTML page has exactly one viewport meta', async () => {
  const files = await htmlFiles();
  assert.ok(files.length >= 14, `expected >=14 html files, got ${files.length}`);
  for (const name of files) {
    const html = await read(name);
    const count = (html.match(/<meta\s+name=["']viewport["']/gi) || []).length;
    assert.equal(count, 1, `${name} has ${count} viewport tags`);
  }
});

test('every root HTML page has lang="en"', async () => {
  for (const name of await htmlFiles()) {
    const html = await read(name);
    assert.match(html, /<html[^>]*\blang=["']en["']/i, `${name} missing lang=en`);
  }
});

test('every root HTML page has a skip-link', async () => {
  for (const name of await htmlFiles()) {
    const html = await read(name);
    assert.match(html, /class=["']skip-link["']/, `${name} missing skip-link`);
  }
});

test('local href/src targets exist on disk', async () => {
  const broken = [];
  for (const name of await htmlFiles()) {
    const html = await read(name);
    for (const ref of localRefs(html)) {
      // absolute site paths start with /
      const rel = ref.startsWith('/') ? ref.slice(1) : ref;
      if (!rel || rel.endsWith('/')) continue;
      try {
        await access(join(root, rel));
      } catch {
        broken.push(`${name} -> ${ref}`);
      }
    }
  }
  assert.deepEqual(broken, [], `broken local refs:\n${broken.join('\n')}`);
});

test('form controls have labels or aria labels', async () => {
  const problems = [];
  for (const name of await htmlFiles()) {
    const html = await read(name);
    // inputs/selects/textarea without type=hidden, not inside our templates that use aria-label
    const controls = html.match(/<(input|select|textarea)\b[^>]*>/gi) || [];
    for (const tag of controls) {
      if (/type=["']hidden["']/i.test(tag)) continue;
      if (/type=["'](button|submit|reset|checkbox|radio)["']/i.test(tag) && !/aria-label=/i.test(tag)) {
        // checkbox/radio often use wrapping labels — only flag if no id/label nearby is hard; require aria-label OR id present with label for
      }
      const hasAria = /aria-label=/i.test(tag);
      const hasId = /\bid=["'][^"']+["']/i.test(tag);
      if (hasAria) continue;
      if (!hasId) {
        problems.push(`${name}: control without id or aria-label -> ${tag.slice(0, 80)}`);
      }
    }
    // Every id referenced by a control should have a matching <label for="..."> OR aria-label
    const ids = [...html.matchAll(/<(?:input|select|textarea)\b[^>]*\bid=["']([^"']+)["']/gi)].map((m) => m[1]);
    for (const id of ids) {
      const idMatch = new RegExp(`<(?:input|select|textarea)\\b[^>]*\\bid=["']${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["'][^>]*>`, 'i');
      const tagMatch = html.match(idMatch);
      if (!tagMatch) continue;
      if (/aria-label=/i.test(tagMatch[0])) continue;
      const hasLabel = new RegExp(`<label\\b[^>]*\\bfor=["']${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']`, 'i').test(html)
        || new RegExp(`<label\\b[^>]*>\\s*<[^>]+\\bid=["']${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']`, 'i').test(html);
      if (!hasLabel) problems.push(`${name}: #${id} has no <label for> and no aria-label`);
    }
  }
  assert.deepEqual(problems, [], `label issues:\n${problems.join('\n')}`);
});

test('icon-only and empty-text buttons have accessible names', async () => {
  const problems = [];
  for (const name of await htmlFiles()) {
    const html = await read(name);
    const buttons = html.match(/<button\b[^>]*>[\s\S]*?<\/button>/gi) || [];
    for (const btn of buttons) {
      if (/aria-label=/i.test(btn) || /aria-labelledby=/i.test(btn)) continue;
      const text = btn.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      if (text.length === 0) problems.push(`${name}: empty button without aria-label -> ${btn.slice(0, 100)}`);
    }
  }
  assert.deepEqual(problems, [], `button name issues:\n${problems.join('\n')}`);
});

test('stylesheets define responsive rules', async () => {
  const cssDir = join(root, 'css');
  const names = await readdir(cssDir);
  let mediaCount = 0;
  for (const n of names.filter((x) => x.endsWith('.css'))) {
    const css = await readFile(join(cssDir, n), 'utf8');
    mediaCount += (css.match(/@media/g) || []).length;
  }
  assert.ok(mediaCount >= 20, `expected >=20 @media rules in css/, got ${mediaCount}`);
});

test('booking stepper and admin fieldsets are present', async () => {
  const userHtml = await read('user.html');
  assert.match(userHtml, /class=["']booking-steps["']/, 'user.html missing booking-steps');
  assert.match(userHtml, /data-booking-step=["']3["']/, 'user.html missing step 3');
  const adminHtml = await read('admin.html');
  assert.match(adminHtml, /<fieldset class=["']settings-fieldset["']/, 'admin.html missing settings fieldset');
  assert.ok((adminHtml.match(/<fieldset class=["']settings-fieldset["']/g) || []).length >= 3, 'admin.html needs >=3 settings fieldsets');
});
