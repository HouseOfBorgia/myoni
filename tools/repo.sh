#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: 2026 The Myoni authors
# repo.sh -- Myoni's RPM repository (rpm-md), as release.yml publishes it on
# GitHub Pages: installing harbour-myoni from it pulls in the runtime it
# requires (sailfish-electron<major>), as zypper and PackageKit resolve it.
#
#   tools/repo.sh sign <key file> <rpm>...
#       signs the RPMs in place with the private key in <key file> (armored,
#       no passphrase: it is a GitHub environment secret), after checking
#       that it is the key of packaging/RPM-GPG-KEY-myoni; then checks the
#       signatures with only that public key (rpmkeys -K)
#   tools/repo.sh make <key file> <site> <base URL> <rpm>...
#       writes the site into <site> (a new or empty folder):
#         index.html            how to add the repository
#         myoni.repo            for zypper ar (gpgkey included)
#         RPM-GPG-KEY-myoni     the public key
#         aarch64/              the RPMs and repodata/, its repomd.xml
#                               signed (.asc) and the key beside it (.key,
#                               where libzypp looks for an unknown one)
#       <base URL> is where <site> is served (https://<owner>.github.io/<repo>)
#
# Needs gpg (or gpg2), rpmsign, rpmkeys and createrepo_c (Ubuntu: rpm, createrepo-c;
# the Sailfish SDK has them). The metadata is compressed with gzip, which
# every libzypp reads (createrepo_c 1.x defaults to zstd).
set -euo pipefail

R="$(cd "$(dirname "$0")/.." && pwd)"
# (MYONI_REPO_PUB: another public key, for tests)
PUB="${MYONI_REPO_PUB:-$R/packaging/RPM-GPG-KEY-myoni}"

die() { echo "repo.sh: $*" >&2; exit 1; }

# GnuPG: gpg, or gpg2 (Sailfish ships GnuPG 2.0.4 as gpg2 only, and its
# libzypp checks the repository's signature with it: hence an RSA key)
GPG=$(command -v gpg || command -v gpg2) || die "no gpg"
gpg() { "$GPG" "$@"; }

# a fresh keyring with the key file, the key checked against $PUB;
# sets G (GNUPGHOME) and FPR
keyring() {
  local key="$1"
  [ -f "$key" ] || die "no key file $key"
  [ -f "$PUB" ] || die "no $PUB"
  G=$(mktemp -d "${TMPDIR:-/tmp}/myoni-gpg.XXXXXX")
  chmod 700 "$G"
  export GNUPGHOME="$G"
  trap 'gpgconf --kill gpg-agent 2>/dev/null || true' EXIT
  # (the public key first, as GnuPG 2.0 has no --import-options show-only)
  local want
  gpg --batch --quiet --import "$PUB" 2>/dev/null || die "gpg could not import $PUB"
  want=$(gpg --batch --with-colons --with-fingerprint --list-keys | awk -F: '$1=="fpr"{print $10; exit}')
  gpg --batch --quiet --allow-secret-key-import --import "$key" 2>/dev/null \
    || die "gpg could not import the key file"
  FPR=$(gpg --batch --with-colons --with-fingerprint --list-secret-keys | awk -F: '$1=="fpr"{print $10; exit}')
  [ -n "$FPR" ] || die "the key file has no private key"
  [ "$FPR" = "$want" ] || die "the private key ($FPR) is not the one in packaging/RPM-GPG-KEY-myoni ($want)"
}

# the RPMs' signatures, checked with a database holding only $PUB
check() {
  local db
  db=$(mktemp -d "${TMPDIR:-/tmp}/myoni-rpmdb.XXXXXX")
  rpmkeys --dbpath "$db" --import "$PUB"
  local f out kid="${FPR: -8}" fpr="${FPR,,}"
  kid="${kid,,}"
  for f in "$@"; do
    out=$(rpmkeys --dbpath "$db" -Kv "$f" 2>&1 || true)
    # a version 4 SHA-256 header signature by our key (rpm 4.x: "key ID
    # <last 8>: OK"; 6.x: "key fingerprint: <all>: OK"), and nothing bad,
    # unknown or missing
    if ! grep -qiE "V4 RSA/SHA256 signature, key (id $kid|fingerprint: $fpr): ok" <<<"$out" \
       || grep -qiE "BAD|NOKEY|NOTTRUSTED|NOT OK|NOTFOUND" <<<"$out"; then
      echo "$out" >&2
      die "$(basename "$f"): not signed with packaging/RPM-GPG-KEY-myoni"
    fi
    echo "signed: $(basename "$f")"
  done
}

cmd="${1:-}"; shift || true
case "$cmd" in
  sign)
    [ $# -ge 2 ] || die "usage: repo.sh sign <key file> <rpm>..."
    keyring "$1"; shift
    for f in "$@"; do [ -f "$f" ] || die "no $f"; done
    # SHA-256, and a version 4 signature: GnuPG 2.0 makes version 3 with
    # SHA-1 unless told (2.1 and later ignore --no-force-v3-sigs)
    rpmsign --addsign --define "_gpg_name $FPR" --define "_gpg_path $GNUPGHOME" --define "__gpg $GPG" \
            --define "_gpg_digest_algo sha256" --define "_gpg_sign_cmd_extra_args --no-force-v3-sigs" "$@" > /dev/null
    check "$@"
    ;;
  make)
    [ $# -ge 4 ] || die "usage: repo.sh make <key file> <site> <base URL> <rpm>..."
    keyring "$1"; S="$2"; BASE="${3%/}"; shift 3
    mkdir -p "$S"
    [ -z "$(ls -A "$S")" ] || die "$S is not empty"
    check "$@"
    mkdir "$S/aarch64"
    for f in "$@"; do
      case "$f" in *.aarch64.rpm|*.noarch.rpm) ;; *) die "not an aarch64 or noarch RPM: $f" ;; esac
      cp -p "$f" "$S/aarch64/"
    done
    createrepo_c --quiet --no-database --general-compress-type gz "$S/aarch64"
    gpg --batch --yes --armor --local-user "$FPR" --digest-algo sha256 --no-force-v3-sigs --detach-sign \
        --output "$S/aarch64/repodata/repomd.xml.asc" "$S/aarch64/repodata/repomd.xml"
    gpg --batch --verify "$S/aarch64/repodata/repomd.xml.asc" "$S/aarch64/repodata/repomd.xml" 2>/dev/null \
      || die "the repomd.xml signature does not verify"
    cp "$PUB" "$S/aarch64/repodata/repomd.xml.key"
    cp "$PUB" "$S/RPM-GPG-KEY-myoni"
    cat > "$S/myoni.repo" <<EOF
[myoni]
name=Myoni (aarch64)
enabled=1
autorefresh=1
baseurl=$BASE/aarch64/
type=rpm-md
gpgcheck=1
repo_gpgcheck=1
gpgkey=$BASE/RPM-GPG-KEY-myoni
EOF
    {
      echo '<!DOCTYPE html>'
      echo '<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">'
      echo '<title>Myoni RPM repository</title></head><body>'
      echo '<h1>Myoni RPM repository</h1>'
      echo '<p>For 64-bit phones (aarch64) with Sailfish OS 5.1 or later. Installing Myoni'
      echo 'from here also installs the Electron runtime it runs on.</p>'
      echo '<p>In a terminal on the phone (Settings, Developer tools):</p>'
      printf '<pre>devel-su\nzypper addrepo %s/myoni.repo\nzypper refresh myoni\npkcon install harbour-myoni\nexit</pre>\n' "$BASE"
      echo "<p>Key fingerprint: <code>$FPR</code> (<a href=\"RPM-GPG-KEY-myoni\">RPM-GPG-KEY-myoni</a>).</p>"
      echo '<p>Packages:</p><ul>'
      for f in "$@"; do
        b=$(basename "$f")
        echo "<li><a href=\"aarch64/$b\">$b</a><br><code>$(sha256sum "$f" | cut -d' ' -f1)</code></li>"
      done
      echo '</ul><p>Source: <a href="https://github.com/HouseOfBorgia/myoni">github.com/HouseOfBorgia/myoni</a></p>'
      echo '</body></html>'
    } > "$S/index.html"
    (cd "$S" && find . -type f | sort)
    ;;
  *) die "usage: repo.sh sign|make ... (see the top of tools/repo.sh)" ;;
esac
