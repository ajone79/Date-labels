# Date Labels

Tap a product, tap your initials, a label prints with:
product name, initials, date opened/made, use-by date (opened + shelf-life days).

Set up for: one Android tablet/phone left on the page + a Phomemo M110 Bluetooth label printer.
Prints straight away, no print screen.

## What to buy

1. Printer: **Phomemo M110** (Bluetooth, 20–50 mm labels, gap sensor, no chip-locked labels). Amazon UK. Phomemo M120 also works.
2. Labels: **50 × 30 mm direct thermal gap labels made for the M110** (small core, small roll). Any brand. Search Amazon for "M110 labels 50x30 removable".
3. Pick rolls that say **removable** or **residue-free** so they peel off tubs easily.
4. Don't buy the big 1" (25 mm) core rolls of 1,000+ labels. They won't fit inside the M110.

Also supported (Settings → Printer): Niimbot B1/B21/D110, or any normal printer via the browser print screen.

## Android app (no Netlify needed)

The app also comes as an Android APK. Products are stored on the tablet. Use Settings → Backup to keep a copy.

### Get the APK
1. GitHub repo → Actions → "Build Android APK" → latest green run.
2. Under Artifacts, download `date-labels-apk` and unzip it to get `date-labels.apk`.
3. Send it to the tablet (Google Drive, email, or USB cable).

### Install and set up
1. On the tablet, open `date-labels.apk`.
2. Allow "Install unknown apps" for the app you opened it from when asked → Install.
3. Open Date Labels. Allow Bluetooth / Nearby devices (and Location if asked).
4. Settings → add products, photos, shelf-life days and staff initials → Save.
5. Turn the M110 on → Back → tap Connect printer → pick the M110.
6. Settings → Print a test label.
7. Pin the app: Android Settings → Security → App pinning → On, then Recent apps → Date Labels icon → Pin.

The app keeps the screen on, remembers the printer and reconnects to it by itself.
Settings → Change printer picks a different one.

### Update the app
1. Download the newer APK the same way.
2. Open it on the tablet → Update. Products are kept.

## Test locally first (before Netlify)

Products save on the phone only in this mode, which is fine for testing the printer.

You need: a PC with Node.js installed, on the same Wi‑Fi as the phone.

1. Download this repo to the PC (GitHub → Code → Download ZIP) and unzip it.
2. Open a terminal in the folder.
3. Run `npx serve public -l 3000`.
4. Find the PC's IP address (Windows: `ipconfig` → IPv4 Address, e.g. 192.168.1.20).
5. On the phone, open Chrome → go to `chrome://flags`.
6. Search "Insecure origins treated as secure" → Enabled.
7. In its box type `http://192.168.1.20:3000` (your PC's IP) → Relaunch.
8. On the phone, open `http://192.168.1.20:3000`.
9. Settings → add a couple of products → Save.
10. Turn the printer on → tap Connect printer → pick it (usually named M110…) → print a label.

If it fails, screenshot the red message and send it to Claude.

Optional, to test the shared product list on the PC:

1. Create a file called `.env` in the folder containing `ADMIN_PIN=1234`.
2. Run `npm install`, then `npx netlify-cli dev`.
3. Open `http://localhost:8888` in Chrome on the PC.

## Deploy the app to Netlify

The shared product list needs Netlify Functions, so use Git, not drag-and-drop.

1. Netlify → Add new project → Import from GitHub → pick the repo.
2. Leave build settings as they are. Deploy.
3. Netlify → Project configuration → Environment variables → add `ADMIN_PIN` = a PIN of your choice (scope must include Functions).
4. Deploys → Trigger deploy.

## Set up the tablet (kiosk)

1. Update Chrome from the Play Store.
2. Turn the printer on. Turn Bluetooth and Location on in Android.
3. Open your Netlify site in Chrome.
4. Chrome menu → Add to Home screen → Install.
5. Open Date Labels from the home screen.
6. Settings → enter PIN → add products, photos, shelf-life days and staff initials → Save.
7. Back → tap **Connect printer** → pick the M110 → Pair.
8. Settings → Print a test label.
9. Android Settings → Security → App pinning (or "Pin app") → On.
10. Open Date Labels → Recent apps → tap its icon → Pin.
11. Android Settings → Developer options → Stay awake → On (keeps screen on while charging).
12. Optional, so the printer reconnects by itself after a tablet restart: open `chrome://flags` in Chrome → search "Web Bluetooth new permissions backend" → Enabled → Relaunch.

Without step 12, after a restart tap **Connect printer** once. While the page is open it reconnects by itself if the printer sleeps.

## Using it

1. Tap a product.
2. Tap your initials. It prints.
3. Need another? Tap the product and your initials again.

Initials not listed: type them, then tap Print label.
Settings → "Quick print" skips step 2 using the last initials (only if one person uses it).

## Settings

- Products: name, shelf-life days (today counts as day 1; 0 or 1 = use today), picture (camera or upload, auto-shrunk), tile colour, order.
- Staff initials: quick buttons on the print screen.
- Printer: Niimbot Bluetooth, or a normal printer via the browser print screen.
- Darkness: 1–5 (Bluetooth printers).
- Label size in mm (default 50 × 30).
- Backup: download / restore all products as a file.

## Kitchen app (its own APK: kitchen.apk)

`kitchen.apk` is a separate app ("Kitchen", app id uk.co.datelabels.app.kitchen) that installs alongside Date Labels. It opens on a home screen with every kitchen tool; Labels is one of them. Date Labels (mine), Date Labels Blank and the web version are unchanged.

- `android/app/src/kitchen/assets/public/edition.js` switches it on; `public/kitchen.js` is the home screen, first setup and settings sections.
- First start: site code + PIN (same as Settings → Sharing). Every part uses them. The PIN is kept on the tablet.
- One printer connection for every part. Parts on their own page (`android/app/src/kitchen/assets/public/parts/<id>/`, only in the Kitchen app) talk to the app with `postMessage`: `{kitchen:"hello"}` returns the site code and PIN, `{kitchen:"print", item:{text} or {pre:true,title,sub}, copies}` prints, `{kitchen:"home"}` goes back.
- Settings: one page. Kitchen app (site, tiles on this tablet), Printer & label, Labels sections, then a section per part.
- Xmas sheet and Brunch pre-orders come from private repos (xmas-kitchen, Collins-brunch-pre-order) and are added only when the APK is built (`scripts/add-private-parts.sh`). The build needs a repo secret `PRIVATE_PARTS_TOKEN`: a fine-grained GitHub token with Contents: Read-only on those two repos. Without it the app still builds and those tiles say they aren't in this build.
- Test APK without a release: Actions → Build Android APK → Run workflow → pick the branch. Only `main` and `android-apk` publish a release.

## Shared settings (Supabase)

- Supabase account: org "Ajone work", project **date-labels** (London, eu-west-2), URL https://eageecodtuyjjoxjswfn.supabase.co
- One table `public.date_labels` (one row per site code) and three functions: `dl_get_config`, `dl_check_pin`, `dl_save_config`. Script: `supabase/date_labels.sql`.
- The app has the project URL and public key built in (`public/app.js`, `SB_URL` / `SB_KEY`).
- Each site: Settings → Share across devices → site code + PIN → Create (first device) / Join (others).
- Forgotten PIN: Supabase → Table Editor → date_labels → delete that site's row, then Create again from a device that has the list.

## Share one printer between tablets

Settings → tick "Share this printer". The app connects only while printing, then lets go so another tablet can use it.

## Kill switch (Blank app and Kitchen app)

Each app has its own entry in `kill-switch.json`: `"blank"` for the Blank app, `"kitchen"` for the Kitchen app. Use the same fields for `"kitchen"`; switching one off leaves the other working.

The Blank app checks `kill-switch.json` on the **main** branch of this repo when it opens and when it comes back to the front. If it says `"off": true`, the app shows a thank-you message and a download button instead of the labels. No file, or `"off": false`, means it keeps working. The Kitchen app checks its `"kitchen"` entry the same way. Date Labels (mine) never checks.

Switch it off:
1. On GitHub, open this repo, switch to the `main` branch.
2. Add file → Create new file, name it `kill-switch.json` (or edit it if it's there).
3. Paste this, change the wording and link, and set `"off": true`:
```json
{
  "blank": {
    "off": true,
    "title": "Thanks for using Date Labels",
    "message": "This free version has now ended. Please download the new version here:",
    "linkText": "Download the new version",
    "link": "https://ajone79.github.io/fdroid/"
  }
}
```
4. Commit changes.

Switch it back on: edit the file and set `"off": false`.

- Tablets pick it up the next time the app opens or comes back to the front with internet (GitHub can take up to 5 minutes to serve the new file).
- Once switched off, the app stays off without internet until it sees `"off": false`.
- The link must start with `https://`.

## Troubleshooting

- "Connect printer" shows no printers: turn Location on, close the Phomemo/Niimbot phone app so it isn't holding the printer, turn the printer off and on.
- Label prints across two labels: open the lid, re-seat the roll so the gap sits over the sensor, close, press the button once to feed to the next gap.
- Print fails: tap Connect printer, try again.
- Faint print: raise Darkness in Settings.
- Text cut off at the sides: check the label size in Settings matches the roll.

## Notes

- Products are stored in Netlify Blobs and shared by every device. The tablet keeps a copy so it still prints if the internet drops.
- Phomemo printing uses the ESC/POS raster commands documented by the open-source phomemo-tools project. Niimbot printing uses the open-source NiimBlueLib library. Neither maker supports these.
- Works in Chrome on Android, and in Chrome or Edge on Windows/Mac. Not on iPhone/iPad.
- If you open `public/index.html` without Netlify, it saves products on that device only.
