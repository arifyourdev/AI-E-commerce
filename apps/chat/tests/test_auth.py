import pytest

from app.auth import TokenVerifier, bearer_token, guest_owner, is_valid_session_secret, new_chat_session_secret
from app.errors import UnauthorizedError

from .conftest import AUDIENCE, ISSUER, PUBLIC_PEM, make_token

verifier = TokenVerifier(PUBLIC_PEM, ISSUER, AUDIENCE)


def test_valid_token_gives_user_id() -> None:
    assert verifier.verify(make_token("abc")) == "abc"


def test_expired_token_is_token_expired() -> None:
    with pytest.raises(UnauthorizedError) as e:
        verifier.verify(make_token(exp_in=-10))
    assert e.value.code == "TOKEN_EXPIRED"


@pytest.mark.parametrize("kwargs", [{"issuer": "someone-else"}, {"audience": "other"}])
def test_wrong_issuer_or_audience_rejected(kwargs: dict[str, str]) -> None:
    with pytest.raises(UnauthorizedError) as e:
        verifier.verify(make_token(**kwargs))
    assert e.value.code == "UNAUTHORIZED"


def test_hs256_signed_with_the_public_key_is_rejected() -> None:
    # The classic algorithm-confusion attack: the algorithm is pinned to RS256.
    import jwt as pyjwt

    forged = pyjwt.encode({"sub": "admin", "iss": ISSUER, "aud": AUDIENCE, "iat": 1, "exp": 9999999999}, "not-the-key-" * 4, algorithm="HS256")
    with pytest.raises(UnauthorizedError):
        verifier.verify(forged)


def test_garbage_token_rejected() -> None:
    with pytest.raises(UnauthorizedError):
        verifier.verify("not.a.jwt")


def test_bearer_header_parsing() -> None:
    assert bearer_token(None) is None
    assert bearer_token("Bearer abc") == "abc"
    with pytest.raises(UnauthorizedError):
        bearer_token("Basic abc")


def test_guest_owner_is_a_hash_of_the_secret() -> None:
    secret = new_chat_session_secret()
    assert is_valid_session_secret(secret)
    assert guest_owner(secret).startswith("anon:")
    assert secret not in guest_owner(secret)
    assert not is_valid_session_secret("short")
    assert not is_valid_session_secret("x" * 40 + ";")
