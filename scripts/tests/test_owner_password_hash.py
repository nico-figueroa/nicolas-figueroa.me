"""Synthetic tests for the owner password-hash bootstrap."""

import base64
import hashlib

import pytest

from scripts.owner_password_hash import main, password_hash


def test_hash_matches_owner_scrypt_format() -> None:
    password = "synthetic-password-for-test"
    salt = b"synthetic-salt!!"
    scheme, encoded_salt, encoded_hash = password_hash(password, salt).split("$")
    assert scheme == "scrypt"
    assert base64.urlsafe_b64decode(encoded_salt + "==") == salt
    expected = hashlib.scrypt(
        password.encode(),
        salt=salt,
        n=32768,
        r=8,
        p=1,
        maxmem=64 * 1024 * 1024,
        dklen=32,
    )
    assert base64.urlsafe_b64decode(encoded_hash + "=") == expected


def test_rejects_bad_password_and_salt() -> None:
    with pytest.raises(ValueError):
        password_hash("")
    with pytest.raises(ValueError):
        password_hash("synthetic", b"short")


def test_refuses_noninteractive_use(monkeypatch, capsys) -> None:
    monkeypatch.setattr("sys.argv", ["owner_password_hash.py"])
    monkeypatch.setattr("sys.stdin.isatty", lambda: False)
    assert main() == 1
    assert "private interactive terminal" in capsys.readouterr().err
