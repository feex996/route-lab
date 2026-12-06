#!/usr/bin/env bash
set -euo pipefail

project_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
repo_dir="$(cd "$project_dir/.." && pwd)"
output_dir="${1:-$repo_dir/build/ios}"
mkdir -p "$output_dir"
output_dir="$(cd "$output_dir" && pwd)"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "Building this iOS app requires macOS and Xcode." >&2
  exit 1
fi

work_dir="$(mktemp -d "${TMPDIR:-/tmp}/route-lab-ios.XXXXXX")"
xcodebuild -version
xcrun --sdk iphoneos --show-sdk-version

xcodebuild \
  -project "$project_dir/RouteLabIOS.xcodeproj" \
  -scheme RouteLabIOS \
  -configuration Release \
  -sdk iphoneos \
  -destination "generic/platform=iOS" \
  -derivedDataPath "$work_dir/DerivedData" \
  CODE_SIGNING_ALLOWED=NO \
  CODE_SIGNING_REQUIRED=NO \
  CODE_SIGN_IDENTITY="" \
  build 2>&1 | tee "$output_dir/xcodebuild.log"

app_path="$work_dir/DerivedData/Build/Products/Release-iphoneos/RouteLabIOS.app"
test -f "$app_path/RouteLabIOS"
/usr/bin/plutil -lint "$app_path/Info.plist"
mkdir "$work_dir/Payload"
/usr/bin/ditto "$app_path" "$work_dir/Payload/RouteLabIOS.app"
ipa_path="$output_dir/RouteLabIOS-0.1.0-unsigned.ipa"
if [[ -e "$ipa_path" ]]; then
  echo "IPA already exists; use an empty output directory: $ipa_path" >&2
  exit 1
fi
(cd "$work_dir" && /usr/bin/zip -qry "$ipa_path" Payload)
/usr/bin/unzip -tq "$ipa_path"
/usr/bin/shasum -a 256 "$ipa_path" | tee "$output_dir/SHA256SUMS.txt"
echo "Unsigned IPA ready for personal signing: $ipa_path"
