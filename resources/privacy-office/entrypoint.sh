#!/bin/sh
set -eu
umask 077

test "$#" -eq 1 || exit 20
bookmarks=false
case "$1" in
  xlsx) engine=calc; bookmarks=true; extra='' ;;
  pptx) engine=impress; extra=',"ExportHiddenSlides":{"type":"boolean","value":"false"},"ExportNotesPages":{"type":"boolean","value":"false"},"ExportOnlyNotesPages":{"type":"boolean","value":"false"}' ;;
  odt) engine=writer; extra='' ;;
  *) exit 20 ;;
esac

mkdir -p /work/profile/user /work/input /work/output /work/home
cat > /work/profile/user/registrymodifications.xcu <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry">
  <item oor:path="/org.openoffice.Office.Common/Security/Scripting">
    <prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop>
  </item>
  <item oor:path="/org.openoffice.Office.Calc/Content/Update">
    <prop oor:name="Link" oor:op="fuse"><value>2</value></prop>
  </item>
</oor:items>
EOF

input="/work/input/document.$1"
head -c 33554433 > "$input"
test -s "$input" && test "$(stat -c '%s' "$input")" -le 33554432 || exit 21
properties='"ExportNotes":{"type":"boolean","value":"false"},"ExportNotesInMargin":{"type":"boolean","value":"false"},"ExportFormFields":{"type":"boolean","value":"false"},"IsAddStream":{"type":"boolean","value":"false"}'
outline=',"ExportBookmarks":{"type":"boolean","value":"'"$bookmarks"'"}'
timeout --kill-after=4s 45s /usr/bin/soffice -env:UserInstallation=file:///work/profile \
  --headless --norestore --nodefault --nofirststartwizard \
  --convert-to "pdf:${engine}_pdf_Export:{${properties}${outline}${extra}}" --outdir /work/output "$input" >/dev/null 2>&1 || exit 22

output=/work/output/document.pdf
test -s "$output" && test "$(stat -c '%s' "$output")" -le 134217728 || exit 23
test "$(head -c 5 "$output")" = '%PDF-' || exit 22
cat "$output"
