#!/bin/bash
# Runs the web platform tests of the "tool-call" draft.
# https://github.com/WICG/agent-interaction-measurement
#
#   run-tests.sh script [wpt run options]
#       Chrome Canary with dist/tool-call.js. WPT downloads the browser and its ChromeDriver.
#
#   run-tests.sh /path/to/browser /path/to/chromedriver [wpt run options]
#       A browser that has the entry, such as headless_shell from a Chromium checkout.
#
# It needs Git and Python 3. WPT and the draft go to harness/tool-call/work, which Git ignores.
# TESTS=/path/to/agent-interaction-measurement uses a local copy of the tests. Paths in the options have
# to be absolute.

set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
work=$here/work
script=${SCRIPT:-$here/../../packages/agent-interaction-timing/dist/tool-call.js}

case ${1:-} in
  '' | -h | --help)
    sed -n '2,14s/^# \{0,1\}//p' "$0"
    exit 2
    ;;
  script)
    shift
    options=(--install-browser --channel canary --inject-script "$script" "$@" chrome)
    # Ubuntu 23.10 and later don't let a downloaded browser set up its sandbox, and then it doesn't start.
    # It only opens the tests here.
    if [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null)" = 1 ]; then
      options=(--binary-arg=--no-sandbox "${options[@]}")
    fi
    ;;
  *)
    browser=$(realpath "$1")
    driver=$(realpath "${2:?the path of ChromeDriver is missing}")
    product=chrome
    [[ $(basename "$browser") == *headless?shell* ]] && product=headless_shell
    options=(--binary "$browser" --webdriver-binary "$driver" "${@:3}" "$product")
    ;;
esac

if [ ! -d "$work/wpt" ]; then
  git clone --depth 1 --filter=blob:none --sparse https://github.com/web-platform-tests/wpt "$work/wpt"
  git -C "$work/wpt" sparse-checkout set common docs fonts interfaces resources tools
fi
if [ -z "${TESTS:-}" ]; then
  rm -rf "$work/draft"
  # GitHub keeps a pull request's ref after its branch is gone.
  git init -q "$work/draft"
  git -C "$work/draft" fetch -q --depth 1 https://github.com/WICG/agent-interaction-measurement refs/pull/5/head
  git -C "$work/draft" checkout -q FETCH_HEAD
  TESTS=$work/draft/tests/agent-interaction-measurement
fi
rm -rf "$work/wpt/agent-interaction-measurement"
cp -R "$TESTS" "$work/wpt/agent-interaction-measurement"

cd "$work/wpt"
exec ./wpt run --yes --test-types testharness "${options[@]}" agent-interaction-measurement
