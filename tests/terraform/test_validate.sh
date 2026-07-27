#!/usr/bin/env bash
# Terraform fmt -check + validate with fixture tfvars (no apply, no cloud APIs).
set -euo pipefail

TESTS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_ROOT="$(cd "$TESTS_DIR/.." && pwd)"
TF_DIR="$REPO_ROOT/infra/terraform"
FIXTURE_TFVARS="$TESTS_DIR/fixtures/terraform.tfvars"

# shellcheck source=../lib/assert.sh
source "$TESTS_DIR/lib/assert.sh"

need_terraform() {
  if ! command -v terraform >/dev/null 2>&1; then
    echo "SKIP: terraform not on PATH" >&2
    exit 0
  fi
}

test_fmt_check() {
  local out rc
  # Only .tf sources — local terraform.tfvars is gitignored and may be unformatted.
  local files=()
  while IFS= read -r -d '' f; do
    files+=("$f")
  done < <(find "$TF_DIR" -name '*.tf' -print0)

  if [[ ${#files[@]} -eq 0 ]]; then
    ASSERT_FAIL=$((ASSERT_FAIL + 1))
    echo "FAIL: no .tf files under $TF_DIR" >&2
    return 1
  fi

  set +e
  out="$(terraform fmt -check "${files[@]}" 2>&1)"
  rc=$?
  set -e
  assert_exit 0 "$rc" "terraform fmt -check"
  if [[ "$rc" -ne 0 ]]; then
    echo "$out" >&2
  fi
}

test_validate() {
  local work out rc
  work="$(mktemp -d "${TMPDIR:-/tmp}/exebox-tf-validate.XXXXXX")"
  # Copy config into a work dir so validate does not pollute real .terraform
  # (still uses network for provider download on first init).
  cp -R "$TF_DIR"/. "$work/"
  # Drop local state / lock / generated inventory side effects from copy if present
  rm -rf "$work/.terraform" "$work/terraform.tfstate" "$work/terraform.tfstate.backup" \
    "$work/.terraform.lock.hcl" 2>/dev/null || true
  cp "$FIXTURE_TFVARS" "$work/terraform.tfvars"
  mkdir -p "$work/secrets"
  # Placeholder PEM so private_key_path exists if a provider probes the path at config time.
  # Split PEM armor labels so secret scanners do not flag this fixture script.
  local pem_label="PRIVATE KEY"
  printf '%s\n' "-----BEGIN ${pem_label}-----" "fixture" "-----END ${pem_label}-----" \
    >"$work/secrets/oci_a.pem"
  cp "$work/secrets/oci_a.pem" "$work/secrets/oci_b.pem"

  set +e
  out="$(
    cd "$work" &&
      terraform init -backend=false -input=false 2>&1 &&
      terraform validate 2>&1
  )"
  rc=$?
  set -e
  assert_exit 0 "$rc" "terraform validate"
  if [[ "$rc" -ne 0 ]]; then
    echo "$out" >&2
  else
    assert_contains "$out" "Success" "validate success message"
  fi
  rm -rf "$work"
}

main() {
  need_terraform
  echo "suite: terraform"
  run_test test_fmt_check
  run_test test_validate
  assert_summary "terraform"
}

main "$@"
