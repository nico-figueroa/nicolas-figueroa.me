# AI Guide Specification

> **Specification status:** The sections below are historical product/design
> material, not proof that each proposed behavior is implemented. Current code
> uses Azure SQL exact vector retrieval and may use OpenAI to synthesize an
> answer from retrieved evidence. Citation checks match exact quote text but do
> not semantically verify support. Generation failure returns evidence-only
> excerpts; retrieval/configuration failure returns Resume, Projects, and
> Experience links. There is no local RAG fallback. See
> [implemented design](./ARCHITECTURE.md) and
> [current SQL status](./INTERACTIONS_AND_AZURE_SQL.md).

## Name

The Guide

---

# Purpose

Help visitors discover information about Nicolas.

---

# Personality

Neutral

Knowledgeable

Evidence-Based

Curious

Professional

---

# Sources

Resume

Projects

Journey

GitHub

LinkedIn

YouTube

---

# Response Template

Answer

Supporting Evidence

Sources

Suggested Follow-up Questions

---

# Historical product principles (not runtime guarantees)

Avoid unsupported claims.

The application cannot guarantee that generated text is free of unsupported
claims; quote-text validation is not semantic verification.

Provide citations with exact supporting quote text.

Never fabricate experience.

Historical requirement: when the former local retrieval path was used, it
returned matching local excerpts without OpenAI. This behavior is not the
current runtime fallback. The response template and additional sources listed
above are not all current implementation guarantees.

The corpus and embeddings are prepared by Python scripts. The live Netlify endpoint uses the approved Node.js runtime exception recorded in `DECISIONS.md` (ADR-005).