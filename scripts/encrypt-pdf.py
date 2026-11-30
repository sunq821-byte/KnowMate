"""Encrypt a fixture PDF with the PDF Standard Security Handler (RC4-128).

Usage: python scripts/encrypt-pdf.py <src.pdf> <dst.pdf> <password>
Requires: pip install pypdf
The password is a public fixture value, not a secret.
"""

import sys

from pypdf import PdfReader, PdfWriter


def main() -> None:
    if len(sys.argv) != 4:
        print("usage: encrypt-pdf.py <src.pdf> <dst.pdf> <password>", file=sys.stderr)
        sys.exit(2)
    src, dst, password = sys.argv[1:4]
    writer = PdfWriter(clone_from=PdfReader(src))
    writer.encrypt(user_password=password, owner_password=password, algorithm="RC4-128")
    with open(dst, "wb") as fh:
        writer.write(fh)


if __name__ == "__main__":
    main()
