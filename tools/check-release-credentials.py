"""Scan an unpacked release without logging credential values."""
import os
import re
import sys
from pathlib import Path

TOKEN = re.compile(rb"(?<![A-Za-z0-9])(?:sk-(?:subs-|proj-|or-v1-|ant-api03-)?[A-Za-z0-9_-]{30,}|AIza[A-Za-z0-9_-]{35})(?![A-Za-z0-9_-])")
ASSIGNMENT = re.compile(rb"""(?i)["']?(?:api[_-]?key|access[_-]?token)["']?\s*[:=]\s*["']([A-Za-z0-9_./+=-]{24,})["']""")
SENSITIVE_NAMES = {".env", ".env.local", ".env.production", ".npmrc", "credentials.json"}

def check(path):
    if path.name.lower() in SENSITIVE_NAMES:
        return True
    tail = b""
    with path.open("rb") as stream:
        while chunk := stream.read(1024 * 1024):
            block = tail + chunk
            # UTF-16 literals can occur in Windows and Apple binaries.
            for data in (block, block.replace(b"\0", b"")):
                if b"sk-" in data or b"AIza" in data:
                    if TOKEN.search(data):
                        return True
                if b"key" in data.lower() or b"token" in data.lower():
                    if ASSIGNMENT.search(data):
                        return True
            tail = block[-512:]
    return False

if __name__ == "__main__":
    root = Path(sys.argv[1])
    if not root.is_dir():
        sys.exit("Missing unpacked release directory")
    def fail(error):
        raise error
    matches = []
    for directory, _, names in os.walk(root, onerror=fail):
        for name in names:
            path = Path(directory, name)
            if not path.is_symlink() and path.is_file() and check(path):
                matches.append(str(path.relative_to(root)))
    if matches:
        sys.exit("Review possible bundled credentials in:\n" + "\n".join(matches))
    print("Release credential scan passed:", root.name)
