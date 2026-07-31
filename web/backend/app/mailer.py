"""Gmail SMTP sender for 2FA codes. Creds come from DB settings (SMTP_USER /
SMTP_APP_PASSWORD / optional SMTP_FROM). If unconfigured, the caller falls back to
dev mode (surfaces the code in the response so 2FA is testable without email)."""
import smtplib
import ssl
from email.message import EmailMessage
from .config import get_setting


def is_configured() -> bool:
    return bool(get_setting("SMTP_USER") and get_setting("SMTP_APP_PASSWORD"))


def send_code(to_email: str, code: str) -> None:
    """Send the code via Gmail SMTP. Raises on failure. Assumes is_configured()."""
    user = get_setting("SMTP_USER")
    pw = (get_setting("SMTP_APP_PASSWORD") or "").replace(" ", "")   # Gmail shows app pwds with spaces
    sender = get_setting("SMTP_FROM") or user

    msg = EmailMessage()
    msg["Subject"] = "Your TaxLens sign-in code"
    msg["From"] = sender
    msg["To"] = to_email
    msg.set_content(
        f"Your TaxLens verification code is: {code}\n\n"
        "It expires in 10 minutes and can be used once. "
        "If you didn't try to sign in, you can ignore this email."
    )
    ctx = ssl.create_default_context()
    with smtplib.SMTP_SSL("smtp.gmail.com", 465, context=ctx, timeout=15) as s:
        s.login(user, pw)
        s.send_message(msg)
