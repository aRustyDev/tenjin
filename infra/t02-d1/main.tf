terraform {
  required_version = ">= 1.10.0"

  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 5.0"
    }
  }

  # Configure an encrypted, access-controlled backend with -backend-config.
  # Do not initialize against the default local backend for a hosted run.
  backend "s3" {}
}

provider "cloudflare" {}

resource "cloudflare_d1_database" "qualification" {
  account_id = var.account_id
  name       = var.database_name
}

output "database_id" {
  description = "ID of the dedicated qualification database."
  value       = cloudflare_d1_database.qualification.id
}

output "database_name" {
  description = "Name of the dedicated qualification database."
  value       = cloudflare_d1_database.qualification.name
}

variable "account_id" {
  description = "Approved Cloudflare account ID."
  type        = string
  validation {
    condition     = can(regex("^[0-9a-f]{32}$", var.account_id))
    error_message = "Provide a 32-character lowercase Cloudflare account ID."
  }
}

variable "database_name" {
  description = "Unique disposable qualification database name."
  type        = string
  validation {
    condition     = can(regex("^tenjin-t02-qual-[a-z0-9-]{6,40}$", var.database_name))
    error_message = "Use a unique tenjin-t02-qual- prefixed name."
  }
}
