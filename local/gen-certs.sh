#!/usr/bin/env bash
# Generate local CA + exebox-web client cert + per-worker server certs for mock Incus.
# Idempotent: skips when ca.crt already exists (pass --force to regenerate).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CERTS="${ROOT}/certs"
FORCE=0

for arg in "$@"; do
  case "$arg" in
    --force | -f) FORCE=1 ;;
    -h | --help)
      cat <<'EOF'
Usage: ./local/gen-certs.sh [--force]

Generates under local/certs/:
  ca.crt / ca.key
  exebox-web.crt / exebox-web.key   (dashboard mTLS client)
  mock-incus-contabo.{crt,key}
  mock-incus-oci-a.{crt,key}
  mock-incus-oci-b.{crt,key}
EOF
      exit 0
      ;;
  esac
done

mkdir -p "$CERTS"

if [[ -f "${CERTS}/ca.crt" && "$FORCE" -eq 0 ]]; then
  echo "certs already present under ${CERTS} (use --force to regenerate)"
  exit 0
fi

umask 077
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

openssl genrsa -out "${CERTS}/ca.key" 4096
openssl req -x509 -new -nodes -key "${CERTS}/ca.key" -sha256 -days 3650 \
  -subj "/CN=exebox-local-ca" \
  -out "${CERTS}/ca.crt"

# Client identity (matches production CN=exebox-web)
openssl genrsa -out "${CERTS}/exebox-web.key" 4096
openssl req -new -key "${CERTS}/exebox-web.key" \
  -subj "/CN=exebox-web" \
  -out "${TMP}/exebox-web.csr"
openssl x509 -req -in "${TMP}/exebox-web.csr" \
  -CA "${CERTS}/ca.crt" -CAkey "${CERTS}/ca.key" -CAcreateserial \
  -out "${CERTS}/exebox-web.crt" -days 825 -sha256

make_server() {
  local name="$1"
  shift
  local san_args=("$@")
  openssl genrsa -out "${CERTS}/${name}.key" 4096
  openssl req -new -key "${CERTS}/${name}.key" \
    -subj "/CN=${name}" \
    -out "${TMP}/${name}.csr"
  cat >"${TMP}/${name}.ext" <<EOF
basicConstraints=CA:FALSE
keyUsage=digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=$(IFS=,; echo "${san_args[*]}")
EOF
  openssl x509 -req -in "${TMP}/${name}.csr" \
    -CA "${CERTS}/ca.crt" -CAkey "${CERTS}/ca.key" -CAcreateserial \
    -out "${CERTS}/${name}.crt" -days 825 -sha256 \
    -extfile "${TMP}/${name}.ext"
}

# SANs cover Docker DNS names + localhost (host-published ports).
make_server mock-incus-contabo \
  "DNS:mock-incus-contabo" "DNS:localhost" "IP:127.0.0.1"
make_server mock-incus-oci-a \
  "DNS:mock-incus-oci-a" "DNS:localhost" "IP:127.0.0.1"
make_server mock-incus-oci-b \
  "DNS:mock-incus-oci-b" "DNS:localhost" "IP:127.0.0.1"

# Hub Traefik self-signed (*.exebox.local)
openssl genrsa -out "${CERTS}/exebox.local.key" 4096
openssl req -new -key "${CERTS}/exebox.local.key" \
  -subj "/CN=*.exebox.local" \
  -out "${TMP}/exebox.local.csr"
cat >"${TMP}/exebox.local.ext" <<'EOF'
basicConstraints=CA:FALSE
keyUsage=digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=DNS:*.exebox.local,DNS:exebox.local,DNS:app.exebox.local,DNS:pangolin.exebox.local,DNS:api.exebox.local
EOF
openssl x509 -req -in "${TMP}/exebox.local.csr" \
  -CA "${CERTS}/ca.crt" -CAkey "${CERTS}/ca.key" -CAcreateserial \
  -out "${CERTS}/exebox.local.crt" -days 825 -sha256 \
  -extfile "${TMP}/exebox.local.ext"

# Traefik file provider expects a combined PEM sometimes; keep separate crt/key.
chmod 600 "${CERTS}"/*.key
rm -f "${CERTS}/ca.srl"

echo "wrote certs to ${CERTS}"
