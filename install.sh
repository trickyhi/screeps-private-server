#!/bin/bash
# Sets up this server on a Linux machine (or WSL). Run it again after a pull.
#   ./install.sh                     the headless test server (headless/) and its check
#   ./install.sh --standalone        also the standalone server (npx screeps start)
#   ./install.sh --modules x.tgz     take the built packages from a file instead of building them (no compiler needed)
#   ./install.sh --pack x.tgz        write that file from this machine's installation (same Linux and CPU type)
# Needs git, and to build: gcc, g++, make, python3. Node 22 goes to ~/node22 when there is none.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"
NODE_VERSION=22.23.4 STANDALONE= MODULES= PACK=
while [ $# -gt 0 ]; do case $1 in
    --standalone) STANDALONE=1;; --modules) MODULES=$(readlink -f "$2"); shift;; --pack) PACK=$(readlink -f "$2"); shift;;
    *) echo "unknown option $1"; exit 2;; esac; shift; done
if [ -n "$PACK" ]; then
    tar -czf "$PACK" headless/node_modules $([ -d node_modules ] && echo node_modules); ls -lh "$PACK"; exit
fi
[ -x ~/node22/bin/node ] && export PATH=~/node22/bin:$PATH
if ! node -e 'const [a, b] = process.versions.node.split("."); process.exit(a == 22 && b >= 9 ? 0 : 1)' 2>/dev/null; then
    case $(uname -m) in x86_64) ARCH=x64;; aarch64) ARCH=arm64;; *) echo "no Node for $(uname -m)"; exit 1;; esac
    F=node-v$NODE_VERSION-linux-$ARCH.tar.gz T=$(mktemp -d)
    (cd "$T" && curl -fsSLO "https://nodejs.org/dist/v$NODE_VERSION/$F" && curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/SHASUMS256.txt" | grep " $F\$" | sha256sum -c -)
    mkdir -p ~/node22 && tar -xzf "$T/$F" -C ~/node22 --strip-components=1 && rm -r "$T"
    export PATH=~/node22/bin:$PATH
fi
echo "node $(node -v)"
if [ -n "$MODULES" ]; then
    rm -rf headless/node_modules; tar -xzf "$MODULES"
else
    for c in gcc g++ make python3; do command -v $c >/dev/null || { echo "missing $c: install it, or use --modules"; exit 1; }; done
    (cd headless && npm ci --no-audit --no-fund)
    if [ -n "$STANDALONE" ]; then npm ci --no-audit --no-fund; fi
fi
node headless/check.js 100
