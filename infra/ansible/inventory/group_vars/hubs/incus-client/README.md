# Incus webapp client TLS material (gitignored).
# Generated automatically by playbooks/incus.yml on first --incus run.
#
# Files:
#   exebox-web.crt  — public cert trusted on every worker
#   exebox-web.key  — private key for the Exebox dashboard / BFF only
#
# Dashboard remotes (one per worker), after Incus is up:
#   https://<hub-public-ip>:<proxyPort>
#   proxy ports: contabo=9443, oci-a=9444, oci-b=9445
# See .agents/INCUS/OVERVIEW.md
