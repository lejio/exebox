# Offline fixture for terraform validate — all cloud enables off, placeholder creds.
# Never used for apply against real providers.

ssh_public_key = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFixtureKeyForValidateOnly fixture@exebox"
admin_user     = "exebox"

enable_oci_a       = false
enable_oci_b       = false
enable_contabo     = false
enable_ionos_cloud = false

oci_a = {
  tenancy_ocid     = "ocid1.tenancy.oc1..fixture"
  user_ocid        = "ocid1.user.oc1..fixture"
  fingerprint      = "aa:bb:cc:dd:ee:ff:00:11:22:33:44:55:66:77:88:99"
  private_key_path = "./secrets/oci_a.pem"
  region           = "us-ashburn-1"
}

oci_b = {
  tenancy_ocid     = "ocid1.tenancy.oc1..fixture"
  user_ocid        = "ocid1.user.oc1..fixture"
  fingerprint      = "aa:bb:cc:dd:ee:ff:00:11:22:33:44:55:66:77:88:99"
  private_key_path = "./secrets/oci_b.pem"
  region           = "us-ashburn-1"
}

contabo = {
  oauth2_client_id     = "fixture"
  oauth2_client_secret = "fixture"
  oauth2_user          = "fixture@example.com"
  oauth2_pass          = "fixture"
}

ionos = {
  token = ""
}

static_hosts = []
