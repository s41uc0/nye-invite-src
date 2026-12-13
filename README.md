# New Year's Eve sign-up

Static page + a tiny Node server (no dependencies, Node 20+). Guests fill in name and 🍺/🌿 preferences, then pick drinks and food. Items others added show up (with counts) for the next guest. NL/EN switch. Optional €10 iDEAL payment.

## Run

    ./make.sh                              # http://127.0.0.1:3000
    ./make.sh --port 8080 --public         # listen on the network, port 8080
    ./make.sh --admin-key hunter2 --price 12.50
    ./make.sh --help

Flags: `--port`, `--host`, `--public` (= `--host 0.0.0.0`), `--trust-proxy`, `--data-file`, `--admin-key`, `--price`, `--mollie-key`, `--public-url`, `--payment-url`. Both `--port 8080` and `--port=8080` work. Flags override `.env` and the environment. Keys passed as flags are visible in `ps`, so keep secrets in `.env`.

The same settings can go in a `.env` file next to `server.js` (git-ignored) or in the environment:

    PORT=3000
    HOST=0.0.0.0              # listen on the network (default 127.0.0.1 = this machine only)
    TRUST_PROXY=1             # set behind nginx / Cloudflare Tunnel so rate limiting sees real IPs
    ADMIN_KEY=<long random>   # enables /admin?key=...  (guest list, totals, CSV, delete)
    PRICE=10.00

Payments (pick one; with neither, the pay button stays hidden):

    MOLLIE_API_KEY=test_...   # Mollie API key, iDEAL. Try a test_ key first.
    PUBLIC_URL=https://nye.example.com   # where guests reach the server (Mollie sends them back here)
    # or
    PAYMENT_URL=https://...   # a fixed Mollie payment link / Tikkie link

With Mollie, paid status is checked directly with Mollie when a guest returns (and via the webhook when `PUBLIC_URL` is https), so a missed webhook doesn't matter.

## Getting guests onto it

It only listens locally by default. To let guests in, run it on a small VPS behind HTTPS, or from your own machine use a tunnel (e.g. `cloudflared tunnel --url http://localhost:3000`) and set `PUBLIC_URL` to the tunnel URL.

## Data

Everything is in `data/guests.json`. Back it up, it is the only copy. The public API returns only counts per item and the head count. Names, weed answers and payment state are visible only to the guest themself (via a random id kept in their browser) and to you in `/admin`.

## Files

- `server.js`: the whole backend
- `public/index.html`: the page (CSS and JS inline); `public/skyline.png`: the skyline
- `old-claude-artifact.html`: the previous version that ran on Claude's hosting (unused)

## Credits

Skyline image traced from "Gulbergen skyline Eindhoven (2025)" by S. Perquin, CC BY-SA 4.0, https://commons.wikimedia.org/wiki/File:Gulbergen_skyline_Eindhoven_(2025).jpg . The credit is shown on the page; keep it if you reuse the image (share-alike applies to the traced image).

## Countdown

On 31 December (device clock, local time; nothing comes from the server) the header shows a live "Midnight in hh:mm:ss" and the fireworks ramp up over the last two minutes. In the last 10 seconds big numbers take over the screen; at midnight there is a finale and "Happy New Year" with the new year, and about 15 seconds later a second, smaller boom (for the TV delay, unannounced). The page then stays in that celebration mode (no form) for the whole of 1 January. Timing is deliberately a little off between the numbers, the finale and the second boom.

To try it any day: type the Konami code ending in `B A Enter` (↑ ↑ ↓ ↓ ← → ← → B A Enter), or open the page with `#countdown` at the end of the URL. That just moves the page's idea of the device clock to 10 seconds before midnight; everything after it is the real code path. Reload to get the normal page back.

## Fonts

Anton and Hanken Grotesk, self-hosted in `public/fonts/` (SIL Open Font License, from Google Fonts), so the page needs no external requests.

## Home Assistant app

`repository.yaml` and the `home-assistant/` folder make this repository an app repository for Home Assistant. Add the repository URL under Settings > Add-ons (Apps) > store > Repositories, install **NYE sign-up**, set the options and start it.

- Guests use port **8080** of the Home Assistant machine (put Tailscale in front of it).
- You get a **NYE guests** entry in the sidebar with the guest list, no key needed. Home Assistant's login covers it. The server only trusts requests that come from Home Assistant's ingress gateway (172.30.32.2).
- Data lives in `/data/guests.json`, so it is in Home Assistant backups.
- Home Assistant pulls a prebuilt image, `ghcr.io/s41uc0/nye-invite-src:<version>`. GitHub Actions (`.github/workflows/container.yml`) tests the image and publishes it whenever `main` changes, tagged with the `version` from `home-assistant/config.yaml`.
- **To release a change:** edit the code, bump `version` in `home-assistant/config.yaml`, push. Wait for the workflow to finish before updating in Home Assistant, because the new image tag must exist first. The first time, make the package public (GitHub > the repository's Packages > nye-invite-src > Package settings > visibility), or Home Assistant can't pull it.
