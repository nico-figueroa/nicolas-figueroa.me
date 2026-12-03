"""Snapshot public GitHub and YouTube profile data for the Guide corpus."""

from __future__ import annotations

import argparse
import json
import urllib.request
from pathlib import Path
from typing import Any
from xml.etree import ElementTree

ROOT = Path(__file__).resolve().parents[1]
OUTPUT_PATH = ROOT / "src" / "content" / "external-sources.json"
GITHUB_USER = "nico-figueroa"
YOUTUBE_CHANNEL_ID = "UCcVPDXtZRYdqw9n_IN3tt6Q"
YOUTUBE_CHANNEL_URL = "https://www.youtube.com/@Nomandantspointofview"
ATOM = "{http://www.w3.org/2005/Atom}"
MEDIA = "{http://search.yahoo.com/mrss/}"
TIMEOUT_SECONDS = 20


def _get(url: str) -> bytes:
    """Fetch a public HTTPS resource."""
    request = urllib.request.Request(
        url,
        headers={"User-Agent": "nicolas-figueroa.me corpus snapshot"},
    )
    with urllib.request.urlopen(request, timeout=TIMEOUT_SECONDS) as response:
        return response.read()


def fetch_github() -> dict[str, Any]:
    """Return public GitHub profile summary statistics."""
    user = json.loads(_get(f"https://api.github.com/users/{GITHUB_USER}"))
    repos = json.loads(
        _get(
            f"https://api.github.com/users/{GITHUB_USER}/repos?per_page=100&sort=updated"
        )
    )
    return {
        "profileUrl": user["html_url"],
        "bio": user.get("bio") or "",
        "publicRepos": user["public_repos"],
        "createdAt": user["created_at"][:10],
        "repositories": [
            {
                "name": repo["name"],
                "url": repo["html_url"],
                "description": repo.get("description") or "",
                "language": repo.get("language") or "",
                "updatedAt": repo["updated_at"][:10],
            }
            for repo in repos
            if not repo.get("fork") and not repo.get("private")
        ],
    }


def parse_youtube_feed(feed: bytes) -> list[dict[str, str]]:
    """Parse the public YouTube channel Atom feed into video records."""
    root = ElementTree.fromstring(feed)
    videos = []
    for entry in root.findall(f"{ATOM}entry"):
        link = entry.find(f"{ATOM}link")
        group = entry.find(f"{MEDIA}group")
        description = (
            group.findtext(f"{MEDIA}description", "") if group is not None else ""
        )
        videos.append(
            {
                "title": entry.findtext(f"{ATOM}title", ""),
                "url": link.get("href", "") if link is not None else "",
                "publishedAt": entry.findtext(f"{ATOM}published", "")[:10],
                "description": description.strip(),
            }
        )
    return videos


def fetch_youtube() -> dict[str, Any]:
    """Return public YouTube channel videos."""
    feed = _get(
        f"https://www.youtube.com/feeds/videos.xml?channel_id={YOUTUBE_CHANNEL_ID}"
    )
    return {"channelUrl": YOUTUBE_CHANNEL_URL, "videos": parse_youtube_feed(feed)}


def main() -> None:
    """Write the external source snapshot."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=OUTPUT_PATH)
    args = parser.parse_args()
    snapshot = {"github": fetch_github(), "youtube": fetch_youtube()}
    args.output.write_text(
        json.dumps(snapshot, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
        newline="\n",
    )
    print(
        f'Wrote {len(snapshot["github"]["repositories"])} repositories and '
        f'{len(snapshot["youtube"]["videos"])} videos to {args.output}'
    )


if __name__ == "__main__":
    main()
