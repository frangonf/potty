#!/bin/sh
# Fresh Linux/Chromium acceptance. Run one lane at a time in each checkout.
# All guest applications, data, certificates and listeners are synthetic.
set -eu
cd "$(dirname "$0")/.."

case "${1-}" in
  browser|sdk|network|graphics|engines|probe) ;;
  *) echo 'Usage: sh testbench/reviews.sh browser|sdk|network|graphics|engines|probe' >&2; exit 2 ;;
esac
pnpm build:sdk
if [ "$1" != graphics ]; then
  POTTY_BRANCH_BASE=${POTTY_BRANCH_BASE:-$(nix-build --no-out-link nix/branch.nix)}
  export POTTY_BRANCH_BASE
fi
if [ "$1" = browser ] || [ "$1" = sdk ]; then
  POTTY_FASTAPI_BASE=${POTTY_FASTAPI_BASE:-$(nix-build --no-out-link nix/branch.nix --argstr backend fastapi)}
  POTTY_VITE_BASE=${POTTY_VITE_BASE:-$(nix-build --no-out-link nix/review-vite.nix)}
  export POTTY_FASTAPI_BASE POTTY_VITE_BASE
fi
case "$1" in
  engines)
    POTTY_BROWSER_TOOLS=${POTTY_BROWSER_TOOLS:-$(nix-build --no-out-link nix/review-browsers.nix)}
    export POTTY_BROWSER_TOOLS
    node --test testbench/review-browsers.test.ts
    node testbench/review-browsers.ts
    POTTY_VITE_BASE=${POTTY_VITE_BASE:-$(nix-build --no-out-link nix/review-vite.nix)}
    export POTTY_VITE_BASE
    node testbench/review-browsers.ts --vite
    ;;
  probe)
    # This lane requires Chromium's process sandbox. Keep it separate
    # on runners whose AppArmor policy disallows user namespaces.
    POTTY_FASTAPI_BASE=${POTTY_FASTAPI_BASE:-$(nix-build --no-out-link nix/branch.nix --argstr backend fastapi)}
    export POTTY_FASTAPI_BASE
    POTTY_PROBE_BROWSER=1 node --test testbench/review-compat-probe.test.ts
    POTTY_REVIEW_CLI_BROWSER=1 node --test testbench/review-cli.test.ts
    web=$(nix-build --no-out-link nix/review-web.nix)
    PATH="$web/bin:$PATH" POTTY_REVIEW_CI_PROBE=1 POTTY_REVIEW_CI_BROWSER=1 \
      node --test testbench/review-ci-external.test.ts
    ;;
  browser)
    pnpm prepare:review-services
    pnpm prepare:review-django
    pnpm prepare:review-next
    pnpm exec tsc --project examples/review-django
    pnpm exec tsc --project examples/review-compat
    POTTY_REVIEW_COMPAT=${POTTY_REVIEW_COMPAT:-$(nix-build --no-out-link nix/review-compat.nix)}
    POTTY_REVIEW_DJANGO=${POTTY_REVIEW_DJANGO:-$(nix-build --no-out-link nix/review-django.nix)}
    export POTTY_REVIEW_COMPAT POTTY_REVIEW_DJANGO
    node packaging/review-site.mjs --demo --vite --fastapi --services --django --next --layers
    web=$(nix-build --no-out-link nix/review-web.nix)
    PATH="$web/bin:$PATH" POTTY_REVIEW_CI_BROWSER=1 node --test testbench/review-ci-external.test.ts
    node testbench/review-smoke.ts --standby --ports --services --django --next --repair
    node testbench/review-notes.ts
    node testbench/review-open.ts
    node testbench/review-inspect.ts
    node testbench/review-mobile.ts dist/review
    node testbench/review-copy.ts
    node testbench/review-edits.ts
    node testbench/review-series.ts
    node testbench/review-terminal-links.ts
    node testbench/review-compat.ts
    node testbench/review-django.ts
    node testbench/review-next.ts
    ;;
  sdk)
    node testbench/review-build-consumer.ts
    node testbench/review-offline.ts --vite --fastapi
    node testbench/preview-headers.ts
    node testbench/review-embedding.ts
    node testbench/react-preview.ts
    POTTY_REVIEW_VM_TEST=1 node --test --test-concurrency=1 \
      testbench/review-runtime.test.ts testbench/review-ports.test.ts \
      testbench/review-service-files.test.ts testbench/review-prepare.test.ts
    pnpm build:review-vite
    node testbench/preview-refresh.ts
    node testbench/preview-cleanup.ts
    node testbench/review-sdk.ts --prepared --pack
    node testbench/review-sdk.ts --file
    node testbench/review-ws-shim.ts
    node testbench/review-vite.ts
    node testbench/review-sdk.ts --development
    node testbench/review-sdk.ts --development --prepared
    node testbench/review-composition-smoke.ts
    POTTY_BRANCH_BASE=${POTTY_REVIEW_NODE:-$(nix-build --no-out-link nix/review-node.nix)}
    node testbench/review-node.ts
    ;;
  network)
    node testbench/connect-browser.ts
    sh testbench/review-native.sh
    node testbench/review-gateway-browser.ts
    node testbench/review-egress-linux.ts
    node testbench/review-authority.ts
    web=$(nix-build --no-out-link nix/review-web.nix)
    PATH="$web/bin:$PATH" node testbench/review-static-server.ts
    PATH="$web/bin:$PATH" node testbench/review-static-server.ts --segments
    PATH="$web/bin:$PATH" node testbench/review-nginx-private.ts --segments
    PATH="$web/bin:$PATH" node testbench/review-internet-browser.ts
    ;;
  graphics)
    POTTY_GRAPHICS_WIDGETS=${POTTY_GRAPHICS_WIDGETS:-$(nix-build --no-out-link nix/graphics.nix --arg widgets true)}
    POTTY_GRAPHICS_GTK=${POTTY_GRAPHICS_GTK:-$(nix-build --no-out-link nix/graphics.nix --arg gtk true)}
    export POTTY_GRAPHICS_WIDGETS POTTY_GRAPHICS_GTK
    pnpm exec tsc --project examples/graphics
    node packaging/graphics.mjs --widgets --gtk
    node testbench/graphics-smoke.ts
    node testbench/graphics-widgets.ts
    node testbench/graphics-gtk.ts
    POTTY_GRAPHICS=$POTTY_GRAPHICS_WIDGETS node testbench/graphics-qt.ts
    POTTY_GRAPHICS=${POTTY_GRAPHICS:-$(nix-build --no-out-link nix/graphics.nix)}
    export POTTY_GRAPHICS
    node testbench/graphics-sdk.ts
    ;;
esac
