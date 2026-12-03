export function grantOwnerRole(event, env = process.env) {
  const ownerEmail = env.OWNER_IDENTITY_EMAIL?.trim().toLowerCase();
  const signupEmail = event.user.email;
  if (!ownerEmail || typeof signupEmail !== "string"
    || signupEmail.trim().toLowerCase() !== ownerEmail) return;

  const existingRoles = event.user.appMetadata?.roles;
  const roles = Array.isArray(existingRoles)
    ? existingRoles.filter((role) => typeof role === "string")
    : [];
  if (!roles.includes("owner")) roles.push("owner");

  return {
    user: {
      ...event.user,
      appMetadata: {
        ...event.user.appMetadata,
        roles,
      },
    },
  };
}

export default {
  userSignup: grantOwnerRole,
};
