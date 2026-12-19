"""Desktop OAuth for the optional Picker integration."""
from pathlib import Path
from tempfile import NamedTemporaryFile

from google.auth.exceptions import RefreshError
from google.auth.transport.requests import Request
from google.oauth2.credentials import Credentials
from google_auth_oauthlib.flow import InstalledAppFlow

SCOPES = ["https://www.googleapis.com/auth/photospicker.mediaitems.readonly"]


def authenticate(*, allow_login):
    cache = Path("token.json")
    session = None
    if cache.is_file():
        session = Credentials.from_authorized_user_file(str(cache), scopes=SCOPES)
        if session.valid:
            return session
        if session.refresh_token:
            try:
                session.refresh(Request())
            except RefreshError as error:
                if not allow_login or "invalid_grant" not in str(error):
                    raise
                session = None

    if not session or not session.valid:
        if not allow_login:
            raise RefreshError("Restart the Picker to sign in.")
        flow = InstalledAppFlow.from_client_secrets_file("credentials.json", scopes=SCOPES)
        if flow.client_type != "installed":
            raise ValueError("Use a Desktop OAuth client for Google Photos.")
        session = flow.run_local_server(port=0, host="127.0.0.1", prompt="consent",
                                        authorization_prompt_message=None, timeout_seconds=180)

    with NamedTemporaryFile(mode="w", dir=cache.parent, delete=False) as stream:
        stream.write(session.to_json())
    Path(stream.name).replace(cache)
    return session
