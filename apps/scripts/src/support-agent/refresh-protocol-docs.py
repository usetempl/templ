"""Refresh the Crypto Help Desk's reviewed documentation from DeFiLlama's TVL list."""
import argparse
import concurrent.futures
import ipaddress
import json
import math
import re
import socket
import subprocess
import sys
import tempfile
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urljoin, urlsplit

ROOT = Path(__file__).resolve().parents[4]
REGISTRY = Path(__file__).with_name("crypto-protocol-docs-reviewed.json")
CATALOG = ROOT / "packages/chat/src/crypto-protocol-docs.json"
FEED = "https://api.llama.fi/protocols"
MIN_TVL = 100_000_000


class PageTitle(HTMLParser):
    def __init__(self):
        super().__init__()
        self.head = self.title = False
        self.parts = []

    def handle_starttag(self, tag, attrs):
        if tag == "head":
            self.head = True
        if tag == "title" and self.head:
            self.title = True

    def handle_endtag(self, tag):
        if tag == "head":
            self.head = False
        if tag == "title":
            self.title = False

    def handle_data(self, data):
        if self.title:
            self.parts.append(data)


class DocsLinks(HTMLParser):
    def __init__(self):
        super().__init__()
        self.href = ""
        self.label = []
        self.links = []

    def handle_starttag(self, tag, attrs):
        if tag == "a":
            link = dict(attrs)
            self.href = link.get("href") or ""
            self.label = [link.get("aria-label") or ""]

    def handle_data(self, data):
        if self.href:
            self.label.append(data)

    def handle_endtag(self, tag):
        if tag == "a" and self.href:
            if re.search(r"\b(docs|documentation|guides|help center|knowledge base|wiki)\b",
                         " ".join(self.label), re.I):
                self.links.append(self.href)
            self.href = ""


def suggested_pages(home):
    try:
        mt, body = get(home, 1_048_576)
        if mt not in ("text/html", "application/xhtml+xml"):
            return []
        parser = DocsLinks()
        parser.feed(body.decode("utf-8", errors="replace"))
        candidates = set()
        for href in parser.links:
            try:
                url = urljoin(home, href)
                url_host(url)
                candidates.add(url)
            except ValueError:
                continue
        return sorted(candidates)[:8]
    except (OSError, ValueError, subprocess.SubprocessError):
        return []


def url_host(url):
    u = urlsplit(url)
    if len(url) > 2048 or (u.scheme != "https" or not u.hostname or "." not in u.hostname or
            u.netloc != u.hostname or not re.fullmatch(r"[a-z0-9.-]+", u.hostname) or
            u.query or u.fragment or not url.isascii() or re.search(r"[\s<>\\()\[\]]", url)):
        raise ValueError("Expected an exact, public HTTPS URL: " + str(url))
    return u.hostname


def get(url, max_bytes):
    host = url_host(url)
    answers = socket.getaddrinfo(host, 443, socket.AF_INET, socket.SOCK_STREAM)
    ips = [answer[4][0] for answer in answers]
    if not ips or not all(ipaddress.ip_address(ip).is_global for ip in ips):
        raise ValueError("DNS did not return public addresses")
    with tempfile.TemporaryFile() as body:
        result = subprocess.run(
            ["curl", "-q", "--silent", "--show-error", "--noproxy", "*", "--proto", "=https",
             "--resolve", f"{host}:443:{ips[0]}", "--max-time", "15",
             "--max-filesize", str(max_bytes),
             "--write-out", "%{stderr}%{http_code} %{content_type}", url],
            stdout=body, stderr=subprocess.PIPE, timeout=20, check=False,
        )
        meta = result.stderr.decode(errors="replace").strip().split(maxsplit=1)
        if result.returncode or len(meta) != 2 or meta[0] != "200":
            raise ValueError("Page unavailable or redirected")
        body.seek(0)
        content = body.read(max_bytes + 1)
        if len(content) > max_bytes:
            raise ValueError("Response too large")
        return meta[1].split(";")[0].lower(), content


def verify_page(source):
    try:
        content_type, body = get(source["url"], 1_048_576)
        if content_type not in ("text/html", "application/xhtml+xml"):
            return "content type changed"
        title = PageTitle()
        title.feed(body.decode("utf-8", errors="replace"))
        if " ".join("".join(title.parts).split()) != source["title"]:
            return "page title changed"
    except (OSError, ValueError, subprocess.SubprocessError):
        return "page unavailable or redirected"
    return None


def listings(feed):
    if not isinstance(feed, list) or not feed:
        raise ValueError("Missing protocol list")
    seen = set()
    eligible = {}
    for item in feed:
        key, slug, tvl = item["id"], item["slug"], item["tvl"]
        if not isinstance(key, str) or key in seen or not isinstance(slug, str) or not slug:
            raise ValueError("Invalid or duplicate protocol listing")
        seen.add(key)
        if tvl is None:
            continue
        if type(tvl) not in (float, int) or not math.isfinite(tvl):
            raise ValueError("Invalid USD TVL")
        if tvl > MIN_TVL and not item.get("deadFrom"):
            eligible[key] = item
    return eligible


def build(feed, reviewed, check_pages):
    eligible = listings(feed)
    checked_ids, urls, aliases = set(), set(), set()
    pending = {key: "docs need review" for key in eligible}
    selected = []
    scopes = []
    for source in reviewed:
        url_host(source["url"])
        url_host(source["proof"])
        if not source["title"].strip() or source["url"] in urls:
            raise ValueError("Missing title or duplicate reviewed URL")
        urls.add(source["url"])
        names = [source["name"], *source.get("aliases", [])]
        if any(not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9 &.'+-]{1,64}", name)
               or name.lower() in aliases for name in names):
            raise ValueError("Duplicate or invalid protocol name: " + source["name"])
        aliases.update(name.lower() for name in names)
        matches = []
        for key, slug, host in source["listings"]:
            if key in checked_ids or not host or "/" in host:
                raise ValueError("Duplicate listing or invalid host: " + key)
            checked_ids.add(key)
            item = eligible.get(key)
            if item is None:
                continue
            try:
                u = urlsplit(item["url"])
                same_identity = (item["slug"] == slug and u.scheme == "https" and u.netloc == host)
            except (TypeError, ValueError):
                same_identity = False
            if same_identity:
                matches.append(key)
            else:
                pending[key] = "listed website or slug changed"
        if matches:
            scopes.append((source, matches))
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        for (source, keys), problem in zip(scopes, pool.map(check_pages, (s for s, _ in scopes))):
            if problem:
                pending.update(dict.fromkeys(keys, problem))
            else:
                selected.append({k: source[k] for k in ("name", "aliases", "url") if k in source})
                for key in keys:
                    del pending[key]
    held = sorted(({"slug": eligible[key]["slug"], "reason": reason} for key, reason in pending.items()),
                  key=lambda row: row["slug"])
    report = {"source": FEED, "tvlAboveUsd": MIN_TVL, "eligibleListings": len(eligible),
              "coveredListings": len(eligible) - len(held), "documentationPages": len(selected),
              "held": held}
    return sorted(selected, key=lambda row: row["name"].lower()), report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--discover", action="store_true", help="list possible docs from the unreviewed projects’ homepages")
    parser.add_argument("--write", action="store_true", help="write the verified catalog for review")
    parser.add_argument("--report", type=Path, help="save the full list of held protocols and changes")
    options = parser.parse_args()
    media, body = get(FEED, 100_000_000)
    if media != "application/json":
        raise ValueError("Protocol list is not JSON")
    reviewed = json.loads(REGISTRY.read_text())
    feed = json.loads(body)
    catalog, report = build(feed, reviewed, verify_page)
    if options.discover:
        homes = {}
        by_slug = {item["slug"]: item for item in listings(feed).values()}
        for held in report["held"]:
            try:
                listed = urlsplit(by_slug[held["slug"]]["url"])
                home = listed.scheme + "://" + listed.netloc + "/"
                url_host(home)
                homes[held["slug"]] = home
            except (KeyError, TypeError, ValueError):
                continue
        distinct = sorted(set(homes.values()))
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            suggestions = dict(zip(distinct, pool.map(suggested_pages, distinct)))
        for held in report["held"]:
            if home := homes.get(held["slug"]):
                held["listedHomepage"] = home
                held["unreviewedCandidates"] = suggestions[home]
    old = {r["url"] for r in json.loads(CATALOG.read_text())}
    new = {r["url"] for r in catalog}
    report.update(added=sorted(new - old), removed=sorted(old - new))
    if options.report:
        options.report.write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report, indent=2))
    if options.write:
        if not new:
            raise ValueError("No verified pages. Kept the existing catalog.")
        with tempfile.NamedTemporaryFile(mode="w", dir=CATALOG.parent, delete=False) as f:
            f.write(json.dumps(catalog, indent=2) + "\n")
        Path(f.name).replace(CATALOG)


if __name__ == "__main__":
    try:
        main()
    except (KeyError, OSError, ValueError, subprocess.SubprocessError) as error:
        sys.exit(str(error))
