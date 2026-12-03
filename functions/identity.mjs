function grantOwnerRole(event) {
  return {
    user: {
      ...event.user,
      appMetadata: {
        ...event.user.appMetadata,
        roles: ["owner"],
      },
    },
  };
}

export default {
  userSignup: grantOwnerRole,
  userLogin: grantOwnerRole,
};
