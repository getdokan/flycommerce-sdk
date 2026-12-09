---
'@flycommerce/app-bridge': minor
'@flycommerce/app-emulator': minor
---

A modal dialog in an app now dims the whole dashboard, not just the app's frame. The bridge tells the dashboard when an `aria-modal="true"` dialog opens and closes (`MODAL`), and turns a click on the dashboard's backdrop into a click outside the dialog (`MODAL_DISMISS`). The emulator's dashboard does the same: it dims around the frame, stops scrolling and stretches the frame to the bottom of the screen while the dialog is open.
