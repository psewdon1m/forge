# Private Office renderer

The Windows development profile renders XLSX, PPTX and ODT through the local Docker Desktop Linux engine.

Build the image from the Forge checkout and select its immutable ID before starting the development app.

```powershell
$officeEngine = 'npipe:////./pipe/dockerDesktopLinuxEngine'
docker --host $officeEngine build --platform linux/amd64 --file resources/privacy-office/Containerfile --tag forge-privacy-office-dev:v1 resources/privacy-office
$env:FORGE_PRIVACY_OFFICE_IMAGE_ID = docker --host $officeEngine image inspect forge-privacy-office-dev:v1 --format '{{.Id}}'
```

This profile uses Debian LibreOffice 7.4.7, pinned in the Containerfile. The image records its package versions in `/etc/forge-office-packages`. Forge uses the exact local image ID and never pulls an image during a preview or export. Packaged Forge requires its own signed runtime, which remains a separate release task.

The renderer receives the validated document on stdin and writes an intermediate PDF to stdout. Each run has a fresh profile on tmpfs, a read-only root, an unprivileged user, no network and no host directory mounts. Core excludes hidden XLSX sheets, freezes supported formula caches and supplies the expected visible slide count for PPTX. The intermediate PDF is rasterized. Verified Saver receives only newly composed image-only pages after the same preview pixels have been confirmed and checked independently.

XLSX paginates visible sheets and ignores saved print ranges. The desktop checks the intermediate PDF's outline against the ordered sheet names provided by Core before presenting any pages for approval. PPTX uses visible slides without speaker notes. The ODT profile uses the document's Writer pages. Packages with external references, active content or data without an unambiguous display value are rejected. The installed renderer fonts and their substitutions determine the visible result on this development profile.
