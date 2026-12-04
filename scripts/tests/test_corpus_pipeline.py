"""Tests for corpus creation, chunking, and embedding preparation."""

from __future__ import annotations

import io
import json
import os
import urllib.error
from unittest.mock import patch

import pytest

from scripts.build_corpus import CONTENT_DIR, build_corpus
from scripts.chunk_content import chunk_documents, chunk_text
from scripts.fetch_external_sources import parse_youtube_feed
from scripts.generate_embeddings import generate, request_embeddings


def test_corpus_contains_sourced_profile_and_project_content() -> None:
    """Only content with explicit HTTPS citations enters the corpus."""
    documents = build_corpus(CONTENT_DIR)
    by_id = {document["id"]: document for document in documents}

    assert "profile-summary" in by_id
    assert "project-ai-trip-planner" in by_id
    assert "project-intakewise" in by_id
    assert "professional-experience" in by_id
    assert "role-philips-safety-quality-and-regulatory-leader" in by_id
    assert "https://intakewise.onrender.com" in by_id["project-intakewise"]["text"]
    assert (
        "https://www.linkedin.com/in/nicolas-figueroa-hidalgo"
        in by_id["professional-experience"]["source"]
    )
    assert (
        "https://www.linkedin.com/in/nicolas-figueroa-hidalgo"
        in by_id["profile-summary"]["source"]
    )
    assert all(
        document["source"].startswith(("https://", "/")) for document in documents
    )
    assert "evidence-wes-report" in by_id
    assert by_id["evidence-wes-report"]["source"] == "/evidence/wes-report.pdf"
    assert "evidence-presentation-process-variation" in by_id
    assert by_id["about-timeline-2000-2003"]["source"] == "/about/"
    assert "Linux servers" in by_id["about-timeline-2000-2003"]["text"]


def test_corpus_indexes_contact_site_full_text_and_external_sources() -> None:
    """Basic visitor questions such as how to reach Nico are answerable."""
    by_id = {document["id"]: document for document in build_corpus(CONTENT_DIR)}

    contact = by_id["contact-channels"]
    assert contact["source"] == "/contact/"
    assert "nico.figueroa.hidalgo@outlook.com" in contact["text"]
    assert "https://www.linkedin.com/in/nicolas-figueroa-hidalgo" in contact["text"]
    assert by_id["site-page-the-guide"]["source"] == "/the-guide/"
    assert "/check-fit/" in by_id["site-navigation"]["text"]
    assert by_id["fulltext-resume-pdf"]["source"] == "/evidence/resume-pdf.pdf"
    assert len(by_id["fulltext-presentation-process-variation"]["text"].split()) > 1000
    assert "\uf0a7" not in by_id["fulltext-presentation-ingeniero-forastero"]["text"]
    assert by_id["fulltext-linkedin-profile"]["source"].startswith(
        "https://www.linkedin.com/in/"
    )
    assert "fulltext-uw-transcript" not in by_id
    assert by_id["github-profile"]["source"] == "https://github.com/nico-figueroa"
    assert "Trip_Planner_AI_Agent" in by_id["github-profile"]["text"]
    assert "AI Doesn't Have a Trust Problem" in by_id["youtube-channel"]["text"]
    assert by_id["youtube-video-cybersecurity-is-just-common-sense"][
        "source"
    ].startswith("https://www.youtube.com/watch?v=")


def test_youtube_feed_parser_reads_titles_links_and_descriptions() -> None:
    """The snapshot script extracts public video metadata from the Atom feed."""
    feed = b"""<feed xmlns="http://www.w3.org/2005/Atom"
      xmlns:media="http://search.yahoo.com/mrss/">
      <entry><title>Video</title><link rel="alternate" href="https://www.youtube.com/watch?v=abc"/>
      <published>2026-11-11T00:00:00+00:00</published>
      <media:group><media:description> About it </media:description></media:group>
      </entry></feed>"""

    assert parse_youtube_feed(feed) == [
        {
            "title": "Video",
            "url": "https://www.youtube.com/watch?v=abc",
            "publishedAt": "2026-11-11",
            "description": "About it",
        }
    ]


def test_chunk_text_overlaps_without_losing_words() -> None:
    """Overlapping chunks preserve text coverage in order."""
    chunks = chunk_text("one two three four five six", size=4, overlap=1)

    assert chunks == ["one two three four", "four five six"]
    assert chunk_text("", size=4, overlap=1) == []


def test_corpus_preserves_positioning_and_credential_scope() -> None:
    """Public retrieval keeps the merged approach and sourced credential context."""
    by_id = {document["id"]: document for document in build_corpus(CONTENT_DIR)}
    badge = by_id["certification-microsoft-pro-badge-github-copilot-proficient"]

    assert "Business Systems Thinker" in by_id["profile-summary"]["text"]
    assert "simplifying processes" in by_id["about-narrative"]["text"]
    assert "tools they already own" in by_id["about-narrative"]["text"]
    assert by_id["portfolio-introduction"]["source"] == "/"
    assert "Issuer: Microsoft." in badge["text"]
    assert "Issued / completed: 2026-11-16." in badge["text"]
    assert "Expires: 2027-05-16." in badge["text"]
    assert "not an exam-based Microsoft certification" in badge["text"]
    assert badge["source"].startswith("https://www.credly.com/badges/")
    assert "Issued / completed:" not in by_id["certification-itil-v3-training"]["text"]
    assert "Agile" in by_id["evidence-resume-pdf"]["text"]
    assert "AWS and Azure fundamentals" in by_id["evidence-resume-pdf"]["text"]


def test_chunk_text_rejects_invalid_overlap() -> None:
    """Chunk configuration must always make forward progress."""
    try:
        chunk_text("text", size=4, overlap=4)
    except ValueError as error:
        assert "overlap" in str(error)
    else:
        raise AssertionError("Invalid overlap was accepted")


def test_chunk_documents_preserves_source_metadata() -> None:
    """Every chunk keeps a stable source-citation record."""
    documents = [
        {
            "id": "sample",
            "title": "Sample",
            "text": "one two three four five",
            "source": "https://example.test/source",
        }
    ]

    corpus, metadata = chunk_documents(documents, size=3, overlap=1)

    assert [item["id"] for item in corpus] == ["sample-000", "sample-001"]
    assert all(item["source"] == documents[0]["source"] for item in metadata)


def test_generate_batches_and_keeps_embedding_ids() -> None:
    """Embedding generation maps each returned vector to its corpus id."""
    corpus = [
        {"id": "one", "text": "first"},
        {"id": "two", "text": "second"},
    ]
    with patch(
        "scripts.generate_embeddings.request_embeddings",
        return_value=[[1.0, 0.0], [0.0, 1.0]],
    ):
        result = generate(corpus, "test-key-not-used-for-network", "test-model")

    assert result["model"] == "test-model"
    assert result["embeddings"] == [
        {"id": "one", "vector": [1.0, 0.0]},
        {"id": "two", "vector": [0.0, 1.0]},
    ]


@pytest.mark.parametrize(
    "flags",
    [
        {},
        {"OPENAI_FREE_CREDITS_ONLY": "true"},
        {"OPENAI_CALLS_ENABLED": "true"},
        {"OPENAI_PROVIDER_USD_50_MONTHLY_LIMIT_CONFIRMED": "true"},
        {
            "OPENAI_CALLS_ENABLED": "true",
            "OPENAI_PROVIDER_USD_50_MONTHLY_LIMIT_CONFIRMED": "TRUE",
        },
    ],
)
def test_embedding_request_fails_closed_without_both_flags(
    flags: dict[str, str],
) -> None:
    with (
        patch.dict(os.environ, flags, clear=True),
        patch("scripts.generate_embeddings.urllib.request.urlopen") as urlopen,
    ):
        with pytest.raises(RuntimeError, match="provider spending limit"):
            request_embeddings(["synthetic text"], "test-key-not-used", "test-model")
        urlopen.assert_not_called()


def test_embedding_request_uses_operator_opt_in_with_mocked_provider() -> None:
    flags = {
        "OPENAI_CALLS_ENABLED": "true",
        "OPENAI_PROVIDER_USD_50_MONTHLY_LIMIT_CONFIRMED": "true",
    }
    response = io.BytesIO(
        json.dumps({"data": [{"index": 0, "embedding": [1.0]}]}).encode()
    )
    with (
        patch.dict(os.environ, flags, clear=True),
        patch(
            "scripts.generate_embeddings.urllib.request.urlopen", return_value=response
        ) as urlopen,
    ):
        assert request_embeddings(["synthetic"], "test-key-not-used", "test-model") == [
            [1.0]
        ]
        assert urlopen.call_count == 1
        request = urlopen.call_args.args[0]
        assert json.loads(request.data)["input"] == ["synthetic"]


@pytest.mark.parametrize("status", [402, 429])
def test_embedding_batches_stop_on_provider_credit_or_rate_error(status: int) -> None:
    flags = {
        "OPENAI_CALLS_ENABLED": "true",
        "OPENAI_PROVIDER_USD_50_MONTHLY_LIMIT_CONFIRMED": "true",
    }
    corpus = [{"id": str(index), "text": "synthetic"} for index in range(65)]
    failure = urllib.error.HTTPError(
        "https://example.invalid", status, "test", {}, None
    )
    with (
        patch.dict(os.environ, flags, clear=True),
        patch(
            "scripts.generate_embeddings.urllib.request.urlopen", side_effect=failure
        ) as urlopen,
    ):
        with pytest.raises(RuntimeError, match=f"HTTP {status}"):
            generate(corpus, "test-key-not-used", "test-model")
        assert urlopen.call_count == 1
    failure.close()
