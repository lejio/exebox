# Optional OCI providers (enable_oci_a / enable_oci_b). Two aliases for separate tenancies.
provider "oci" {
  alias            = "a"
  tenancy_ocid     = var.oci_a.tenancy_ocid
  user_ocid        = var.oci_a.user_ocid
  fingerprint      = var.oci_a.fingerprint
  private_key_path = var.oci_a.private_key_path
  region           = var.oci_a.region
}

provider "oci" {
  alias            = "b"
  tenancy_ocid     = var.oci_b.tenancy_ocid
  user_ocid        = var.oci_b.user_ocid
  fingerprint      = var.oci_b.fingerprint
  private_key_path = var.oci_b.private_key_path
  region           = var.oci_b.region
}

provider "contabo" {
  oauth2_client_id     = var.contabo.oauth2_client_id
  oauth2_client_secret = var.contabo.oauth2_client_secret
  oauth2_user          = var.contabo.oauth2_user
  oauth2_pass          = var.contabo.oauth2_pass
}

# Token is required by the provider to configure even when enable_ionos_cloud=false
# (no Ionos resources are then created). Use a real token only when the cloud flag is on.
provider "ionoscloud" {
  token = var.ionos.token != "" ? var.ionos.token : "unused"
}
