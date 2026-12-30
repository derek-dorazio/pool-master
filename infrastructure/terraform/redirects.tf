# -----------------------------------------------------------------------------
# PoolMaster — redirect domains (#1019)
#
# Every other domain we own answers 301 to this environment's site, path and
# query kept (README, Redirect Domains). A CloudFront Function gives the answer.
# Each domain has its own certificate and distribution: an ACM certificate holds
# 10 names by default, and a shared one would be reissued on every list change.
# -----------------------------------------------------------------------------

locals {
  # The hosts each domain answers on: bare, www. and, outside prod, the environment's prefix.
  redirect_hosts = {
    for domain in var.redirect_domains : domain => distinct([
      domain,
      "www.${domain}",
      "${local.env_subdomain_prefix[var.environment]}${domain}",
    ])
  }

  redirect_records = {
    for pair in setproduct(flatten(values(local.redirect_hosts)), ["A", "AAAA"]) :
    "${pair[0]} ${pair[1]}" => { host = pair[0], type = pair[1] }
  }

  redirect_domain_of_host = merge([
    for domain, hosts in local.redirect_hosts : { for host in hosts : host => domain }
  ]...)
}

data "aws_route53_zone" "redirect" {
  for_each = var.redirect_domains
  name     = each.key
}

resource "aws_acm_certificate" "redirect" {
  for_each = var.redirect_domains
  provider = aws.us_east_1

  domain_name               = each.key
  subject_alternative_names = ["*.${each.key}"]
  validation_method         = "DNS"

  lifecycle {
    create_before_destroy = true

    precondition {
      condition     = var.domain_name != "" && each.key != var.domain_name
      error_message = "redirect_domains needs domain_name set, and must not list it: ${each.key} would redirect to itself."
    }
  }

  tags = { Name = "${local.name_prefix}-redirect-${each.key}" }
}

# ACM asks for the same record for a domain and its wildcard, so one record validates both.
resource "aws_route53_record" "redirect_cert_validation" {
  for_each = var.redirect_domains

  zone_id = data.aws_route53_zone.redirect[each.key].zone_id
  name    = one([for o in aws_acm_certificate.redirect[each.key].domain_validation_options : o.resource_record_name if o.domain_name == each.key])
  type    = one([for o in aws_acm_certificate.redirect[each.key].domain_validation_options : o.resource_record_type if o.domain_name == each.key])
  ttl     = 60
  records = [one([for o in aws_acm_certificate.redirect[each.key].domain_validation_options : o.resource_record_value if o.domain_name == each.key])]

  allow_overwrite = true
}

resource "aws_acm_certificate_validation" "redirect" {
  for_each = var.redirect_domains
  provider = aws.us_east_1

  certificate_arn         = aws_acm_certificate.redirect[each.key].arn
  validation_record_fqdns = [aws_route53_record.redirect_cert_validation[each.key].fqdn]
}

resource "aws_cloudfront_function" "domain_redirect" {
  count = length(var.redirect_domains) > 0 ? 1 : 0

  name    = "${local.name_prefix}-domain-redirect"
  runtime = "cloudfront-js-2.0"
  comment = "301 from every redirect domain to the site"
  publish = true
  code    = templatefile("${path.module}/cloudfront-functions/domain-redirect.js", { target_host = local.app_domain })
}

resource "aws_cloudfront_distribution" "redirect" {
  for_each = var.redirect_domains

  enabled         = true
  is_ipv6_enabled = true
  comment         = "${local.name_prefix} redirect ${each.key}"
  price_class     = "PriceClass_100"
  aliases         = local.redirect_hosts[each.key]

  viewer_certificate {
    acm_certificate_arn      = aws_acm_certificate_validation.redirect[each.key].certificate_arn
    ssl_support_method       = "sni-only"
    minimum_protocol_version = "TLSv1.2_2021"
  }

  # CloudFront requires an origin. The function answers first, so nothing reaches this one.
  origin {
    domain_name = local.app_domain
    origin_id   = "site"

    custom_origin_config {
      http_port              = 80
      https_port             = 443
      origin_protocol_policy = "https-only"
      origin_ssl_protocols   = ["TLSv1.2"]
    }
  }

  # allow-all: an http:// request goes straight to the site, not to https:// on this domain first.
  default_cache_behavior {
    allowed_methods        = ["GET", "HEAD"]
    cached_methods         = ["GET", "HEAD"]
    target_origin_id       = "site"
    viewer_protocol_policy = "allow-all"

    forwarded_values {
      query_string = false
      cookies {
        forward = "none"
      }
    }

    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.domain_redirect[0].arn
    }
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  tags = { Name = "${local.name_prefix}-redirect-${each.key}" }
}

resource "aws_route53_record" "redirect" {
  for_each = local.redirect_records

  zone_id = data.aws_route53_zone.redirect[local.redirect_domain_of_host[each.value.host]].zone_id
  name    = each.value.host
  type    = each.value.type

  alias {
    name                   = aws_cloudfront_distribution.redirect[local.redirect_domain_of_host[each.value.host]].domain_name
    zone_id                = aws_cloudfront_distribution.redirect[local.redirect_domain_of_host[each.value.host]].hosted_zone_id
    evaluate_target_health = false
  }
}
