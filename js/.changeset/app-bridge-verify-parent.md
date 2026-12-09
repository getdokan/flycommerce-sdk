---
'@flycommerce/app-bridge': minor
'@flycommerce/app-server': minor
'@flycommerce/app-emulator': minor
---

The bridge no longer takes whichever page frames the app for its dashboard. The frame must first hand over a session token FlyCommerce issued to its origin (`dashboard_origin`), checked in the page against FlyCommerce's public keys. Until then nothing else is sent to it or taken from it, dialog events included, and a page that can't is refused. A failed handshake request or key fetch, or a token signed with a key not published yet, is retried with backoff, up to every 30 seconds, and calls made meanwhile reject after 15 seconds; a token that is not for this app, names another origin or expired over a day ago is refused at once. `serveWebApp` writes the key set's address from `jwksUrl` or the server's `JWKS_URL`, so local development and staging check against their own keys; `createApp({ jwksUrl })` does the same for pages served another way, and `parentOrigin` still pins an origin outright. The check proves the frame is on one of the store's own hosts, which its storefront shares. The emulator's dashboard issues the claim and its key set allows cross-origin reads.
