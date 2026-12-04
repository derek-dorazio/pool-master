// SPA routing for the S3 behavior of both distributions in cloudfront.tf. A URI with a file extension
// (.js, .css, .png) is served as-is; any other is a client-side route and gets /index.html.
//
// Event pages (#1010): a link-preview crawler runs no script, so for an event page it gets the
// page's own shell, /play/<sport>/<league>/<slug>/index.html, which the deploy writes with the
// page's Open Graph tags; an address from before the league was in it (#2466),
// /play/<sport>/<slug>, has a shell of its own naming the page's path. People still get
// /index.html. A page with no shell gives the crawler a 403, which only means no preview card. Search crawlers are left out on purpose: they render the
// app's script themselves, and a page with no shell would be a 403 they cannot index.
//
// The Clutch Card page (#2507), /play/clutch-card, is a contest-type page of one segment with a
// shell of its own: a route literal, as the app's router names it.
var EVENT_PAGE = /^\/play\/[a-z0-9-]+\/[a-z0-9-]+(\/[a-z0-9-]+)?\/?$|^\/play\/clutch-card\/?$/;
var LINK_PREVIEW_CRAWLER = /facebookexternalhit|facebot|twitterbot|slackbot|whatsapp|telegrambot|discordbot|linkedinbot|skypeuripreview|pinterest|redditbot|embedly|iframely|vkshare|snapchat/i;

function handler(event) {
  var request = event.request;
  var uri = request.uri;
  if (uri.includes('.')) {
    return request;
  }
  var userAgent = request.headers['user-agent'] ? request.headers['user-agent'].value : '';
  if (EVENT_PAGE.test(uri) && LINK_PREVIEW_CRAWLER.test(userAgent)) {
    request.uri = uri.replace(/\/?$/, '/index.html');
  } else {
    request.uri = '/index.html';
  }
  return request;
}
