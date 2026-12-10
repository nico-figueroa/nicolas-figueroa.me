// Regular expression to identify identity-related tokens in the URL hash.
const identityToken =
  /^#(?:confirmation_token|recovery_token|invite_token|email_change_token|access_token)=/;

if (
  identityToken.test(window.location.hash) &&
  window.location.pathname.replace(/\/+$/, "") !== "/owner"
) {
  window.location.replace(`/owner/${window.location.hash}`);
}
