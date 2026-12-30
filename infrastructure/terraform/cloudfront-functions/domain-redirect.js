// Answers every request to a redirect domain (redirects.tf) with a 301 to the environment's site,
// keeping the path and query string exactly as sent. Terraform fills in the target host.
//
// A browser may keep the answer for an hour, no longer: a 301 with no limit is kept for good, and
// the target moves when an environment's domain_name does.
function handler(event) {
  var request = event.request;
  var query = request.rawQueryString();
  return {
    statusCode: 301,
    statusDescription: 'Moved Permanently',
    headers: {
      location: { value: 'https://${target_host}' + request.uri + (query ? '?' + query : '') },
      'cache-control': { value: 'public, max-age=3600' },
    },
  };
}
