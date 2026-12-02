"""Generate an owner password hash on a private interactive terminal."""

import base64
import getpass
import hashlib
import hmac
import secrets
import sys
import warnings


def password_hash(password: str, salt: bytes | None = None) -> str:
    """Produce the scrypt format accepted by owner authentication."""
    if not isinstance(password, str) or not 1 <= len(password) <= 256:
        raise ValueError("Password must contain 1 to 256 characters.")
    salt = salt if salt is not None else secrets.token_bytes(16)
    if len(salt) < 16:
        raise ValueError("Salt must contain at least 16 bytes.")
    derived = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt,
        n=32768,
        r=8,
        p=1,
        maxmem=64 * 1024 * 1024,
        dklen=32,
    )

    def encode(value: bytes) -> str:
        return base64.urlsafe_b64encode(value).rstrip(b"=").decode("ascii")

    return f"scrypt${encode(salt)}${encode(derived)}"


def main() -> int:
    if len(sys.argv) != 1 or not sys.stdin.isatty() or not sys.stdout.isatty():
        print(
            "Use a private interactive terminal without arguments or redirection.",
            file=sys.stderr,
        )
        return 1
    print("Use a private terminal. The resulting hash must be stored as a secret.")
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", getpass.GetPassWarning)
            first = getpass.getpass("Owner password: ")
            second = getpass.getpass("Repeat password: ")
        if not hmac.compare_digest(first.encode("utf-8"), second.encode("utf-8")):
            print("Passwords did not match.", file=sys.stderr)
            return 1
        result = password_hash(first)
    except (ValueError, EOFError, KeyboardInterrupt, getpass.GetPassWarning):
        print("\nHash generation cancelled or invalid.", file=sys.stderr)
        return 1
    print("Set OWNER_PASSWORD_HASH securely to this value; do not share or commit it:")
    print(result)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
