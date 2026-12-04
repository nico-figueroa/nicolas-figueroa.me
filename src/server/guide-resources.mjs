const RESOURCE_LINKS = Object.freeze([
  { title: "Resume", url: "/resume/" },
  { title: "Projects", url: "/projects/" },
  { title: "Experience", url: "/experience/" },
]);

export function guideRetrievalUnavailableResponse() {
  return {
    answer:
      "The Guide's portfolio retrieval is temporarily unavailable. Browse these portfolio resources or try again later.",
    supportingEvidence: [],
    citations: RESOURCE_LINKS,
    sources: RESOURCE_LINKS,
    suggestedQuestions: [],
    searchMode: "netlify-postgres-unavailable",
    aiStatus: "unavailable",
    notice: "No local retrieval fallback was used. Please try again later.",
  };
}

export function guideResourceLinks() {
  return RESOURCE_LINKS.map((resource) => ({ ...resource }));
}
