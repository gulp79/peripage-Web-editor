# PeriPage A6 Web Editor

A static browser application that composes a receipt and prints it straight to a
PeriPage A6 or A6 Mini thermal printer over **Web Bluetooth**. No native app, no driver,
no installation.

Live site: **https://peripage.migiofra.qzz.io/** (GitHub Pages).

The site is built with static HTML, CSS, and browser-native ES modules under `public/`.
It must be served over **HTTPS** (or `http://localhost` during development) from a web server.
It connects directly from the browser to the printer via BLE GATT — the server only delivers
the static files and plays no role in Bluetooth communication.

## Project structure

The application is structured into modular static files without a build step:

```text
public/
├── index.html              # Main HTML markup, modals, and asset links
├── css/
│   └── app.css             # Application stylesheet and responsive layout
└── js/
    ├── app.js              # Application entry point, composition root, and boot
    ├── bluetooth.js        # Web Bluetooth discovery, GATT transfer, and print commands
    ├── constants.js        # Shared immutable definitions, fonts, emojis, and UUIDs
    ├── dom.js              # DOM query selectors ($, $$) and HTML escaper
    ├── persistence.js      # LocalStorage layout saving/loading and PNG export
    ├── presets.js          # Custom presets, JSON import/export, and preset modal
    ├── presets_template.js # Built-in preset definitions (Default, 3D Filament, Freezer)
    ├── raster.js           # 1-bit dithering, card framing, composition, and preview
    ├── state.js            # Global state S, BT state, ID tracking, and makeEl factory
    └── ui.js               # Editor UI controls, list rendering, emoji picker, drag-and-drop
```

## Requirements

### Browser

Web Bluetooth is available only in Chromium-based browsers (Chrome, Edge) on supported
platforms. Safari and Firefox do not implement the API and cannot use this application.

| Platform | Status |
|---|---|
| Chrome / Edge, Windows, macOS | Works out of the box |
| Chrome, Android | Works — natural pairing for a pocket printer; page must be on HTTPS |
| Chrome, Linux | Works when BlueZ 5.41+ is present. Older builds may need `chrome://flags/#enable-experimental-web-platform-features` |
| Safari, Firefox | No Web Bluetooth — not supported |

### Secure context

`file://` does not work (both Web Bluetooth and browser ES module imports are restricted on `file://`).
Chrome exposes `navigator.bluetooth` only on `https://` or `http://localhost`. A plain LAN
address such as `http://192.168.1.5` is not a secure context — the browser hides Bluetooth
entirely at that origin with no error message.

This means:

- **Development:** serve from `localhost` with the command below.
- **Production:** serve from a domain with a valid TLS certificate.

## Deployment

The repository contains only static files. Copy the **entire contents of `public/`** to any HTTPS
web server root.

### GitHub Pages (recommended for this fork)

The workflow at `.github/workflows/pages.yml` publishes only the contents of `public/` with
GitHub Actions. No build step, no `dist/` directory, and no duplicate `index.html` are needed.
The site is published with the custom domain:

```text
https://peripage.migiofra.qzz.io/
```

Every push to `main` triggers a new deployment, so later commits update the live site
automatically. A manual run is also available from the **Actions** tab.

To enable GitHub Pages for the first time:

1. Push the repository, including `.github/workflows/pages.yml`, to `main`.
2. Open **Settings → Pages → Build and deployment**.
3. Set **Source** to **GitHub Actions**.
4. Open the **Actions** tab, select **Deploy static site to GitHub Pages**, and run the workflow
   (or push another commit to `main`).
5. Wait for the deployment to finish and open **https://peripage.migiofra.qzz.io/**.

Notes:

- The custom domain is configured in **Settings → Pages → Custom domain**; GitHub Pages provides
  HTTPS, which satisfies the Web Bluetooth secure-context requirement.
- The site is served at the domain root. The application uses relative asset paths, so no
  base-path configuration is required.
- Free GitHub Pages requires a public repository.
- `localStorage` is scoped to the origin. Export layouts and presets from a previous domain and
  import them again after moving to the custom domain.
- The artifact is limited to `public/`, so `AGENTS.md`, `README.md`, and `Template&IA/` are not
  published.

### Nginx example (self-hosting)

```nginx
server {
    listen 80;
    listen [::]:80;
    server_name peripage.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name peripage.example.com;

    ssl_certificate     /etc/letsencrypt/live/peripage.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/peripage.example.com/privkey.pem;

    root /var/www/peripage;
    index index.html;

    location / {
        try_files $uri $uri/ /index.html;
    }

    # Serve index.html without aggressive immutable caching so asset updates propagate
    location = /index.html {
        add_header Cache-Control "no-cache, must-revalidate";
    }
}
```

Copy all files and folders from `public/` into `/var/www/peripage/` and reload Nginx.
HTTPS is mandatory — without it the Connect button cannot function.

### Local development

No build step or package manager is required. Run a local static server from the repository root:

```powershell
# Windows PowerShell
py -m http.server 8765 --bind 127.0.0.1 --directory public
```

```bash
# macOS / Linux
python3 -m http.server 8765 --bind 127.0.0.1 --directory public
```

Open `http://localhost:8765/` in Chrome or Edge.

### Syntax check

All JavaScript modules can be checked directly with Node.js:

```powershell
# Windows PowerShell
Get-ChildItem public\js\*.js | ForEach-Object { node --check $_.FullName }
```

```bash
# macOS / Linux
find public/js -type f -name '*.js' -print0 | xargs -0 -n1 node --check
```

## Blocks

Text (font, size, weight, alignment, tracking, line height, inverted white-on-black),
image, QR code, barcode, divider, spacer, and **gift tag**.

**Gift tag** is a framed name card for presents: a To line, a message, a From line, an
ornament, and a border. Twelve borders in two moods — classy (single, double, thick + thin,
dotted, deco corners) and funky (dashed, ticket stub with punched notches, scallops, zigzag,
wave, stars). Borders are painted as geometry directly on the dot grid rather than assembled
from font glyphs, so they stay sharp at 203 dpi and scale with the border weight. Type
hierarchy is derived from one size control: labels, names, and message sizes are computed
from it so a tag stays balanced whatever you set.

**Fonts.** 32 faces in eight groups: heavy display, funky, pixel and retro, handwriting,
script, typewriter, elegant, plus the system defaults. Pixel faces such as Press Start 2P
and Silkscreen are a natural fit for a 203 dpi head, since their grid lands on whole dots.
Webfonts are loaded through the CSS Font Loading API *before* the canvas draws — a face that
has not arrived yet renders as a silent fallback and would bake the wrong glyphs into the
raster.

**Emoji.** A searchable picker with nine categories inserts at the caret. Emoji are rendered
through **Noto Emoji**, the monochrome face, not the colour one. Colour emoji thresholded to
1-bit collapse into unreadable blobs, whereas the monochrome glyphs are line art that prints
cleanly. The picker grid uses the same face, so what you pick is what prints.

Blocks start collapsed as one-line rows, so a long document stays scannable. A block you
have just added opens automatically. Drag the grip at the left of any row to reorder, or use
the arrow buttons for precision. Reordering uses pointer events rather than HTML5
drag-and-drop, because HTML5 dragging never fires on a touch screen.

Save and load the layout to `localStorage`; export the composition as PNG.

Everything is composited to a 1-bit buffer at the printer's native resolution, so the
on-screen preview is exactly the dot pattern that gets sent.

- **Text, QR, barcode, rules** are hard-thresholded, so they stay crisp.
- **Images** get their own halftone: Floyd–Steinberg, Atkinson, ordered 8×8 Bayer, or a
  plain threshold, with brightness/contrast/invert.
- **QR codes** snap to an integer number of printer dots per module and are centred on
  the dot grid, which matters for scan reliability at 203 dpi.

## Wire protocol

The app supports two thermal printer protocols over BLE GATT and selects the right one
automatically when a device connects (with a manual override in the **Protocol** dropdown):

- Device names matching `YHK*` / `X6*` / `WalkPrint` (or connections using the ISSC
  Transparent UART service `49535343-fe7d-4ae5-8fa9-9fafd205e455` when the name is not
  conclusive) select **YHK / WalkPrint**.
- Device names matching `PeriPage*` / `PPG*` / `A6*` / `PP*` select **PeriPage A6**.
- Any other device falls back to **PeriPage A6** unless overridden manually.

### PeriPage A6

Raster data is standard ESC/POS `GS v 0`, wrapped in PeriPage's own reset and density
commands. Derived from `bitrate16/peripage-python`.

| Purpose | Bytes |
|---|---|
| Reset | `10 ff fe 01` + twelve `00` |
| Darkness | `10 ff 10 00 0n`  (n = 0 light, 1 normal, 2 dark) |
| Raster block | `1d 76 30 00 xL xH yL yH` + rows |
| Feed paper | `1b 4a nn`  (nn = dot rows) |

`xL/xH` is bytes per row (48 for a 384-dot A6), `yL/yH` is the row count in that block,
capped at 255. Rows are MSB-first, 1 = black dot.

Framing follows the reference driver exactly:

- a **reset before every raster block**, not once per job;
- in the default **row-by-row** transfer mode, one write per row, so a write never
  straddles a row boundary. **Bulk packets** mode streams the whole block instead, which
  is faster where the printer tolerates it.

A verified transcript for three rows per block:

```text
10ff100001                        density
10fffe01 000000000000000000000000 reset
1d76300030000300                  block: 48 bytes/row, 3 rows
<48 bytes> <48 bytes> <48 bytes>  one write per row
…                                 reset + preamble + rows, per block
1b4a50                            feed
```

### YHK / WalkPrint (ISSC BLE)

Budget mini printers advertising as `YHK-XXXX` (paired with the WalkPrint app) expose the
ISSC/Microchip Transparent UART service (`49535343-fe7d-4ae5-8fa9-9fafd205e455`). Some
firmware revisions print only the first row of a multi-row `GS v 0` command and drop
unacknowledged packets, so this profile uses:

| Purpose | Bytes |
|---|---|
| Darkness | `1d 49 f0 nn`  (`25` light / WalkPrint default, `40` normal, `55` dark; fine-tunable `15–65`) |
| Low speed (optional) | `1d 49 f1 1e` (sent before density when toggled on; off by default) |
| Raster row (1 row/cmd) | `1d 76 30 00 xL xH 01 00` + row bytes |
| Feed paper | `0a` repeated `n` times (derived from the Feed setting) |
| Manual reset only | `1b 40` (`ESC @` — **not** sent before print jobs because it clears the buffer and resets density) |
| Status query (optional) | `1e 47 03` (info/voltage), `10 04 03` (error/heat), `10 04 04` (paper) |

Every write uses `writeWithResponse` (chunked at 180 bytes). `ESC @` is intentionally omitted
from automatic print jobs so `1D 49 F0 nn` density stays active and buffered rows are not
discarded. All preferred notify characteristics (including both ISSC notify endpoints
`49535343-1e4d-...` and `49535343-aca3-...`) are subscribed, printable ASCII responses are
decoded, and `Query printer status (YHK)` summarizes hardware/firmware version, battery
voltage, overheat bit (`0x40`), and paper presence (`0x12`).

Some YHK units (`HV=H1.0, SV=V1.01`) drop horizontal lines inside very dense or solid-black
bands even in WalkPrint. Two optional YHK-only controls (both **Off** by default, hidden when
using PeriPage) are provided under **Printer Settings**: **Anti-banding** (`Off` / `75%` /
`66%` / `50%`, applying a staggered screen only to rows above the selected black-dot
coverage without altering the preview) and **Low speed** (`1D 49 F1 1E`).

## Connecting

Press **Connect**. The default filter matches both **PeriPage / PPG** and **YHK / X6**
printers (plus the ISSC UART service). The app enumerates every GATT service it is allowed
to see, logs each characteristic with its properties, auto-selects a known write
characteristic (`ff02`, `2af1`, `ae01`, Nordic UART, Microchip/ISSC transparent UART…),
and auto-detects the protocol from the device name (or ISSC service UUID).

Switch the device filter to **All Bluetooth devices** if the printer does not advertise a
known prefix or service. Use the **Protocol** dropdown only if you need to force a profile
manually.

### If no writable characteristic appears

Some PeriPage units expose only Bluetooth Classic SPP/RFCOMM. Web Bluetooth speaks GATT
only and cannot reach those — no browser workaround exists. In that case the printer needs
a native application or bridge.

## When it connects but nothing prints

Writing to the wrong characteristic almost always succeeds silently, so the log cannot tell
you it went nowhere. Press **Probe every characteristic**. It prints a numbered line through
each writable characteristic in turn. Whichever number appears on paper identifies the right
one, which you then select from the dropdown.

Auto-selection scores candidates rather than taking the first match, strongly preferring
known printer services and refusing to land on housekeeping services like battery or device
information. If nothing scores, the log says so instead of pretending.
