import { getUser } from "@netlify/identity";

export const OWNER_ROLE = "owner";

export async function getOwnerIdentity(
  resolveUser = getUser,
  env = process.env,
) {
  const user = await resolveUser();
  if (!user) return { authenticated: false, user: null };
  const configuredOwnerEmail = env.OWNER_IDENTITY_EMAIL?.trim().toLowerCase();
  const isConfiguredOwner = Boolean(
    configuredOwnerEmail
    && typeof user.email === "string"
    && user.email.trim().toLowerCase() === configuredOwnerEmail,
  );
  if ((!Array.isArray(user.roles) || !user.roles.includes(OWNER_ROLE)) && !isConfiguredOwner) {
    return { authenticated: true, user: null };
  }
  return { authenticated: true, user };
}
