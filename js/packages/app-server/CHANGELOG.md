# @flycommerce/app-server

## 0.3.0

### Minor Changes

- 816ef90: The bridge no longer takes whichever page frames the app for its dashboard. The frame must first hand over a session token FlyCommerce issued to its origin (`dashboard_origin`), checked in the page against FlyCommerce's public keys. Until then nothing else is sent to it or taken from it, dialog events included, and a page that can't is refused. A failed handshake request or key fetch, or a token signed with a key not published yet, is retried with backoff, up to every 30 seconds, and calls made meanwhile reject after 15 seconds; a token that is not for this app, names another origin or expired over a day ago is refused at once. `serveWebApp` writes the key set's address from `jwksUrl` or the server's `JWKS_URL`, so local development and staging check against their own keys; `createApp({ jwksUrl })` does the same for pages served another way, and `parentOrigin` still pins an origin outright. The check proves the frame is on one of the store's own hosts, which its storefront shares. The emulator's dashboard issues the claim and its key set allows cross-origin reads.

### Patch Changes

- Updated dependencies [816ef90]
  - @flycommerce/app-bridge@0.3.0

## 0.2.0

### Minor Changes

- 7f8dd45: Storefront apps can act for the shopper and know who they are.
  
  - `@flycommerce/app-bridge`: `verifyShopperToken()` on the server; types for `window.FlyCommerce.run()`, `can()`, `actions()`, `shopperToken()` and the `flycommerce:cart:updated` event.
  - `@flycommerce/app-server`: `authenticateShopper()` for requests from a storefront script, and `allowStorefrontCalls()` for their CORS preflight.
  - `@flycommerce/app-emulator`: products with `?search=` and the ranked search, the order filters a real store takes (unknown filters are a 400), shopper tokens, and the store actions on the example storefront with a guest or signed-in shopper.

### Patch Changes

- Updated dependencies [8954a74]
- Updated dependencies [7f8dd45]
- Updated dependencies [c22b7b0]
  - @flycommerce/app-bridge@0.2.0

## 0.1.0

- First public release.
- `reconcileWebhook` creates the new subscription before deleting the endpoint's older ones, so a failure no longer leaves the store with none.
- Storefront scripts: `app-config.json` can declare up to three under `storefront.scripts` (`handle`, an `https` `src` on the `appUrl` host, `load` of `interactive` or `idle`), and `loadAppConfig` checks them.
- `app-config.json` for every environment: a script `src` and the new `install.redirectUrl` can be paths on `appUrl`, `versionId` and `version` are optional, and `resolveAppConfig` turns the paths into URLs on a given `appUrl`.
- `appServerConfigFromEnv` reads `APP_URL`, and `REDIRECT_URI` defaults to `APP_URL/auth/callback`.
- `OAuthFlows` works across instances: the ticket and the `state` are sealed with AES-256-GCM, so give every instance the same `secret` option (at least 32 bytes) and, to finish each ticket once across them, a shared `nonces` store. Without `secret`, it behaves as before, on one instance. The cookie no longer carries the `state`, so a leaked `state` cannot finish the sign-in in another browser. A reused ticket is now refused at the callback rather than at the begin link. The second argument may still be a clock function.
- `checkAppConfig` keeps `install.redirectUrl` within FlyCommerce's limits: an ASCII host and at most 255 characters once joined to `appUrl`. `resolveAppConfig` keeps it exactly as written.
