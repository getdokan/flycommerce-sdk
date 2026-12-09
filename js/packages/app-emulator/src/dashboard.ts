import { IncomingMessage, ServerResponse } from 'node:http';
import { HostPageEntry, hostPage } from './dashboard-page.js';
import { FakeHub } from './hub.js';
import { RunningServer, escapeHtml, sendHtml, sendJson, serve } from './net.js';
import { StorefrontProduct, StorefrontScriptConfig, storefrontPage } from './storefront-page.js';

/** appUrl without trailing slashes; a loop, since a regex here is slow on many slashes. */
function withoutTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === '/') end--;
  return value.slice(0, end);
}

export type { HostPageEntry, StorefrontScriptConfig };

export interface ExampleDashboardOptions {
  hub: FakeHub;
  appId: string;
  appName: string;
  /** Where the app serves its dashboard pages, e.g. http://localhost:4600 */
  appUrl: string;
  store: string;
  /** The app's dashboard.pages from app-config.json: each is framed at appUrl + its path. */
  pages: HostPageEntry[];
  /** The app's storefront.scripts from app-config.json; /storefront then runs them on an example store page. A path src is resolved against appUrl. */
  scripts?: StorefrontScriptConfig[];
  userId?: string;
  /** Products the example storefront's cart can hold, e.g. a FakeStore fixture's productList. */
  products?: StorefrontProduct[];
  /** Who a signed-in shopper is on the example storefront (default 1001). */
  customerId?: number;
  locale?: string;
  theme?: 'light' | 'dark';
  port?: number;
}

// The roles FlyCommerce issues session tokens to today.
const ROLES = ['owner', 'admin'];
// Each role is a different user, as in a real store; one user switching roles would share one user access token.
const ROLE_USERS: Record<string, string> = { owner: '1', admin: '2' };

/** A stand-in for the merchant dashboard: frames the app's pages and answers the bridge like the real one does, and runs its storefront scripts on /storefront. */
export class ExampleDashboard {
  private server: RunningServer | null = null;

  private constructor(private readonly options: ExampleDashboardOptions) {}

  static async start(options: ExampleDashboardOptions): Promise<ExampleDashboard> {
    const dashboard = new ExampleDashboard(options);
    dashboard.server = await serve((req, res, url) => dashboard.route(req, res, url), options.port);
    return dashboard;
  }

  get url(): string {
    if (!this.server) throw new Error('ExampleDashboard is not running; use ExampleDashboard.start().');
    return this.server.url;
  }

  async close(): Promise<void> {
    await this.server?.close();
    this.server = null;
  }

  private route(req: IncomingMessage, res: ServerResponse, url: URL): void {
    const { options } = this;
    const role = ROLES.includes(url.searchParams.get('role') ?? '') ? url.searchParams.get('role')! : 'owner';

    const base = withoutTrailingSlashes(options.appUrl);
    // As FlyCommerce does with a path src: appended to appUrl.
    const scripts = (options.scripts ?? []).map((script) =>
      script.src.startsWith('/') && !script.src.startsWith('//') ? { ...script, src: base + script.src } : script
    );

    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(302, {
        Location: options.pages.length === 0 && scripts.length > 0 ? '/storefront' : `/apps/${options.pages[0]?.slug ?? ''}`,
      });
      res.end();
      return;
    }

    if (req.method === 'GET' && url.pathname === '/storefront') {
      if (scripts.length === 0) {
        return sendHtml(res, 404, '<!doctype html><p>This app has no storefront scripts. Add storefront.scripts to app-config.json.</p>');
      }

      return sendHtml(
        res,
        200,
        storefrontPage({
          appId: options.appId,
          appName: options.appName,
          store: options.store,
          scripts,
          locale: options.locale ?? 'en',
          currency: 'USD',
          products: options.products,
          customerId: options.customerId,
        })
      );
    }

    // The store's own route for a script's shopper token: same-origin only, and only for the app whose scripts run here.
    const shopperToken = /^\/apps\/([A-Za-z0-9_-]{1,64})\/shopper-token$/.exec(url.pathname);

    if (req.method === 'POST' && shopperToken) {
      if (req.headers['x-requested-with'] !== 'XMLHttpRequest') {
        return sendJson(res, 403, { message: 'Ask from the store page.' });
      }

      if (shopperToken[1] !== options.appId || scripts.length === 0) {
        return sendJson(res, 404, { message: 'This app does not run on this storefront.' });
      }

      const customerId = url.searchParams.get('shopper') === 'customer' ? (options.customerId ?? 1001) : null;
      return sendJson(res, 200, {
        token: options.hub.shopperToken({ appId: options.appId, store: options.store, customerId }),
        expiresIn: 300,
      });
    }

    const page = /^\/apps\/([A-Za-z0-9_-]+)$/.exec(url.pathname);

    if (req.method === 'GET' && page) {
      if (!options.pages.some((candidate) => candidate.slug === page[1])) {
        return sendHtml(res, 404, `<!doctype html><p>This app has no page "${escapeHtml(page[1])}".</p>`);
      }

      return sendHtml(
        res,
        200,
        hostPage({
          appId: options.appId,
          appName: options.appName,
          appUrl: options.appUrl,
          store: options.store,
          slug: page[1],
          pages: options.pages,
          storefront: scripts.length > 0,
          role,
          roles: ROLES,
          locale: options.locale ?? 'en',
          theme: options.theme ?? 'light',
        })
      );
    }

    // Stands in for the dashboard's session-token endpoint, which answers only the dashboard's own origin.
    if (req.method === 'POST' && url.pathname === '/session-token') {
      return sendJson(res, 200, {
        session_token: options.hub.sessionToken({
          appId: options.appId,
          store: options.store,
          userId: options.userId ?? ROLE_USERS[role],
          role,
          dashboardOrigin: this.url,
        }),
        token_type: 'Bearer',
        expires_in: 60,
      });
    }

    if (req.method === 'GET' && url.pathname.startsWith('/admin')) {
      return sendHtml(
        res,
        200,
        `<!doctype html><p>The real dashboard would open <code>${escapeHtml(url.pathname)}</code> here.</p><p><a href="/">Back to the app</a></p>`
      );
    }

    sendJson(res, 404, { error: 'not_found' });
  }
}
