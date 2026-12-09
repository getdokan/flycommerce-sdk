import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import crypto from 'node:crypto';

type Listener = (event: { source: unknown; origin: string; data: any }) => void;

const appId = 'printer';
const dashboard = 'https://shop.acme-goods.com';
const hostile = 'https://evil.example';
const productionKeys = 'https://app.flycommerce.com/.well-known/jwks.json';

const posted: { message: any; targetOrigin: string }[] = [];
const parent = { postMessage: (message: any, targetOrigin: string) => posted.push({ message, targetOrigin }) };
let listener: Listener = () => {};
const metas = new Map<string, string>();
const bodyMetas = new Map<string, string>();
const lookUp = (found: Map<string, string>) => (selector: string) => (found.has(selector) ? { content: found.get(selector) } : null);
const fakeDocument = {
  referrer: '',
  documentElement: {
    style: { setProperty: () => {} },
    lang: '',
    dir: '',
    dataset: {} as Record<string, string>,
    classList: { toggle: () => {} },
  },
  head: { querySelector: lookUp(metas) },
  querySelector: (selector: string) => lookUp(metas)(selector) ?? lookUp(bodyMetas)(selector),
  querySelectorAll: () => [],
};

Object.assign(globalThis, {
  window: {
    parent,
    location: {
      hash: '',
      pathname: '/invoices',
      search: '',
      origin: 'https://printer.example.org',
      href: 'https://printer.example.org/invoices',
    },
    history: { replaceState: () => {} },
    addEventListener: (_type: string, fn: Listener) => {
      listener = fn;
    },
    // Left registered, so a test can show what a message arriving after destroy() would do.
    removeEventListener: () => {},
  },
  document: fakeDocument,
});

const flycommerce = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const attacker = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const keysFetched: string[] = [];
const fetchModes: (string | undefined)[] = [];
const ourKeys = () => [{ ...flycommerce.publicKey.export({ format: 'jwk' }), kid: 'key_region1', alg: 'RS256', use: 'sig' }];
let publishedKeys: () => unknown[] = ourKeys;
let keysHang = false;

globalThis.fetch = (async (url: string, init?: RequestInit) => {
  keysFetched.push(String(url));
  fetchModes.push(init?.cache);
  if (keysHang) {
    return new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)));
  }
  return new Response(JSON.stringify({ keys: publishedKeys() }));
}) as typeof fetch;

const bridge = await import('../index.js');
const made: { destroy: () => void }[] = [];
// Destroyed after each test even when an assertion fails, so no handshake keeps retrying.
const createApp = (config: Parameters<typeof bridge.createApp>[0]) => {
  const app = bridge.createApp(config);
  made.push(app);
  return app;
};
const { clearDashboardKeys } = await import('../dashboard-token.js');

function sessionToken(claims: Record<string, unknown>, key = flycommerce.privateKey, kid = 'key_region1'): string {
  const now = Math.floor(Date.now() / 1000);
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const unsigned = `${part({ alg: 'RS256', typ: 'JWT', kid })}.${part({
    iss: 'https://app.flycommerce.com',
    aud: appId,
    typ: 'session',
    sub: '7',
    store_domain: 'acme.flycom.shop',
    iat: now,
    exp: now + 60,
    ...claims,
  })}`;

  return `${unsigned}.${crypto.sign('RSA-SHA256', Buffer.from(unsigned), key).toString('base64url')}`;
}

function signed(header: Record<string, unknown>, payload: unknown, key = flycommerce.privateKey): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const unsigned = `${part(header)}.${part(payload)}`;

  return `${unsigned}.${crypto.sign('RSA-SHA256', Buffer.from(unsigned), key).toString('base64url')}`;
}

function framedBy(origin: string) {
  fakeDocument.referrer = `${origin}/admin/apps/printer/invoices`;
  (globalThis as any).window.location.hash = '#nonce=chosen-by-the-framing-page';
}

function from(origin: string, data: Record<string, unknown>) {
  listener({ source: parent, origin, data: { source: 'flycom-dashboard', appId, ...data } });
}

function answer(origin: string, action: string, payload: unknown) {
  const request = posted.find((entry) => entry.message.action === action)!.message;
  from(origin, { requestId: request.requestId, action, success: true, payload });
}

const actions = () => posted.map((entry) => entry.message.action);
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const tokenRequests = () => posted.filter((entry) => entry.message.action === 'GET_SESSION_TOKEN').map((entry) => entry.message);
const failTokenRequest = (request: any) =>
  from(dashboard, { requestId: request.requestId, action: request.action, success: false, error: 'Too Many Attempts.' });
const answerTokenRequest = (request: any) =>
  from(dashboard, {
    requestId: request.requestId,
    action: request.action,
    success: true,
    payload: { session_token: sessionToken({ dashboard_origin: dashboard }), expires_in: 60 },
  });
const settledWithin = <T>(promise: Promise<T>, ms: number) =>
  Promise.race([
    promise.then(
      () => 'resolved',
      (error: Error) => error.message
    ),
    wait(ms).then(() => 'still waiting'),
  ]);

describe('who the app takes for its dashboard', () => {
  beforeEach(() => {
    posted.length = 0;
    keysFetched.length = 0;
    fetchModes.length = 0;
    metas.clear();
    bodyMetas.clear();
    clearDashboardKeys();
    publishedKeys = ourKeys;
    keysHang = false;
  });

  afterEach(() => {
    for (const app of made.splice(0)) app.destroy();
  });

  it('gives a page that frames it with its own nonce nothing, and takes nothing from it', async () => {
    framedBy(hostile);
    const app = createApp({ appId });
    const clicks: string[] = [];
    app.on('TITLE_ACTION', ({ id }) => clicks.push(id));

    app.setTitleBar({ title: 'Invoices for Jane Doe' });
    from(hostile, { event: 'TITLE_ACTION', payload: { id: 'delete-all' } });
    answer(hostile, 'APP_READY', { locale: 'ar', direction: 'rtl', theme: 'dark' });
    answer(hostile, 'GET_SESSION_TOKEN', {
      session_token: sessionToken({ dashboard_origin: hostile }, attacker.privateKey),
      expires_in: 60,
    });
    await settle();

    assert.deepStrictEqual(actions(), ['APP_READY', 'GET_SESSION_TOKEN'], 'nothing but the handshake reaches it');
    assert.deepStrictEqual(clicks, []);
    assert.strictEqual(await app.ready, null);
    assert.strictEqual(app.context, null);
    assert.strictEqual(app.embedded, false);
    assert.strictEqual(await app.confirm({ title: 'Delete every invoice?', message: 'This cannot be undone.' }), false);
    await assert.rejects(app.getSessionToken(), { message: /not the store's dashboard/ });
    assert.deepStrictEqual(actions(), ['APP_READY', 'GET_SESSION_TOKEN']);
  });

  for (const [why, token] of [
    ['a real token another store issued to its own dashboard', () => sessionToken({ dashboard_origin: 'https://acme.flycom.shop' })],
    ['a real token for another app', () => sessionToken({ dashboard_origin: hostile, aud: 'someone-else' })],
    ['a real token that names no dashboard', () => sessionToken({})],
    ['something that is not a token', () => 'not-a-jwt'],
    [
      'a token that names no key',
      () => signed({ alg: 'RS256' }, { aud: appId, typ: 'session', dashboard_origin: hostile }, attacker.privateKey),
    ],
    ['a FlyCommerce-signed token whose claims are null', () => signed({ alg: 'RS256', kid: 'key_region1' }, null)],
    [
      'a real token that expired days ago',
      () => sessionToken({ dashboard_origin: hostile, exp: Math.floor(Date.now() / 1000) - 3 * 86400 }),
    ],
  ] as const) {
    it(`refuses a page that answers with ${why}`, async () => {
      framedBy(hostile);
      const app = createApp({ appId });
      const clicks: string[] = [];
      app.on('TITLE_ACTION', ({ id }) => clicks.push(id));

      answer(hostile, 'GET_SESSION_TOKEN', { session_token: token(), expires_in: 60 });
      from(hostile, { event: 'TITLE_ACTION', payload: { id: 'delete-all' } });
      await settle();

      assert.strictEqual(app.embedded, false);
      assert.deepStrictEqual(clicks, []);
    });
  }

  it("believes the store's dashboard, on a custom domain too, once its token checks out", async () => {
    framedBy(dashboard);
    const app = createApp({ appId });
    const clicks: string[] = [];
    app.on('TITLE_ACTION', ({ id }) => clicks.push(id));

    app.setTitleBar({ title: 'Invoices' });
    from(dashboard, { event: 'VIEWPORT', payload: { top: 40, height: 700 } });
    assert.deepStrictEqual(actions(), ['APP_READY', 'GET_SESSION_TOKEN'], 'held until the dashboard is verified');

    const token = sessionToken({ dashboard_origin: dashboard });
    answer(dashboard, 'APP_READY', { locale: 'en', direction: 'ltr', theme: 'light' });
    answer(dashboard, 'GET_SESSION_TOKEN', { session_token: token, expires_in: 60 });
    await settle();

    assert.deepStrictEqual(keysFetched, [productionKeys]);
    assert.ok(actions().includes('TITLE_BAR'), 'the held title bar is sent');
    assert.ok(posted.every((entry) => entry.targetOrigin === dashboard));
    assert.deepStrictEqual(app.viewport, { top: 40, height: 700 }, 'the held event is delivered');
    assert.deepStrictEqual(await app.ready, { locale: 'en', direction: 'ltr', theme: 'light' });

    assert.strictEqual(await app.getSessionToken(), token, 'the handshake token is reused');
    assert.strictEqual(actions().filter((action) => action === 'GET_SESSION_TOKEN').length, 1);

    from(dashboard, { event: 'TITLE_ACTION', payload: { id: 'print' } });
    assert.deepStrictEqual(clicks, ['print']);
  });

  it("asks again when the dashboard's first token request fails, rather than giving up on it for good", async () => {
    framedBy(dashboard);
    const app = createApp({ appId });
    app.setTitleBar({ title: 'Invoices' });

    const first = tokenRequests()[0];
    from(dashboard, { requestId: first.requestId, action: first.action, success: false, error: 'Too Many Attempts.' });
    await new Promise((resolve) => setTimeout(resolve, 600));

    assert.strictEqual(tokenRequests().length, 2);
    assert.ok(!actions().includes('TITLE_BAR'), 'still held while the dashboard is unproven');
    const second = tokenRequests()[1];
    from(dashboard, {
      requestId: second.requestId,
      action: second.action,
      success: true,
      payload: { session_token: sessionToken({ dashboard_origin: dashboard }), expires_in: 60 },
    });
    await settle();

    assert.strictEqual(app.embedded, true);
    assert.ok(actions().includes('TITLE_BAR'));
  });

  it('believes a token signed with a key rotated in since the key set was cached, and refetches past the HTTP cache', async () => {
    framedBy(dashboard);
    createApp({ appId });
    answer(dashboard, 'GET_SESSION_TOKEN', { session_token: sessionToken({ dashboard_origin: dashboard }), expires_in: 60 });
    await settle();

    const rotated = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const before = publishedKeys;
    publishedKeys = () => [...before(), { ...rotated.publicKey.export({ format: 'jwk' }), kid: 'key_region2', alg: 'RS256', use: 'sig' }];

    try {
      posted.length = 0;
      const app = createApp({ appId });
      answer(dashboard, 'GET_SESSION_TOKEN', {
        session_token: sessionToken({ dashboard_origin: dashboard }, rotated.privateKey, 'key_region2'),
        expires_in: 60,
      });
      await settle();

      assert.strictEqual(app.embedded, true);
      assert.deepStrictEqual(fetchModes, ['default', 'no-cache']);
    } finally {
      publishedKeys = before;
    }
  });

  it('still believes the dashboard when the browser clock is hours off', async () => {
    framedBy(dashboard);
    const app = createApp({ appId });
    const hoursAgo = Math.floor(Date.now() / 1000) - 5 * 3600;
    answer(dashboard, 'GET_SESSION_TOKEN', {
      session_token: sessionToken({ dashboard_origin: dashboard, iat: hoursAgo, exp: hoursAgo + 60 }),
      expires_in: 60,
    });
    await settle();

    assert.strictEqual(app.embedded, true);
  });

  it('ignores a jwks meta tag outside <head>, where injected markup lands', async () => {
    framedBy(dashboard);
    bodyMetas.set('meta[name="flycom-jwks-url"]', 'https://keys.evil.example/jwks.json');
    createApp({ appId });
    answer(dashboard, 'GET_SESSION_TOKEN', { session_token: sessionToken({ dashboard_origin: dashboard }), expires_in: 60 });
    await settle();

    assert.deepStrictEqual(keysFetched, [productionKeys]);
  });

  it("takes the keys from createApp, then the app's own page, never from the token", async () => {
    framedBy(dashboard);
    metas.set('meta[name="flycom-jwks-url"]', 'https://staging-hub.example/.well-known/jwks.json');
    createApp({ appId });
    answer(dashboard, 'GET_SESSION_TOKEN', {
      session_token: sessionToken({ dashboard_origin: dashboard, iss: 'https://evil.example' }),
      expires_in: 60,
    });
    await settle();

    posted.length = 0;
    clearDashboardKeys();
    createApp({ appId, jwksUrl: 'http://localhost:4000/.well-known/jwks.json' });
    answer(dashboard, 'GET_SESSION_TOKEN', { session_token: sessionToken({ dashboard_origin: dashboard }), expires_in: 60 });
    await settle();

    assert.deepStrictEqual(keysFetched, [
      'https://staging-hub.example/.well-known/jwks.json',
      'http://localhost:4000/.well-known/jwks.json',
    ]);
  });
  it('keeps asking through a burst of rate limits, then believes the dashboard', async () => {
    framedBy(dashboard);
    const app = createApp({ appId });
    app.setTitleBar({ title: 'Invoices' });

    for (const backoff of [550, 1050, 2050]) {
      failTokenRequest(tokenRequests().at(-1));
      await wait(backoff);
    }
    assert.strictEqual(tokenRequests().length, 4, 'a fourth try, after three failures');
    answerTokenRequest(tokenRequests().at(-1));
    await settle();

    assert.strictEqual(app.embedded, true);
    assert.ok(actions().includes('TITLE_BAR'));
    app.destroy();
  });

  it('treats a key set that cannot be read in time as an outage to retry, not as a hostile parent', async () => {
    framedBy(dashboard);
    keysHang = true;
    const app = createApp({ appId });
    answer(dashboard, 'APP_READY', { locale: 'en', direction: 'ltr', theme: 'light' });
    answerTokenRequest(tokenRequests()[0]);

    await wait(5600);
    keysHang = false;
    assert.strictEqual(tokenRequests().length, 2, 'asked again once the key fetch gave up');
    assert.strictEqual(app.embedded, true, 'not refused');
    answerTokenRequest(tokenRequests()[1]);
    await settle();

    assert.strictEqual(app.embedded, true);
    assert.deepStrictEqual(await app.ready, { locale: 'en', direction: 'ltr', theme: 'light' });
    app.destroy();
  });

  it('retries a key set published empty, as during a rotation, instead of refusing the dashboard', async () => {
    framedBy(dashboard);
    publishedKeys = () => [];
    const app = createApp({ appId });
    answerTokenRequest(tokenRequests()[0]);
    await settle();

    publishedKeys = ourKeys;
    await wait(550);
    answerTokenRequest(tokenRequests()[1]);
    await settle();

    assert.strictEqual(app.embedded, true);
    app.destroy();
  });

  it('fails the calls still waiting when the app is destroyed mid-handshake, and stays shut after', async () => {
    framedBy(dashboard);
    const app = createApp({ appId });
    const toast = app.toast('Saved');
    const token = app.getSessionToken();

    app.destroy();

    assert.match(await settledWithin(toast, 50), /destroyed/);
    assert.match(await settledWithin(token, 50), /destroyed/);

    answerTokenRequest(tokenRequests()[0]);
    await settle();
    app.setTitleBar({ title: 'Invoices' });
    assert.ok(!actions().includes('TITLE_BAR'), 'a destroyed bridge does not come alive when the handshake lands');
    assert.ok(!actions().includes('TOAST'));
  });

  it('keeps the newest context when one arrives after the APP_READY answer but before the dashboard is verified', async () => {
    framedBy(dashboard);
    const app = createApp({ appId });

    answer(dashboard, 'APP_READY', { locale: 'en', direction: 'ltr', theme: 'light' });
    await settle();
    from(dashboard, { event: 'CONTEXT', payload: { locale: 'en', direction: 'ltr', theme: 'dark' } });
    answerTokenRequest(tokenRequests()[0]);
    await settle();

    assert.strictEqual(app.context?.theme, 'dark');
    app.destroy();
  });

  it('keeps only the latest of each held event, however many an unproven parent sends', async () => {
    framedBy(dashboard);
    const app = createApp({ appId });
    const seen: number[] = [];
    app.on('VIEWPORT', ({ top }) => seen.push(top));

    for (let top = 0; top < 1000; top++) from(dashboard, { event: 'VIEWPORT', payload: { top, height: 700 } });
    answerTokenRequest(tokenRequests()[0]);
    await settle();

    assert.deepStrictEqual(seen, [999]);
    app.destroy();
  });
  it('gives a page whose token names a key nobody published nothing, and asks again in case the key is new', async () => {
    framedBy(hostile);
    const app = createApp({ appId });
    const clicks: string[] = [];
    app.on('TITLE_ACTION', ({ id }) => clicks.push(id));
    app.setTitleBar({ title: 'Invoices' });

    answer(hostile, 'GET_SESSION_TOKEN', {
      session_token: sessionToken({ dashboard_origin: hostile }, attacker.privateKey, 'key_attacker'),
      expires_in: 60,
    });
    from(hostile, { event: 'TITLE_ACTION', payload: { id: 'delete-all' } });
    await wait(600);

    assert.deepStrictEqual(actions(), ['APP_READY', 'GET_SESSION_TOKEN', 'GET_SESSION_TOKEN']);
    assert.deepStrictEqual(clicks, []);
    app.destroy();
  });

  it('believes the dashboard once a key it signs with is published, even if the first token came early', async () => {
    framedBy(dashboard);
    const rotated = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const app = createApp({ appId });
    const early = { session_token: sessionToken({ dashboard_origin: dashboard }, rotated.privateKey, 'key_region2'), expires_in: 60 };
    from(dashboard, { requestId: tokenRequests()[0].requestId, action: 'GET_SESSION_TOKEN', success: true, payload: early });
    await settle();

    publishedKeys = () => [...ourKeys(), { ...rotated.publicKey.export({ format: 'jwk' }), kid: 'key_region2', alg: 'RS256', use: 'sig' }];
    await wait(550);
    from(dashboard, { requestId: tokenRequests()[1].requestId, action: 'GET_SESSION_TOKEN', success: true, payload: early });
    await settle();

    assert.strictEqual(app.embedded, true);
    app.destroy();
  });

  it('checks keys in a browser without AbortSignal.timeout', async () => {
    framedBy(dashboard);
    const timeout = AbortSignal.timeout;
    (AbortSignal as any).timeout = undefined;

    try {
      const app = createApp({ appId });
      app.setTitleBar({ title: 'Invoices' });
      answerTokenRequest(tokenRequests()[0]);
      await settle();

      assert.ok(actions().includes('TITLE_BAR'), 'verified on the first try');
      app.destroy();
    } finally {
      AbortSignal.timeout = timeout;
    }
  });

  it('delivers the rest of what it held when one app handler throws', async () => {
    framedBy(dashboard);
    const app = createApp({ appId });
    app.on('VIEWPORT', () => {
      throw new Error('a bug in the app');
    });
    app.setTitleBar({ title: 'Invoices' });
    const toast = app.toast('Saved');
    const uncaught: unknown[] = [];
    (globalThis as any).reportError = (error: unknown) => uncaught.push(error);

    try {
      from(dashboard, { event: 'VIEWPORT', payload: { top: 0, height: 700 } });
      answer(dashboard, 'APP_READY', { locale: 'en', direction: 'ltr', theme: 'dark' });
      await settle();
      answerTokenRequest(tokenRequests()[0]);
      await settle();

      assert.ok(actions().includes('TITLE_BAR'));
      assert.ok(actions().includes('TOAST'));
      assert.strictEqual(app.context?.theme, 'dark');
      assert.strictEqual(uncaught.length, 1, 'the handler error is still reported');
    } finally {
      delete (globalThis as any).reportError;
      answer(dashboard, 'TOAST', null);
      await toast;
      app.destroy();
    }
  });

  it('holds no event the bridge does not handle, so an unproven parent cannot grow what it keeps', async () => {
    framedBy(dashboard);
    const app = createApp({ appId });

    for (let n = 0; n < 1000; n++) from(dashboard, { event: `MADE_UP_${n}`, payload: {} });

    assert.strictEqual((app as any).held.length, 0);
    app.destroy();
  });
  it('asks again when the dashboard answers without a token, as an error page on the way would', async () => {
    framedBy(dashboard);
    const app = createApp({ appId });
    app.setTitleBar({ title: 'Invoices' });
    from(dashboard, { requestId: tokenRequests()[0].requestId, action: 'GET_SESSION_TOKEN', success: true, payload: '<html>' });
    await wait(550);

    answerTokenRequest(tokenRequests()[1]);
    await settle();

    assert.ok(actions().includes('TITLE_BAR'));
  });

  it('does not let a malformed CONTEXT displace the one it holds', async () => {
    framedBy(dashboard);
    const app = createApp({ appId });

    answer(dashboard, 'APP_READY', { locale: 'en', direction: 'ltr', theme: 'dark' });
    await settle();
    from(dashboard, { event: 'CONTEXT', payload: { theme: 'purple' } });
    answerTokenRequest(tokenRequests()[0]);
    await settle();

    assert.strictEqual(app.context?.theme, 'dark');
  });

  it('stops releasing held work once an app handler destroys the bridge', async () => {
    framedBy(dashboard);
    const app = createApp({ appId });
    app.on('VIEWPORT', () => app.destroy());

    from(dashboard, { event: 'VIEWPORT', payload: { top: 0, height: 700 } });
    app.setTitleBar({ title: 'Invoices' });
    answerTokenRequest(tokenRequests()[0]);
    await settle();

    assert.ok(!actions().includes('TITLE_BAR'));
  });
  it("ignores a hostile page's dialog events, and answers the dashboard's once it is verified", async () => {
    framedBy(hostile);
    const app = createApp({ appId });
    const dismissed: unknown[] = [];
    app.on('MODAL_DISMISS', (payload) => dismissed.push(payload));
    from(hostile, { event: 'MODAL_DISMISS', payload: {} });
    from(hostile, { event: 'MODAL_SYNC', payload: {} });
    answer(hostile, 'GET_SESSION_TOKEN', { session_token: sessionToken({ dashboard_origin: 'https://acme.flycom.shop' }), expires_in: 60 });
    await settle();

    assert.deepStrictEqual(actions(), ['APP_READY', 'GET_SESSION_TOKEN']);
    assert.deepStrictEqual(dismissed, []);

    posted.length = 0;
    framedBy(dashboard);
    createApp({ appId });
    from(dashboard, { event: 'MODAL_SYNC', payload: {} });
    assert.ok(!actions().includes('MODAL'), 'held until the dashboard is verified');
    answerTokenRequest(tokenRequests()[0]);
    await settle();

    assert.deepStrictEqual(posted.find((entry) => entry.message.action === 'MODAL')?.message.payload, { open: false });
  });
  it("drops a backdrop click that reached it before the dashboard was verified, since no backdrop of this frame's was up", async () => {
    framedBy(dashboard);
    const app = createApp({ appId });
    const dismissed: unknown[] = [];
    app.on('MODAL_DISMISS', (payload) => dismissed.push(payload));

    from(dashboard, { event: 'MODAL_DISMISS', payload: {} });
    answerTokenRequest(tokenRequests()[0]);
    await settle();

    assert.deepStrictEqual(dismissed, []);
  });
});
