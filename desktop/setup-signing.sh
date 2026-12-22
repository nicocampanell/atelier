#!/bin/sh
# Creates the self-signed "Atelier Local Signing" code-signing identity in the
# login keychain so rebuilt apps keep a stable designated requirement.
# Does nothing if the identity already exists. Trust settings are not changed.
set -eu
NAME="Atelier Local Signing"
if security find-identity -p codesigning | grep -q "\"$NAME\""; then
  echo "Identity \"$NAME\" already exists."
  exit 0
fi
umask 077
TMP=$(mktemp -d "${TMPDIR:-/tmp}/atelier-signing.XXXXXX")
trap 'rm -rf "$TMP"' EXIT INT TERM
SSL=/usr/bin/openssl
PASS=$(head -c 24 /dev/urandom | base64)
cat > "$TMP/openssl.cnf" <<CNF
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = $NAME
[ext]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
CNF
"$SSL" req -x509 -newkey rsa:2048 -nodes -days 3650 -config "$TMP/openssl.cnf" \
  -keyout "$TMP/key.pem" -out "$TMP/cert.pem" 2>/dev/null
"$SSL" pkcs12 -export -inkey "$TMP/key.pem" -in "$TMP/cert.pem" \
  -name "$NAME" -passout "pass:$PASS" -out "$TMP/id.p12"
security import "$TMP/id.p12" -k "$HOME/Library/Keychains/login.keychain-db" \
  -P "$PASS" -T /usr/bin/codesign
echo "Created identity \"$NAME\"."
security find-identity -p codesigning | grep "\"$NAME\""
