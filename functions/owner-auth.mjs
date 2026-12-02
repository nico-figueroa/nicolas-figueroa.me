import ownerAuthHandler from "../src/server/owner-auth.mjs";
export { handleOwnerAuth } from "../src/server/owner-auth.mjs";

export default function handler(request, context) {
  return ownerAuthHandler(request, context);
}
