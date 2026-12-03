import { getUser } from "@netlify/identity";

export const OWNER_ROLE = "owner";

export async function getOwnerIdentity(resolveUser = getUser) {
  const user = await resolveUser();
  if (!user) return { authenticated: false, user: null };
  if (!Array.isArray(user.roles) || !user.roles.includes(OWNER_ROLE)) {
    return { authenticated: true, user: null };
  }
  return { authenticated: true, user };
}
