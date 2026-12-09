# ABM (a browser mcp) Browser Extension

English | [简体中文](README-zh.md)

ABM is short for **a browser mcp**. This repository is the open-source Chrome extension side of ABM. It connects the user's own browser to the ABM hosted service, letting MCP clients perform page automation, data extraction, network inspection, and file/video delivery.

- Official service: https://abm.borgle.io
- Documentation index: [docs/README.md](docs/README.md)
- Architecture: [docs/architecture.md](docs/architecture.md)
- Detailed design: [docs/detailed-design.md](docs/detailed-design.md)
- Data flow: [docs/data-flow.md](docs/data-flow.md)
- Usage scenarios: [docs/scenarios.md](docs/scenarios.md)
- Privacy policy: [docs/PRIVACY.md](docs/PRIVACY.md)
- Releasing and signing: [docs/RELEASING.md](docs/RELEASING.md)

## Features

- Tab management: navigate, create, query, update, activate, and close; reuse tabs by site, same origin, or `reuseKey`.
- Page automation: wait for elements, click, fill forms, type with the keyboard, CDP mouse clicks, and scrolling.
- Page data: extract the DOM, read `window`/`document`, and execute scripts in the MAIN world; automatically fall back to CDP when the page CSP blocks eval.
- Screenshots: capture the viewport, the full page, or a single element through CDP and return it as an MCP image content block; optional downscale and download.
- Network and files: intercept and inspect network requests; upload base64, URL, or local-path files.
- Video delivery: URL sources are fetched directly by the extension; the bridge is used only when relaying is unavoidable; large local files prefer local-path injection.
- Connection and notices: automatic WebSocket reconnection, API key invalidation handling, notification badges, and trusted video bridge configuration.
- One-click connect: the console can write the server address and API key through trusted external messages; the extension validates same-origin before saving and connecting.
- Chinese/English UI: the popup follows the Chrome UI language by default (other languages fall back to English), supports manual switching, and stores the choice in `abm.lang`; the extension name and description are localized with the Chrome language.
- Tool descriptions and tool errors use standardized English copy; in-page prompts are localized to the UI language.

## Quick start

### 1. Get an API key

Open the [ABM official service](https://abm.borgle.io), create an API key, and start using it for free.

### 2. Load the extension

1. Clone this repository.
2. Open `chrome://extensions` and enable Developer mode.
3. Click "Load unpacked" and select this repository directory.
4. Open the extension popup and enter the server address and API key.

The extension source can be loaded directly with no build step. `npm install` is only needed to run tests, generate previews, and package the extension.

The default server address is:

```text
https://abm.borgle.io
```

The extension derives the WebSocket URL automatically:

```text
wss://<server>/api/v1/extension/ws
```

API key format:

```text
abm_<public-prefix>_<secret>
```

MCP clients that control this browser connection must use the same key.

## How it works

```text
MCP client <-> ABM hosted service <-> WebSocket (abm/1) <-> Chrome extension <-> page
```

The extension connects outbound to the ABM service and only executes authenticated tool requests; page operation results are returned to MCP clients through the ABM service. Messages use the `abm/1` envelope:

```json
{"v":"abm/1","id":"message-id","type":"tool.invoke","payload":{}}
```

The extension implements only the client side of the protocol and connects to the ABM hosted service over WebSocket.

## Tab reuse

`browser_navigate` derives the reuse scope from the target URL, so no site allowlist needs to be maintained:

| `reuse` | Reuse scope |
| --- | --- |
| `true` / `"site"` (default) | Same host, ignoring the `www.`, `m.`, and `mobile.` prefixes; does not cross subdomains |
| `"origin"` | Exact match on scheme, host, and port |
| `false` | Always open a new tab |

Only tabs in the `abm:browser` auto-group are reused; the user's private tabs are never taken over. When a site needs multiple independent working tabs, pass `reuseKey`: the same key always maps to the same tab, a new tab is created on first use, and other tabs on the same site are not reused.

## Development

```bash
npm install
npm test
npm run syntax
npm run preview
```

- `npm test`: unit tests and contract checks
- `npm run syntax`: check all JS files and manifest references
- `npm run preview`: generate the popup preview
- For packaging, CRX signing, GitHub Releases, and Chrome Web Store publishing, see [docs/RELEASING.md](docs/RELEASING.md)

Directory overview:

```text
src/             Extension background, tools, and connection logic
inject-scripts/  ISOLATED/MAIN world injection bridges and executors
popup/           Extension settings and status UI
_locales/        English and Chinese resources for the extension name and description
test/            Automated tests
docs/            Architecture, detailed design, data flow, scenarios, privacy, and release docs
```

## Security and privacy

- The API key is stored only in extension local storage and is never exposed to ordinary web pages.
- The video bridge only accepts trusted origins declared in the manifest's `externally_connectable.matches`.
- Host permissions must be requested explicitly and can be revoked by the user at any time.
- The extension does not store account passwords or account session cookies.
- `browser_inject_script` runs in the MAIN world; a CDP session is attached temporarily only when the page CSP blocks eval, and released after execution.

See the [privacy policy](docs/PRIVACY.md) for full data-handling details.

## Scope of contributions

This repository only maintains the Chrome extension side; for account and hosted-service issues, please use the official service channels. Extension bugs and pull requests are welcome here.

## License

The extension code is licensed under MIT.

## Acknowledgements

The browser automation capabilities and interaction design of this extension evolved from [X-MCP](https://github.com/xpzouying/x-mcp). Thanks to `xpzouying` and the X-MCP contributors for their public work.
