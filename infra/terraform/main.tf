# Oracle Cloud — tenancy A
module "oci_a" {
  count  = var.enable_oci_a ? 1 : 0
  source = "./modules/oci_host"

  providers = {
    oci = oci.a
  }

  tenancy_ocid        = var.oci_a.tenancy_ocid
  compartment_ocid    = coalesce(var.oci_a.compartment_ocid, var.oci_a.tenancy_ocid)
  region              = var.oci_a.region
  availability_domain = var.oci_a.availability_domain
  display_name        = var.oci_instance.display_name_a
  ssh_public_key      = var.ssh_public_key
  admin_user          = var.admin_user
  ocpus               = var.oci_instance.ocpus
  memory_gb           = var.oci_instance.memory_gb
  boot_gb             = var.oci_instance.boot_gb
  role                = "worker"
  cloud_init_path     = "${path.module}/cloud-init/base.yaml.tftpl"
}

# Oracle Cloud — tenancy B
module "oci_b" {
  count  = var.enable_oci_b ? 1 : 0
  source = "./modules/oci_host"

  providers = {
    oci = oci.b
  }

  tenancy_ocid        = var.oci_b.tenancy_ocid
  compartment_ocid    = coalesce(var.oci_b.compartment_ocid, var.oci_b.tenancy_ocid)
  region              = var.oci_b.region
  availability_domain = var.oci_b.availability_domain
  display_name        = var.oci_instance.display_name_b
  ssh_public_key      = var.ssh_public_key
  admin_user          = var.admin_user
  ocpus               = var.oci_instance.ocpus
  memory_gb           = var.oci_instance.memory_gb
  boot_gb             = var.oci_instance.boot_gb
  role                = "worker"
  cloud_init_path     = "${path.module}/cloud-init/base.yaml.tftpl"
}

# Optional Contabo VDS worker (enable_contabo).
# CAUTION: changing user_data or image_id reinstalls the instance.
resource "contabo_instance" "worker" {
  count = var.enable_contabo ? 1 : 0

  display_name = var.contabo_instance.display_name
  product_id   = var.contabo_instance.product_id
  region       = var.contabo_instance.region
  period       = var.contabo_instance.period
  default_user = "root"

  image_id = var.contabo_instance.image_id

  # Plain cloud-init YAML (NOT base64). Changing this reinstalls the VDS.
  user_data = templatefile("${path.module}/cloud-init/base.yaml.tftpl", {
    hostname       = var.contabo_instance.display_name
    admin_user     = var.admin_user
    ssh_public_key = var.ssh_public_key
    role           = "worker"
  })
}

# Ionos Cloud — import existing; do not create new paid servers here by default.
# terraform import ionoscloud_server.hub '<datacenter_id>/<server_id>'
data "ionoscloud_server" "hub" {
  count         = var.enable_ionos_cloud && var.ionos_hub.server_id != "" ? 1 : 0
  datacenter_id = var.ionos_hub.datacenter_id
  id            = var.ionos_hub.server_id
}

data "ionoscloud_server" "tiny" {
  count         = var.enable_ionos_cloud && var.ionos_tiny.server_id != "" ? 1 : 0
  datacenter_id = var.ionos_tiny.datacenter_id
  id            = var.ionos_tiny.server_id
}
