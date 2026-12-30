# Web Plain v1

## Link Inspection

Web, Sources and Cinema check the original address before a navigation or automatic thumbnail request. The local policy uses the WHATWG URL parser, recognizes private destinations, embedded credentials, ambiguous encoding, potentially sensitive identifiers and redirect parameters. Web, Sources and Cinema show the result in the address text. Green means no warning from that check. Yellow requires one approval for the exact address. Red blocks navigation. Redirects and popups are checked again. A change of proxy invalidates pending approvals. The request guard checks the link and the required proxy route in the same listener.

Link Inspection reads Web URL and Sources LinkCollection inputs, including links from Pool. The local check starts automatically on input changes, including a manually entered fragment or expected host. Inspect page requires a separate confirmation in the main process and uses a fresh sandboxed session. A required route without destination verification stops the visit. MCP can run local checks and cannot grant network consent. The inspection blocks downloads, permission requests and methods other than GET and HEAD. It records observed redirects, request hosts, form destinations and indicators of deception. It has a 12-second deadline and an 80-request limit per address. A blocked request or failure is reported as incomplete. Settings → Workspace → Link Inspection accepts a local blocklist with one exact domain per line. The list belongs to the current profile. The local check does not query a public reputation service.

The request budget is independent of the 256-event journal. Blocked requests include a reason and stage. A permitted request can still fail. The report tracks omitted events and repeated page observations. QR reading uses the current capture locally. Catalog and repository reads use separate approvals for public object names and a bounded JSON budget.

Report publishes a summary and additional Dataset sheets linked by run ID and link number. The input digest guards linked sources. A separate session context binds manual checks, expected identity and route. Addresses, private values, page images and raw page content stay outside the report. The Link Inspection filter in Logs shows the operation, actor, outcome, timing and reference. Project .history records completed checks, denials, cancellations and report clears with the same reference. Reading a report only adds a log event. Both exclude URL values and page content.

MCP check_link checks an address locally. analyze_node with operation local checks the node input or a supplied address against optional expectedHost and expectedObject values. inspect_node reads the current report. These operations leave the node report intact. Saving the profile blocklist invalidates pending approvals and rechecks active inputs.

## Browsing

Open **Web**, enter an HTTPS address and press Enter or the magnifier. The address bar follows navigation. **Previous page**, **Next page** and **Reload** control the page. The speaker button mutes the page and its sign-in window. The flame button asks for confirmation before clearing the card's browser session.

The single visible **URL** output is a text value. Navigation saves the public address to the project. Forge keeps the path and ordinary query parameters and removes the fragment and query parameters named for credentials or sessions. Releases with the earlier reference format remain readable, and existing quote links still resolve.

The card shows the same page instance as the Plain. Use the site's controls inside Web to start or pause a supported video. The card reflects that same page and Forge silences it while the Plain is closed. Playback requires a user gesture. Session data and proxy settings are stored per card in the local Forge profile. A project backup carries the URL and any older saved reference.

## Browser and profiles

Web is a sandboxed Electron `WebContentsView` alongside the trusted local renderer. Its web preferences enable context isolation and web security, disable Node integration and webview tags, and omit the application preload. Web denies permissions, device access and screen capture. Main frame and subframe navigations and redirects accept HTTPS without credentials. Blank subframes are supported. The native browser view stays within the rectangle allocated by the trusted renderer. Leaving the Plain parks the page for the preview and closes pending sign-in and download prompts. Forge Core and application commands require the trusted local main frame. [Electron security](https://www.electronjs.org/docs/latest/tutorial/security).

Chromium persists a distinct session partition for each project ID and Web Plain ID under Forge's application data. Reopening the same card reuses its profile. Forge also restores session-only cookies from an encrypted local journal when the OS protects credentials. Website-side expiration and sign-out still apply. Copying a card changes the Plain ID. Restoring a project as a copy changes the project ID. Both operations open independent profiles. **Clear site data** asks for confirmation, closes the active view and the sign-in window, terminates connections, clears Chromium data and clears the HTTP authentication cache and encrypted session journal for that profile. A new navigation is explicit. Server-side account sessions are managed by the website. [Electron Session API](https://www.electronjs.org/docs/latest/api/session#sescleardataoptions).

On Windows, Forge uses a shorter directory within the same application data when the default Web path would exceed Chromium's cookie journal limit. An existing affected directory moves to the shorter path the first time the card opens. The card and its login window use the same session. [Electron Session API](https://www.electronjs.org/docs/latest/api/session#sessionfrompathpath-options).

## VLESS

Open **VLESS proxy**, paste a `vless://` link and select **Connect**. Forge starts the bundled Xray-core for the card. Each card has its own Chromium session and its own loopback SOCKS listener. TLS and REALITY, TCP, WebSocket, gRPC, HTTP Upgrade and XHTTP links are supported. The local profile records the required proxy and protects the link with operating-system encryption. Forge restores it when the card opens again. **Disconnect** returns the card to the system connection. [Xray releases](https://github.com/XTLS/Xray-core/releases) · [VLESS transport configuration](https://xtls.github.io/en/config/transport.html).

Web uses a fail-closed network policy. During connection changes and failed startup, Forge blocks requests before Chromium sends them and closes existing connections. A proxied Web card accepts only its assigned SOCKS route, including for loopback destinations. An Xray process exit blocks the session and closes its pages. The proxy requirement survives a failed connection and restart. Web uses Chromium's policy that disables non-proxied WebRTC UDP and opts proxied responses out of DNS prefetch. The VLESS gateway itself is contacted from the machine.

Sources opens links in an anonymous browser session. The **Sources VLESS proxy** control applies to the whole list, including thumbnails and connected Web links. Each site's own VLESS connection is kept as the last hop. Xray dials any inner server through its preceding outbound, so a connected Web with its own proxy uses Forge → Sources proxy → Web proxy → destination. Nested Sources requirements follow the same order. The operating system encrypts each locally saved credential. If any required hop cannot be established, requests through that Sources view stay blocked until the route is restored or the appropriate proxy is explicitly disconnected. [Xray chained proxy configuration](https://xtls.github.io/en/config/transports/sockopt.html#sockoptobject).

Visible cards first try the available provider or page metadata image through the same route as the browser. A page capture is the fallback. Forge runs up to four captures at once and keeps up to 64 successful previews in memory for two minutes. Proxy changes invalidate previews and close in-flight captures.

The Windows x64 package contains the pinned Xray executable, its license and a source link. Xray updates are distributed with signed Forge updates. To refresh the pinned version before the next build, update the version and SHA-256 values in `apps/desktop/xray-release.mjs`, run `node scripts/stage-xray.mjs` and replay the Web desktop checks. Staging verifies the upstream ZIP and extracted files. Launch verifies the executable again.

The **Web** filter in Logs shows the outcome of an explicit proxy connection or disconnection, separately for Web and Sources, and hard reload requests from Web. Cinema has its own filter. The records omit URLs and proxy credentials. [Local diagnostics](../runbooks/diagnostics.md#web-and-sources)

Forge keeps its tooltips and notifications visible above the native page. The foreground view draws the overlapping portions from Forge’s interface.

## Cinema

Cinema uses a separate site profile and keeps messages and PNG captures by video URL. Play and Pause select the active visible video, including a video in an embedded frame. The chat takes its own area beside the native view. Expand player and a native HTML fullscreen request fill the display and hide window controls and the taskbar. Tab toggles the chat from the focused player, including in fullscreen. Ctrl+Shift+J toggles the chat and focuses the composer when opening it. Escape returns to the normal workspace. Ctrl+Tab captures a frame and shows a brief confirmation. Audio plays while the Cinema view is open and the speaker is unmuted. The card preview is silent. [Electron WebContents events and audio](https://www.electronjs.org/docs/latest/api/web-contents/).

The Chat and Palette tabs share the selected Cinema node. The palette uses the same six-color sRGB analysis as Palette and gives each captured frame equal weight. It reports the measured shares, with fewer distinct colors when an image set has fewer visible colors. Saving or editing a message preserves its creation date.

Signal or **Export ZIP** publishes one ZIP through **Archive** and sends the outgoing Signal on success. It contains **chat.md** with dates in UTC, **palette.svg** with the swatches and shares, and timeline-named PNGs under **frames/**, grouped by video session. The **Batch** port delivers loose files for the active video. Dates missing from older project journals are marked unavailable.

## Sign-in windows and downloads

A page request to open a window is intercepted. Forge shows the requested origin and offers **Open sign-in window** or **Dismiss window request**. The approved window uses the same Web profile, stays sandboxed, disables nested windows and displays its current HTTPS origin in the native title. Closing it prompts the user to reload and verify the session. The supported flow shares browser session data. Some identity providers require the opener connection or forbid embedded browsers. Qualification on a deployment's actual identity provider is separate.

For a Web download, Forge checks the initiator against the active page origin and verifies that the redirect chain uses HTTPS. The current profile admits one pending item. A file needs an announced size between 1 byte and 32 MiB. Forge pauses it in private staging and shows the filename and size. **Save download** opens a native Save dialog. Forge checks the completed size, marks the file as Internet content on Windows, and publishes it at the chosen location without replacing an existing entry. Forge never launches the file. The destination filesystem must support hard links and the Windows Internet zone stream. Canceling the picker or leaving the Web card cancels the pending item. Unapproved offers expire after two minutes. Approved downloads time out after ten minutes. [Electron DownloadItem API](https://www.electronjs.org/docs/latest/api/download-item).

## Qualification

Run `node tests/site-desktop.mjs` after building the UI and Core. It exercises the product controls on a Windows desktop against a synthetic loopback TLS server, including live video preview, muted audio, profile restart, logout isolation, approved popup and downloads, and the URL output. On Windows x64 the check provisions the pinned Xray and uses two separate loopback VLESS servers to verify per-card routing and failed connections. The fixture certificate override exists only in an unpackaged qualification run and verifies the exact certificate fingerprint for loopback.

Run `node tests/site-desktop.mjs --long-profile` to exercise the same controls under a long Windows profile path. The test also verifies that Forge reopens an existing session from the previous directory layout.

Run `node tests/shooting-project-windows.mjs` to generate a project and a verified ZIP under `.local/qualification/shooting-project-*/`. The ZIP opens through **Settings → Storage & backups**. The fixture includes synthetic lighting plates, Checklist, Schematic, Dataset, a Web reference, a call sheet and the versioned Gallery, Palette and Metadata scenario. It checks that cancellation leaves the last successful result available and that restored analyses still reference the exact input versions.
