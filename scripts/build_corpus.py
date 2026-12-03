"""Build source documents from verified portfolio content."""

from __future__ import annotations  # Enable postponed evaluation of type annotations

import argparse  # For parsing command-line arguments
import json
import re
from pathlib import Path
from typing import Any

from pypdf import PdfReader

ROOT = Path(__file__).resolve().parents[1]
CONTENT_DIR = ROOT / "src" / "content"
OUTPUT_PATH = ROOT / "data" / "source_content.json"
LINKEDIN_EXPORT = Path("resume") / "LinkedIn_Profile.pdf"
# Personal records (transcript, diploma, WES report, certificates) keep only
# their curated summaries; these public documents are indexed in full.
FULL_TEXT_EVIDENCE_IDS = (
    "resume-pdf",
    "presentation-doe-validation",
    "presentation-medical-device",
    "presentation-ingeniero-forastero",
    "presentation-production-records",
    "presentation-process-variation",
)


def _read_json(path: Path) -> Any:
    """Read a JSON file from the content directory."""
    with path.open(encoding="utf-8") as content_file:
        return json.load(content_file)


def _slug(value: str) -> str:
    """Return a stable identifier suitable for corpus documents."""
    return re.sub(r"[^a-z0-9]+", "-", value.lower()).strip("-")


PDF_GLYPHS = re.compile("[\ue000-\uf8ff\u25aa\u25e6\u2022]")


def _pdf_text(path: Path) -> str:
    """Return the extracted text of a PDF, or an empty string when absent."""
    if not path.is_file():
        return ""
    text = " ".join(page.extract_text() or "" for page in PdfReader(path).pages)
    return PDF_GLYPHS.sub(" ", text)


def _contact_documents(content_dir: Path) -> list[dict[str, str] | None]:
    """Describe every public contact channel listed on the Contact page."""
    channels = _read_json(content_dir / "contact.json")
    lines = [
        (
            f'Email: {channel["href"].removeprefix("mailto:")}'
            if channel["href"].startswith("mailto:")
            else f'{channel["label"]}: {channel["href"]}'
        )
        for channel in channels
    ]
    text = (
        "How to contact Nicolas (Nico) Figueroa Hidalgo, get in touch, reach out, "
        "or connect with him. "
        + ". ".join(lines)
        + ". The portfolio Contact page at /contact/ lists these professional "
        "profiles and ways to connect, including a contact form."
    )
    return [_document("contact-channels", "Contact Nicolas", text, "/contact/")]


def _site_documents(content_dir: Path) -> list[dict[str, str] | None]:
    """Describe the portfolio pages and navigation."""
    pages = _read_json(content_dir / "pages.json")
    navigation = _read_json(content_dir / "navigation.json")
    documents = [
        _document(
            f'site-page-{page["slug"]}',
            f'{page["title"]} page',
            f'The {page["title"]} page of the portfolio (/{page["slug"]}/): '
            f'{page["description"]}',
            f'/{page["slug"]}/',
        )
        for page in pages
    ]
    documents.append(
        _document(
            "site-navigation",
            "Portfolio navigation",
            "The nicolas-figueroa.me portfolio site is organized into these sections: "
            + "; ".join(f'{item["label"]} at {item["href"]}' for item in navigation)
            + ".",
            "/",
        )
    )
    return documents


def _full_text_documents(
    content_dir: Path,
    evidence_by_id: dict[str, dict[str, Any]],
    linkedin_url: str,
) -> list[dict[str, str] | None]:
    """Index the full text of the public resume, presentations, and LinkedIn export."""
    documents: list[dict[str, str] | None] = []
    for evidence_id in FULL_TEXT_EVIDENCE_IDS:
        record = evidence_by_id.get(evidence_id)
        if not record:
            continue
        documents.append(
            _document(
                f"fulltext-{evidence_id}",
                f'{record["title"]} (full text)',
                _pdf_text(content_dir / record["file"]),
                f"/evidence/{evidence_id}.pdf",
            )
        )
    documents.append(
        _document(
            "fulltext-linkedin-profile",
            "LinkedIn profile (full text)",
            _pdf_text(content_dir / LINKEDIN_EXPORT),
            linkedin_url,
        )
    )
    return documents


def _external_documents(content_dir: Path) -> list[dict[str, str] | None]:
    """Describe the snapshotted public GitHub and YouTube activity."""
    snapshot_path = content_dir / "external-sources.json"
    if not snapshot_path.is_file():
        return []
    snapshot = _read_json(snapshot_path)
    github = snapshot["github"]
    youtube = snapshot["youtube"]
    repositories = " ".join(
        f'{repo["name"]} ({repo["url"]})'
        + (f', {repo["language"]}' if repo["language"] else "")
        + f', last updated {repo["updatedAt"]}'
        + (f': {repo["description"]}' if repo["description"] else "")
        + "."
        for repo in github["repositories"]
    )
    documents: list[dict[str, str] | None] = [
        _document(
            "github-profile",
            "GitHub profile and repositories",
            f'Nicolas Figueroa\'s GitHub profile is {github["profileUrl"]}. '
            f'Bio: {github["bio"]} '
            f'Public repositories: {github["publicRepos"]}. '
            f'Account created {github["createdAt"]}. Repositories: {repositories}',
            github["profileUrl"],
        ),
        _document(
            "youtube-channel",
            "Nomadant's Point of View YouTube channel",
            f"Nicolas publishes videos on his YouTube channel, Nomadant's Point of View, "
            f'at {youtube["channelUrl"]}. Videos: '
            + " ".join(
                f'"{video["title"]}" ({video["publishedAt"]}, {video["url"]}).'
                for video in youtube["videos"]
            ),
            youtube["channelUrl"],
        ),
    ]
    documents.extend(
        _document(
            f'youtube-video-{_slug(video["title"])}',
            video["title"],
            f'YouTube video by Nicolas Figueroa, published {video["publishedAt"]}: '
            f'"{video["title"]}". {video["description"]}',
            video["url"],
        )
        for video in youtube["videos"]
    )
    return documents


def _document(
    document_id: str,
    title: str,
    text: str,
    source: str,
) -> dict[str, str] | None:
    """Create a source document, excluding empty or uncited content."""
    normalized_text = " ".join(text.split())
    public_source = source.startswith("https://") or (
        source.startswith("/") and not source.startswith("//")
    )
    if not normalized_text or not public_source:
        return None
    return {
        "id": document_id,
        "title": title,
        "text": normalized_text,
        "source": source,
    }


def build_corpus(content_dir: Path = CONTENT_DIR) -> list[dict[str, str]]:
    """Collect verified profile, certification, and project content."""
    profile = _read_json(content_dir / "profile.json")
    site = _read_json(content_dir / "site.json")
    projects = _read_json(content_dir / "projects.json")
    about = _read_json(content_dir / "about.json")
    evidence = _read_json(content_dir / "evidence.json")
    documents: list[dict[str, str]] = []

    profile_documents = [
        (
            "profile-summary",
            "Professional profile",
            f'{profile["headline"]}. {profile["summary"]}',
        ),
        (
            "professional-experience",
            "Professional experience",
            " ".join(
                [
                    profile["experience"]["focus"],
                    "Industries: " + ", ".join(profile["experience"]["industries"]),
                    "Organizations: "
                    + ", ".join(profile["experience"]["organizations"]),
                    "Career history: "
                    + " ".join(
                        f'{position["title"]} at {position["organization"]}, '
                        f'{position["period"]}. {" ".join(position["highlights"])}'
                        for position in profile["experience"]["positions"]
                    ),
                ]
            ),
        ),
        (
            "technical-skills",
            "Technical skills and practices",
            " ".join(
                value for category in profile["skills"].values() for value in category
            )
            + " Spoken languages: "
            + " ".join(profile["spokenLanguages"]),
        ),
        ("learning", "Ongoing learning", profile["learning"]),
        (
            "education",
            "Education",
            " ".join(
                " — ".join(
                    part
                    for part in (
                        item["name"],
                        item["institution"],
                        item.get("period", ""),
                        item["detail"],
                    )
                    if part
                )
                for item in profile["education"]
            ),
        ),
        (
            "portfolio-introduction",
            "Portfolio introduction",
            f'{site["brandStatement"]} {site["introduction"]}',
        ),
    ]

    for document_id, title, text in profile_documents:
        source = "/" if document_id == "portfolio-introduction" else profile["source"]
        item = _document(document_id, title, text, source)
        if item:
            documents.append(item)

    about_item = _document(
        "about-narrative",
        "About Nicolas",
        " ".join(about["paragraphs"] + about["principles"]),
        "/about/",
    )
    if about_item:
        documents.append(about_item)

    for entry in about["timeline"]:
        item = _document(
            f'about-timeline-{_slug(entry["period"])}',
            entry["title"],
            f'{entry["period"]}. {entry["description"]}',
            "/about/",
        )
        if item:
            documents.append(item)

    for certification in profile["certifications"]:
        credential = (
            f' Credential: {certification["credentialUrl"]}.'
            if certification.get("credentialUrl")
            else ""
        )
        item = _document(
            f'certification-{_slug(certification["name"])}',
            certification["name"],
            " ".join(
                part
                for part in (
                    f'{certification["name"]}. Issuer: {certification["institution"]}.',
                    (
                        f'Issued / completed: {certification["issuedOn"]}.'
                        if certification.get("issuedOn")
                        else ""
                    ),
                    (
                        f'Expires: {certification["expiresOn"]}.'
                        if certification.get("expiresOn")
                        else ""
                    ),
                    certification.get("detail", ""),
                    credential,
                )
                if part
            ),
            certification.get("credentialUrl") or certification["source"],
        )
        if item:
            documents.append(item)

    for position in profile["experience"]["positions"]:
        item = _document(
            f'role-{_slug(position["organization"])}-{_slug(position["title"])}',
            f'{position["title"]} — {position["organization"]}',
            " ".join(
                [
                    position["period"],
                    position.get("location", ""),
                    *position["highlights"],
                ]
            ),
            profile["source"],
        )
        if item:
            documents.append(item)

    for education in profile["education"]:
        item = _document(
            f'education-{_slug(education["institution"])}-{_slug(education["name"])}',
            f'{education["name"]} — {education["institution"]}',
            " ".join(
                part
                for part in (
                    education.get("period", ""),
                    education.get("detail", ""),
                )
                if part
            ),
            profile["source"],
        )
        if item:
            documents.append(item)

    evidence_by_id = {item["id"]: item for item in evidence}
    for achievement in profile.get("achievements", []):
        source_id = next(iter(achievement.get("evidenceIds", [])), None)
        source_record = evidence_by_id.get(source_id)
        source = f"/evidence/{source_id}.pdf" if source_record else profile["source"]
        item = _document(
            f'achievement-{_slug(achievement["title"])}',
            achievement["title"],
            achievement["description"],
            source,
        )
        if item:
            documents.append(item)

    for record in evidence:
        item = _document(
            f'evidence-{record["id"]}',
            record["title"],
            record["knowledge"],
            f'/evidence/{record["id"]}.pdf',
        )
        if item:
            documents.append(item)

    for project in projects:
        deployments = " ".join(
            f'Production deployment ({link["label"]}): {link["url"]}.'
            for link in project.get("productionLinks", [])
        )
        text = " ".join(
            part
            for part in (
                project["description"],
                f'Technologies: {", ".join(project["technologies"])}.',
                deployments,
            )
            if part
        )
        item = _document(
            f'project-{_slug(project["name"])}',
            project["name"],
            text,
            project["source"],
        )
        if item:
            documents.append(item)

        for link in project.get("relatedLinks", []):
            item = _document(
                f'project-{_slug(project["name"])}-resource-{_slug(link["label"])}',
                link["label"],
                link["description"],
                link["url"],
            )
            if item:
                documents.append(item)

    for item in (
        *_contact_documents(content_dir),
        *_site_documents(content_dir),
        *_full_text_documents(content_dir, evidence_by_id, profile["source"]),
        *_external_documents(content_dir),
    ):
        if item:
            documents.append(item)

    return documents


def main() -> None:
    """Write the source corpus used by the chunking step."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=OUTPUT_PATH)
    args = parser.parse_args()
    documents = build_corpus()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(
        json.dumps(documents, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
        newline="\n",
    )
    print(f"Wrote {len(documents)} source documents to {args.output}")


if __name__ == "__main__":
    main()
