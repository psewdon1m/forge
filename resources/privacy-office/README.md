# Private Office renderer

Forge renders supported XLSX, PPTX and ODT through the local Docker Desktop Linux engine. Start that engine before using the Office profile.

The full Windows installer carries the Office image inside the signed Metadata Runtime. The application descriptor binds the Office archive SHA-256, size, revision and permitted Linux image identities. The installer verifies the Metadata Runtime before extracting it. At first use Forge verifies the local image or checks the bundled archive and imports it into the local engine. Conversion uses the verified local image without looking up a registry. An unavailable engine or invalid package blocks the Office operation and its release signal.

Build the image from the Forge checkout and select its immutable ID before starting the development app.

```powershell
$officeEngine = 'npipe:////./pipe/dockerDesktopLinuxEngine'
docker --host $officeEngine build --platform linux/amd64 --file resources/privacy-office/Containerfile --tag forge-privacy-office-dev:v1 resources/privacy-office
$env:FORGE_PRIVACY_OFFICE_IMAGE_ID = docker --host $officeEngine image inspect forge-privacy-office-dev:v1 --format '{{.Id}}'
```

This profile uses Debian LibreOffice 7.4.7, pinned in the Containerfile. The image records its package versions in `/etc/forge-office-packages`. Installed Forge uses the release descriptor. Development Forge uses the explicit image ID.

The release candidate builds its image on Linux using `node scripts/stage-office-runtime.mjs DIRECTORY REVISION`. The Windows packager receives that directory through `FORGE_PRIVACY_OFFICE_RUNTIME`. It rechecks the revision, image identities, archive size and digest before including the files in the signed build. For a local rehearsal the build command accepts a previously qualified local image ID as its third argument. The Office archive counts toward the Metadata Runtime's 512 MiB compressed limit.

The renderer receives the validated document on stdin and writes an intermediate PDF to stdout. Each run has a fresh profile on tmpfs, a read-only root, an unprivileged user, no network and no host directory mounts. Core excludes hidden XLSX sheets, freezes supported formula caches and supplies the expected visible slide count for PPTX. The intermediate PDF is rasterized. Verified Saver receives only newly composed image-only pages after the same preview pixels have been confirmed and checked independently.

XLSX paginates visible sheets and ignores saved print ranges. The desktop checks the intermediate PDF's outline against the ordered sheet names provided by Core before presenting any pages for approval. PPTX uses visible slides without speaker notes. The ODT profile uses the document's Writer pages. Packages with external references, active content or data without an unambiguous display value are rejected. The renderer fonts and their substitutions determine the visible result, which users can inspect in Content Redaction before approval.

Semantic De-identification inventories visible XLSX, PPTX and ODT pages through the same renderer and the local English and Russian OCR engine. Its private proof binds the approved source bytes, prepared Office projection and exact runtime. Core also checks the visible slide count when recording a PPTX scan. The author reviews the pages contributing eligible facts before approving the reconstructed public summary. Each review re-renders the selected page and checks its pixel digest against the scan.
