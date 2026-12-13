# NYE sign-up

An invite page for a New Year's Eve party: guests say who invited them, fill in what they drink and eat, and pay with a link. Fireworks included.

## How guests get to it

The page listens on port **8080** of your Home Assistant machine. Put Tailscale in front of that port, for example with the Tailscale app, and give guests that address.

## You

Open **NYE guests** in the Home Assistant sidebar. It shows the guest list, who invited whom, totals, and a button to confirm each payment. No key is needed there, because Home Assistant has already logged you in. There is also a CSV download.

## Settings

- **Hosts** and **Whitelist**: names that are always accepted on the first page, with no limit on how many they bring.
- **Everyone else** can bring two people, and those can bring two more, but one group (the person a host invited plus everyone below) is at most 3.
- **Payment link**: a Tikkie (or other) link. Guests have to open it before they can join, and then count as paid. Check the payments yourself in the guest list and press the verified button.
- **Other way to pay**: shown when a guest taps "Can't use Tikkie?" (your IBAN, a Wise or PayPal link, ...). They count as paid in good faith and are marked "pays another way" in the guest list.
- **Group chat link**: shown on the final page for everyone who is on the list (for example a WhatsApp or Signal invite link, starting with https). Visitors who are not on the list never see it.
- **Admin key**: only for opening `/admin?key=...` on port 8080 yourself. Leave it empty if you only use the sidebar.
- **Mollie API key** and **Public address**: optional, only if you want iDEAL through Mollie instead.

## Data

Everything is in one file in the app's data folder, so it is part of your Home Assistant backups.
