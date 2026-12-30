# -----------------------------------------------------------------------------
# PoolMaster — state moves for #1018, when QA left ultimateofficepoolmanager.com
#
# They keep what QA already has under its new addresses, so nothing on the old
# host is deleted and created again. Delete this file once QA has applied it.
#
# One thing cannot be a move: the old certificate's two entries,
# aws_route53_record.cloudfront_cert_validation, are one DNS record that
# cert_validation now holds. Left in the state, deleting them would delete the
# record under it, so the owner takes both out with terraform state rm before
# the first plan.
# -----------------------------------------------------------------------------

moved {
  from = aws_route53_record.redirect_cert_validation
  to   = aws_route53_record.cert_validation
}

moved {
  from = aws_route53_record.webapp_cdn[0]
  to   = aws_route53_record.redirect["qa.ultimateofficepoolmanager.com A"]
}

moved {
  from = aws_ses_domain_identity.mail[0]
  to   = aws_ses_domain_identity.mail["qa.ultimateofficepoolmanager.com"]
}

moved {
  from = aws_ses_domain_dkim.mail[0]
  to   = aws_ses_domain_dkim.mail["qa.ultimateofficepoolmanager.com"]
}

moved {
  from = aws_ses_domain_mail_from.mail[0]
  to   = aws_ses_domain_mail_from.mail["qa.ultimateofficepoolmanager.com"]
}

moved {
  from = aws_route53_record.ses_dkim[0]
  to   = aws_route53_record.ses_dkim["qa.ultimateofficepoolmanager.com 0"]
}

moved {
  from = aws_route53_record.ses_dkim[1]
  to   = aws_route53_record.ses_dkim["qa.ultimateofficepoolmanager.com 1"]
}

moved {
  from = aws_route53_record.ses_dkim[2]
  to   = aws_route53_record.ses_dkim["qa.ultimateofficepoolmanager.com 2"]
}

moved {
  from = aws_route53_record.ses_mail_from_mx[0]
  to   = aws_route53_record.ses_mail_from_mx["qa.ultimateofficepoolmanager.com"]
}

moved {
  from = aws_route53_record.ses_mail_from_spf[0]
  to   = aws_route53_record.ses_mail_from_spf["qa.ultimateofficepoolmanager.com"]
}

moved {
  from = aws_route53_record.ses_dmarc[0]
  to   = aws_route53_record.ses_dmarc["qa.ultimateofficepoolmanager.com"]
}
