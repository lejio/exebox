variable "ssh_public_key" {
  description = "SSH public key installed on all managed hosts"
  type        = string
}

variable "admin_user" {
  description = "Non-root admin user created by cloud-init / Ansible"
  type        = string
  default     = "exebox"
}

variable "enable_oci_a" {
  description = "Optional: create an OCI Ampere worker via module.oci_a (needs oci_a creds)"
  type        = bool
  default     = false
}

variable "enable_oci_b" {
  description = "Optional: create a second OCI Ampere worker via module.oci_b (needs oci_b creds)"
  type        = bool
  default     = false
}

variable "enable_contabo" {
  description = "Optional: create a Contabo VDS worker (needs contabo API creds)"
  type        = bool
  default     = false
}

variable "enable_ionos_cloud" {
  description = "True only if Ionos servers are IONOS Cloud Compute (API). Classic VPS → false + static_hosts."
  type        = bool
  default     = false
}

variable "oci_a" {
  description = "Oracle Cloud tenancy A credentials and placement"
  type = object({
    tenancy_ocid        = string
    user_ocid           = string
    fingerprint         = string
    private_key_path    = string
    region              = string
    compartment_ocid    = optional(string) # defaults to tenancy (root)
    availability_domain = optional(string)
  })
  default = {
    tenancy_ocid     = ""
    user_ocid        = ""
    fingerprint      = ""
    private_key_path = ""
    region           = "us-ashburn-1"
  }
  sensitive = true
}

variable "oci_b" {
  description = "Oracle Cloud tenancy B credentials and placement"
  type = object({
    tenancy_ocid        = string
    user_ocid           = string
    fingerprint         = string
    private_key_path    = string
    region              = string
    compartment_ocid    = optional(string)
    availability_domain = optional(string)
  })
  default = {
    tenancy_ocid     = ""
    user_ocid        = ""
    fingerprint      = ""
    private_key_path = ""
    region           = "us-ashburn-1"
  }
  sensitive = true
}

variable "oci_instance" {
  description = "Shared shape for optional OCI Ampere A1 workers (e.g. Always Free)"
  type = object({
    ocpus          = number
    memory_gb      = number
    boot_gb        = number
    display_name_a = string
    display_name_b = string
  })
  default = {
    ocpus          = 2
    memory_gb      = 12
    boot_gb        = 50
    display_name_a = "exebox-oci-a"
    display_name_b = "exebox-oci-b"
  }
}

variable "contabo" {
  description = "Contabo API credentials"
  type = object({
    oauth2_client_id     = string
    oauth2_client_secret = string
    oauth2_user          = string
    oauth2_pass          = string
  })
  default = {
    oauth2_client_id     = ""
    oauth2_client_secret = ""
    oauth2_user          = ""
    oauth2_pass          = ""
  }
  sensitive = true
}

variable "contabo_instance" {
  description = "Contabo VDS product settings (V8 = VDS S: 6 vCPU / ~24GB / 180GB NVMe)"
  type = object({
    display_name = string
    product_id   = string
    region       = string
    period       = number
    image_id     = optional(string)
  })
  default = {
    display_name = "exebox-contabo"
    product_id   = "V8"
    region       = "EU"
    period       = 1
  }
}

variable "contabo_public_ip" {
  description = "Optional override if Contabo IP is not yet readable from state"
  type        = string
  default     = ""
}

variable "ionos" {
  description = "IONOS Cloud API token (unused when enable_ionos_cloud = false)"
  type = object({
    token = string
  })
  default = {
    token = ""
  }
  sensitive = true
}

variable "ionos_hub" {
  description = "Existing Ionos hub (Cloud API only). public_ip is used for Ansible inventory."
  type = object({
    datacenter_id = string
    server_id     = string
    name          = string
    public_ip     = optional(string, "")
  })
  default = {
    datacenter_id = ""
    server_id     = ""
    name          = "exebox-ionos-hub"
    public_ip     = ""
  }
}

variable "ionos_tiny" {
  description = "Existing Ionos tiny (Cloud API only). public_ip is used for Ansible inventory."
  type = object({
    datacenter_id = string
    server_id     = string
    name          = string
    public_ip     = optional(string, "")
  })
  default = {
    datacenter_id = ""
    server_id     = ""
    name          = "exebox-ionos-tiny"
    public_ip     = ""
  }
}

variable "static_hosts" {
  description = "Primary day-0 path: existing hosts by IP (hub required). Not used for dashboard Add Server hosts."
  type = list(object({
    name = string
    ip   = string
    role = string # hub | worker | utility
    arch = string # amd64 | arm64
  }))
  default = []
}
