# Tapdeck

A phone on your desktop that Claude, Codex and other AI agents can use by themselves.

Your AI can open your site at iOS, Android and tablet sizes, tap through it, type, scan QR codes, take screenshots and tell you what is broken. You do not have to test it by hand.

<img src="docs/tapdeck.png" width="300" alt="The Tapdeck phone with its strip of buttons">

**[Download for Windows](https://github.com/nikhileshsrikar-prog/tapdeck/releases/latest)**

**Free and open source.** No account, no ads, no paid version. You may use it, change it and share it, also at work, under the [MIT licence](LICENSE).

## Get started

1. **[Download it](https://github.com/nikhileshsrikar-prog/tapdeck/releases/latest).** On Windows, run `Tapdeck-Setup-1.0.4.exe`, or unzip `Tapdeck-1.0.4-win-x64.zip` and open `Tapdeck.exe`.
   Windows may say "Windows protected your PC", because the app is not signed yet. Choose **More info**, then **Run anyway**.
2. **Open the Connect AI app** on the phone's Home screen and press **Copy message for your AI**.
3. **Paste it to Claude Code or Codex** on the same computer, and say what you want tested.

That is all. There is nothing to configure, and you do not need Node.

To give every new session the phone without pasting anything, copy the one-line command for Claude Code or Codex from the same screen and run it once.

## The four devices

| Device | Shape | Screen | Page area |
| --- | --- | --- | --- |
| Android | Round camera hole | 412 x 915 | 412 x 771 |
| iOS | Pill-shaped camera cutout | 393 x 852 | 393 x 659 |
| iOS (notch) | Notch | 390 x 844 | 390 x 664 |
| Tablet | About 11 inches | 820 x 1180 | 820 x 1106 |

## What it does

- **Browser** with tabs, real touch, an on-screen keyboard, dialogs, pickers, uploads and downloads.
- **Camera that sees your laptop screen.** It works like a real one: move the phone over anything on your screen and the camera shows what is behind it. Web pages that ask for the camera get the same picture.
- **QR scanner** for codes on your laptop screen. Hold the phone over a code and its link opens by itself. An agent can also hold up its own code or picture.
- **Installed-app mode**, to see whether your page collides with the camera cutout.
- **Conditions:** dark mode, slow or no network, location, language and time zone.
- **Checks** for sideways scrolling, tiny buttons, fields that make iOS zoom, broken images, JavaScript errors and failed requests, on all four devices at once.

**Mouse shortcuts:** middle click anywhere on the phone to go back, right click to go to the Home screen.

Drag the phone by its edge to move it, or by the picture while the camera is open. **Drag the yellow corner at its bottom right to make it any size**; it remembers. The buttons beside it switch device, rotate, take a screenshot, change size and pause the AI.

## What it cannot do

- **It is not Safari.** Every page is drawn by Chromium. Sizes, touch, safe areas and browser identity match iOS, but Safari's own bugs do not show up here. Check important pages on a real device before launch.
- **It does not run App Store or Play Store apps.** It tests websites and web apps.
- Sign-in windows that need to talk back to the page that opened them open as a normal tab, so some "Sign in with..." buttons will not finish.

## Privacy

Everything stays on your computer. There is no account and no tracking.

The phone's camera shows your screen, so an AI using it can see what is on your screen. To stop that, turn off **Camera sees this laptop** in the phone's Settings. An AI cannot turn it back on using the phone's controls. Your real webcam, microphone and location are never used.

[PRIVACY.md](PRIVACY.md) has the details.

## Commands

Agents can run `tapdeck help` for the full list. The same commands are available as MCP tools named `phone_open`, `phone_tap` and so on.

```
open localhost:3000 --device ios
read
tap "Sign in"
type "sam@example.com" --into Email
screenshot
check localhost:3000 --devices all
camera --qr-text https://example.com
```

On Windows, `tapdeck` works in any terminal once the app has been opened. It is a tiny launcher in your `AppData\Local\Microsoft\WindowsApps` folder, and uninstalling Tapdeck removes it. If you use the zip, delete `tapdeck` and `tapdeck.cmd` from that folder yourself.

## Build it yourself

You need Node 22 or newer.

```
npm install
npm start        # run it
npm test         # drive the real app through every feature
npm run dist     # make the download for this computer
```

`.github/workflows/release.yml` builds Windows, Mac and Linux downloads when you start it from the Actions tab. The Mac and Linux versions have not been tested yet. On a Mac, allow Screen Recording for Tapdeck so the camera works.

## Legal

[MIT licence](LICENSE). Tapdeck is an independent project and is not made, approved or sponsored by Apple, Google, Anthropic or OpenAI. Their product names are used only to say what it simulates or works with. It is also not related to TapDeck Lite or any other product with a similar name. See [NOTICE.md](NOTICE.md).
