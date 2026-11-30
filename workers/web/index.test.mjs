import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

import worker from './index.mjs';

const origin = 'https://busapp.avianjay.sbs';

function mockEnv() {
  const paths = [];
  return {
    paths,
    env: {
      ASSETS: {
        async fetch(request) {
          const path = new URL(request.url).pathname;
          paths.push(path);
          return new Response(path === '/landing' ? 'marketing' : 'flutter', {
            headers: { 'content-type': 'text/html' },
          });
        },
      },
    },
  };
}

test('site root serves the landing asset; web entry and deep links keep the Flutter shell', async () => {
  const { env, paths } = mockEnv();
  for (const [path, expectedAsset] of [
    ['/', '/landing'],
    ['/?utm_source=share', '/landing'],
    ['/app/', '/app/'],
    ['/route/tpe/123?routeId=TPE123', '/route/tpe/123'],
  ]) {
    const response = await worker.fetch(new Request(`${origin}${path}`), env);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), expectedAsset === '/landing' ? 'marketing' : 'flutter');
    assert.equal(paths.at(-1), expectedAsset);
  }
});

test('Apple association is returned before static routing', async () => {
  const { env, paths } = mockEnv();
  const response = await worker.fetch(
    new Request(`${origin}/.well-known/apple-app-site-association`),
    env,
  );
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.ok(payload.applinks.details[0].components.some((entry) => entry['/'] === '/route/*'));
  assert.deepEqual(paths, []);
});

const landing = readFileSync(new URL('../../web/landing.html', import.meta.url), 'utf8');
const compatibilityScript = landing.match(/<script>([\s\S]*?)<\/script>/)?.[1];
assert.ok(compatibilityScript, 'landing page must contain the legacy redirect script');

function redirectFromRoot(search, hash) {
  let target = null;
  runInNewContext(compatibilityScript, {
    URLSearchParams,
    window: {
      location: {
        search,
        hash,
        replace(value) { target = value; },
      },
    },
  });
  return target;
}

test('legacy OAuth fragments reach the App without putting the token in the request path', () => {
  assert.equal(redirectFromRoot('', '#token=secret&account_id=123'), '/app/#token=secret&account_id=123');
  assert.equal(redirectFromRoot('', '#link_status=linked'), '/app/#link_status=linked');
  assert.equal(redirectFromRoot('', '#/route/tpe/123'), '/route/tpe/123');
  assert.equal(redirectFromRoot('?utm_source=friend', ''), null);
});

const repoFile = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const serviceWorkerPaths = ['/sw.js', '/firebase-messaging-sw.js', '/flutter_service_worker.js'];
const fontCacheControl = 'public, max-age=604800, stale-while-revalidate=2592000';
const revalidate = 'public, max-age=0, must-revalidate';

function assetEnv(assets) {
  return {
    ASSETS: {
      async fetch(request) {
        const asset = assets[new URL(request.url).pathname];
        // Mirrors not_found_handling = "single-page-application".
        return new Response(asset?.body ?? 'flutter', {
          headers: {
            'content-type': asset?.type ?? 'text/html; charset=utf-8',
            'cache-control': 'public, max-age=31536000, immutable',
          },
        });
      },
    },
  };
}

async function cacheControlFor(path, assets = {}) {
  const response = await worker.fetch(new Request(`${origin}${path}`), assetEnv(assets));
  assert.equal(response.status, 200);
  return response.headers.get('cache-control');
}

test('service workers are never cached, whatever the asset layer sent', async () => {
  for (const path of serviceWorkerPaths) {
    const assets = { [path]: { body: '// sw', type: 'text/javascript' } };
    assert.equal(await cacheControlFor(path, assets), 'no-store', path);
    assert.equal(await cacheControlFor(`${path}?v=2`, assets), 'no-store', path);
  }
  assert.equal(
    await cacheControlFor('/app/sw.js', { '/app/sw.js': { body: '', type: 'text/javascript' } }),
    revalidate,
  );
});

test('fonts are cached for a week; a missing font never caches the SPA shell', async () => {
  for (const [path, type] of [
    ['/assets/fonts/MaterialIcons-Regular.otf', 'font/otf'],
    ['/assets/packages/cupertino_icons/assets/CupertinoIcons.TTF', 'font/ttf'],
    ['/fonts/a.woff', 'font/woff'],
    ['/fonts/a.woff2', 'font/woff2'],
  ]) {
    assert.equal(await cacheControlFor(path, { [path]: { body: 'font', type } }), fontCacheControl, path);
  }
  assert.equal(await cacheControlFor('/fonts/missing.woff2'), revalidate);
  assert.equal(await cacheControlFor('/main.dart.js', {
    '/main.dart.js': { body: '', type: 'text/javascript' },
  }), revalidate);
});

test('wrangler.toml sends service worker and font requests through the Worker', () => {
  const list = repoFile('wrangler.toml').match(/^run_worker_first\s*=\s*\[([\s\S]*?)\]/m)?.[1];
  assert.ok(list, 'wrangler.toml must define run_worker_first as a list');
  const patterns = [...list.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  for (const required of [
    '/',
    '/.well-known/apple-app-site-association',
    ...serviceWorkerPaths,
    '/*.otf', '/*.ttf', '/*.woff', '/*.woff2',
  ]) {
    assert.ok(patterns.includes(required), `run_worker_first is missing ${required}`);
  }
});

test('Android asset links are a static asset that survives the CI artifact', async () => {
  const body = repoFile('web/.well-known/assetlinks.json');
  const statements = JSON.parse(body);
  const manifest = repoFile('android/app/src/main/AndroidManifest.xml');
  const gradle = repoFile('android/app/build.gradle.kts');
  const app = statements.find((entry) => entry.target?.namespace === 'android_app');
  assert.ok(app, 'assetlinks.json needs an android_app statement');
  assert.ok(app.relation.includes('delegate_permission/common.handle_all_urls'));
  assert.ok(gradle.includes(`"${app.target.package_name}"`), 'package_name must match the Android applicationId');
  assert.ok(app.target.sha256_cert_fingerprints.length > 0);
  for (const fingerprint of app.target.sha256_cert_fingerprints) {
    assert.match(fingerprint, /^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  }
  assert.match(manifest, /android:autoVerify="true"/);
  assert.ok(manifest.includes(`android:host="${new URL(origin).host}"`));

  // The Worker passes the file through as JSON instead of the SPA shell.
  const path = '/.well-known/assetlinks.json';
  const response = await worker.fetch(
    new Request(`${origin}${path}`),
    assetEnv({ [path]: { body, type: 'application/json' } }),
  );
  assert.match(response.headers.get('content-type'), /^application\/json/);
  assert.deepEqual(await response.json(), statements);
  assert.equal(response.headers.get('cache-control'), revalidate);

  // upload-artifact drops hidden paths such as .well-known unless told not to.
  for (const workflow of ['.github/workflows/build.yml', '.github/workflows/release.yml']) {
    const upload = repoFile(workflow).match(/name: web-release\n\s+path: build\/web\n(?:\s+#.*\n)*\s+include-hidden-files: true/);
    assert.ok(upload, `${workflow} must upload build/web with include-hidden-files`);
  }
});
