# -----------------------------------------------------------------------------
# PoolMaster Terraform Variables
# -----------------------------------------------------------------------------

variable "environment" {
  description = "Deployment environment (qa, staging, prod)"
  type        = string
  default     = "qa"

  validation {
    condition     = contains(["qa", "staging", "prod"], var.environment)
    error_message = "Environment must be qa, staging, or prod."
  }
}

variable "region" {
  description = "AWS region"
  type        = string
  default     = "us-east-2"
}

variable "project_name" {
  description = "Project name used for resource naming"
  type        = string
  default     = "poolmaster"
}

# --- Domain & SSL (optional — leave empty to skip DNS/HTTPS) ---

variable "domain_name" {
  description = "Root domain name (e.g., poolmaster.app). Its hosted zone, in this account, is found by name. Leave empty to skip DNS/HTTPS."
  type        = string
  default     = ""
}

variable "previous_domain_name" {
  description = "Set only while domain_name is moving: the domain the site is leaving. The site answers on both hosts and system email may still go from the old one, until an apply without it hands the old host to redirect_domains (README, Moving to Another Domain)."
  type        = string
  default     = ""
}

variable "acm_certificate_arn" {
  description = "ACM certificate ARN for HTTPS. Leave empty to skip HTTPS listener."
  type        = string
  default     = ""
}

variable "redirect_domains" {
  description = "Domains we own that answer 301 to this environment's site, path and query kept (redirects.tf). Each needs its hosted zone in this account. A domain belongs to one environment's list at a time. domain_name may be listed too: its other hosts then redirect, never the one that serves the site."
  type        = set(string)
  default     = []

  validation {
    condition     = alltrue([for d in var.redirect_domains : can(regex("^[a-z0-9-]+\\.[a-z]+$", d))])
    error_message = "Each redirect domain is a bare lower-case domain, like example.com: no www., no https://."
  }
}

variable "dmarc_report_email" {
  description = "Mailbox for DMARC aggregate reports on the sending domain. Leave empty to publish DMARC without reports."
  type        = string
  default     = ""
}

variable "ses_events_subscribed" {
  description = "Subscribe core-api to the SES events topic. Set true only once a deploy has core-api running with SES_EVENTS_TOPIC_ARN, so it can confirm the subscription (README, System email (SES))."
  type        = bool
  default     = false
}

# --- Database ---

variable "db_instance_class" {
  description = "RDS instance class"
  type        = string
  default     = "db.t3.micro"
}

variable "db_allocated_storage" {
  description = "RDS allocated storage in GB"
  type        = number
  default     = 20
}

variable "db_name" {
  description = "PostgreSQL database name"
  type        = string
  default     = "poolmaster"
}

variable "db_username" {
  description = "PostgreSQL master username"
  type        = string
  default     = "poolmaster"
  sensitive   = true
}

variable "db_password" {
  description = "PostgreSQL master password. Required — set via TF_VAR_db_password or an untracked tfvars file; the committed examples deliberately leave it unset"
  type        = string
  sensitive   = true
}

variable "jwt_secret" {
  description = "JWT signing key for the core-api. Required — set via TF_VAR_jwt_secret or an untracked tfvars file. The previous deterministic dev fallback in source code was removed in pool-master-rop.76.1; the core-api throws at startup if the env var is unset. Generate with: openssl rand -base64 48 | tr -d '\\n'."
  type        = string
  sensitive   = true

  validation {
    condition     = length(trimspace(var.jwt_secret)) >= 32
    error_message = "jwt_secret is required and must be at least 32 characters; the core-api refuses to start on a shorter one. Generate with: openssl rand -base64 48 | tr -d '\\n'. Do NOT commit the value — set it via TF_VAR_jwt_secret or an untracked tfvars file."
  }
}

# #3293 — the root admin core-api makes when it starts on a database with none. It refuses to
# start there without all three, and ignores them once a root admin exists (it never changes an
# account). QA's are the POOLMASTER_E2E_ADMIN_IDENTIFIER / _PASSWORD GitHub secrets' values.
variable "first_root_admin_email" {
  description = "Email of the root admin core-api makes on a database with no root admin."
  type        = string

  validation {
    condition     = length(trimspace(var.first_root_admin_email)) > 0
    error_message = "first_root_admin_email is required: the address of the first root admin."
  }
}

variable "first_root_admin_username" {
  description = "Username of the root admin core-api makes on a database with no root admin."
  type        = string

  validation {
    condition     = length(trimspace(var.first_root_admin_username)) > 0
    error_message = "first_root_admin_username is required: the sign-in name of the first root admin."
  }
}

variable "first_root_admin_password" {
  description = "Password of the root admin core-api makes on a database with no root admin. Required — set via TF_VAR_first_root_admin_password or an untracked tfvars file; never commit it."
  type        = string
  sensitive   = true

  validation {
    condition     = length(trimspace(var.first_root_admin_password)) > 0
    error_message = "first_root_admin_password is required. Set it via TF_VAR_first_root_admin_password; do NOT commit the value."
  }
}

variable "db_connection_limit" {
  description = "Prisma connection pool size per core-api task (connection_limit on DATABASE_URL). Every task, the migrate task and the operator tunnel share the instance's max_connections; size it so all of them fit with deploy overlap (README, Database Connection Pool)."
  type        = number
  default     = 10

  validation {
    condition     = var.db_connection_limit >= 1 && floor(var.db_connection_limit) == var.db_connection_limit
    error_message = "db_connection_limit must be a whole number of at least 1."
  }
}

variable "db_pool_timeout_seconds" {
  description = "Seconds a query waits for a free pooled connection before Prisma fails it (pool_timeout on DATABASE_URL)."
  type        = number
  default     = 20

  validation {
    condition     = var.db_pool_timeout_seconds >= 1 && floor(var.db_pool_timeout_seconds) == var.db_pool_timeout_seconds
    error_message = "db_pool_timeout_seconds must be a whole number of at least 1."
  }
}

variable "db_publicly_accessible" {
  description = "Whether the RDS instance should expose a public endpoint. Keep false by default; only enable intentionally for environments that require direct operator access."
  type        = bool
  default     = false
}

variable "db_allowed_cidr_blocks" {
  description = "Additional direct-ingress CIDR blocks allowed to reach PostgreSQL. Use for explicitly approved operator IPs only."
  type        = list(string)
  default     = []
}

# --- ECS ---

variable "ecs_cpu" {
  description = "Fargate vCPU units per task (256 = 0.25 vCPU)"
  type        = number
  default     = 256
}

variable "ecs_memory" {
  description = "Fargate memory in MiB per task"
  type        = number
  default     = 512
}

variable "core_api_log_level" {
  description = "Runtime LOG_LEVEL for the core-api container."
  type        = string
  default     = "info"

  validation {
    condition     = contains(["debug", "info", "warn", "error", "fatal"], var.core_api_log_level)
    error_message = "core_api_log_level must be one of debug, info, warn, error, or fatal."
  }
}

variable "core_api_bootstrap_image_tag" {
  description = "Immutable bootstrap image tag for the initial core-api and migrate task definitions. CI/CD registers later revisions from released images."
  type        = string
  default     = "bootstrap"
}

variable "balldontlie_api_key" {
  description = "BALLDONTLIE API key (#1495). Required: a deployed core-api does not start without it. core-api reads the key from Secrets Manager; its base URL and requests a minute are the Provider row's, set on the root admin Providers page (#2039). Do NOT commit it: set TF_VAR_balldontlie_api_key, reusing the value already in Secrets Manager (apply-terraform skill)."
  type        = string
  sensitive   = true

  validation {
    condition     = length(trimspace(var.balldontlie_api_key)) > 0
    error_message = "balldontlie_api_key is required and must be non-empty. Do NOT commit the value: set it via TF_VAR_balldontlie_api_key."
  }
}

variable "balldontlie_webhook_secret" {
  description = "BALLDONTLIE webhook endpoint signing secret (#1498), shown once when the endpoint is created or its secret rotated. Empty leaves the receiver refusing every delivery. When set, core-api reads it from Secrets Manager as BALLDONTLIE_WEBHOOK_SECRET. Do NOT commit it: set TF_VAR_balldontlie_webhook_secret, reusing the value already in Secrets Manager (apply-terraform skill)."
  type        = string
  sensitive   = true
  default     = ""
}

# --- Networking ---

variable "vpc_cidr" {
  description = "VPC CIDR block"
  type        = string
  default     = "10.0.0.0/16"
}

variable "availability_zones" {
  description = "List of availability zones"
  type        = list(string)
  default     = ["us-east-2a", "us-east-2b"]
}

variable "db_access_host_enabled" {
  description = "Create the small SSM port forwarding host operators use to reach PostgreSQL from a laptop (db-access.tf). It has no inbound rules or SSH key; access is through Session Manager with the operator's IAM credentials."
  type        = bool
  default     = false
}
