#!/bin/sh
# Repository policy checks. CI and devenv run the same commands.
# Without an argument, run both groups.
set -eu
cd "$(dirname "$0")/.."

workflows() {
  actionlint
  actionlint examples/review-ci/review-*.yml examples/review-ci/static/review-publish.yml
  zizmor --pedantic --no-ignores --strict-collection .github \
    examples/review-ci/review-*.yml examples/review-ci/static/review-publish.yml
}
secrets() {
  gitleaks git --config .gitleaks.toml --redact --no-banner .
}

case "${1:-all}" in
  workflows) workflows ;;
  secrets) secrets ;;
  all) workflows; secrets ;;
  *) echo 'Usage: policy.sh [workflows|secrets]' >&2; exit 2 ;;
esac
