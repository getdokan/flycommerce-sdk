# @flycommerce/app-emulator

## 0.2.0

### Minor Changes

- 8954a74: A modal dialog in an app now dims the whole dashboard, not just the app's frame. The bridge tells the dashboard when an `aria-modal="true"` dialog opens and closes (`MODAL`), and turns a click on the dashboard's backdrop into a click outside the dialog (`MODAL_DISMISS`). The emulator's dashboard does the same: it dims around the frame, stops scrolling and stretches the frame to the bottom of the screen while the dialog is open.
- 7f8dd45: Storefront apps can act for the shopper and know who they are.
  
  - `@flycommerce/app-bridge`: `verifyShopperToken()` on the server; types for `window.FlyCommerce.run()`, `can()`, `actions()`, `shopperToken()` and the `flycommerce:cart:updated` event.
  - `@flycommerce/app-server`: `authenticateShopper()` for requests from a storefront script, and `allowStorefrontCalls()` for their CORS preflight.
  - `@flycommerce/app-emulator`: products with `?search=` and the ranked search, the order filters a real store takes (unknown filters are a 400), shopper tokens, and the store actions on the example storefront with a guest or signed-in shopper.
- c22b7b0: Storefront scripts can use coupons and read the cart's totals.
  
  - `@flycommerce/app-bridge`: types for `cart.applyCoupon` and `cart.removeCoupon`, the `reason` and `details` on a refused action (`CouponRefusalReason`), and the cart's `discount`, `total`, `coupons`, `currency` and each line's seller.
  - `@flycommerce/app-emulator`: the example storefront takes the codes `SAVE10`, `BIG20` (needs a cart of 50) and `SUMMER` (expired), so an app can see a discount and the common refusals. Like a store, it takes a coupon off when a line change leaves the cart short of it.

### Patch Changes

- 65daa97: Subscribing to a webhook event now needs the read scope for what it delivers, matching the store API: `orders.read` for `order.*` events, `catalog.read` for the others.
- Updated dependencies [8954a74]
- Updated dependencies [7f8dd45]
- Updated dependencies [c22b7b0]
  - @flycommerce/app-bridge@0.2.0

## 0.1.0

- First public release.
- Storefront scripts: `ExampleDashboard.start({ scripts })` runs them on an example store page at `/storefront`, with `window.FlyCommerce` and `flycommerce:page`.
- The example dashboard frames `appUrl` + each page's `path`, as the dashboard does (`/<slug>` when a page has no `path`), and runs a script whose `src` is a path from `appUrl`.
