"""Outgoing email over SMTP, or over Brevo's HTTPS API when BREVO_API_KEY is set.

Off unless SMTP_HOST or BREVO_API_KEY is set (attempts are then logged as "skipped"). To send,
set SMTP_* to an email provider, or BREVO_API_KEY where SMTP ports are blocked (Render free plan). Clerk's own emails (verification codes) are sent by Clerk, not here.

Every attempt is written to `email_deliveries` (to, template, subject, result) so admins
can see the delivery status in Users -> troubleshooting. The email body, passwords and
tokens are never stored. Sending never breaks the action that triggered it: a failure is
logged and reported, and the admin's change is already saved.
"""
import asyncio
import logging
import re
import smtplib
import ssl
from email.message import EmailMessage
from email.utils import formatdate, make_msgid, parseaddr

import httpx
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings

log = logging.getLogger("xy.email")
BREVO_API_URL = "https://api.brevo.com/v3/smtp/email"
EMAIL_RE = re.compile(r"^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$")


def masked(address: str) -> str:
    """For server logs: "ravi@vaigai.in" -> "r***@vaigai.in" (the full address is in email_deliveries)."""
    local, _, domain = (address or "").partition("@")
    return f"{local[:1]}***@{domain}" if domain else "***"


def one_line(value: str | None, limit: int = 200) -> str:
    """Header-safe text: no line breaks (prevents header injection), bounded length."""
    return re.sub(r"[\r\n\t]+", " ", value or "").strip()[:limit]


class Mailer:
    def __init__(self, settings: Settings, db: AsyncSession | None = None):
        self.settings = settings
        self.db = db

    @property
    def enabled(self) -> bool:
        return bool(self.settings.smtp_host or self.settings.brevo_api_key)

    def _placeholder_sender(self) -> bool:
        """Production with the example sender (…@xyfactory.local) left in EMAIL_FROM."""
        domain = parseaddr(self.settings.email_from)[1].rpartition("@")[2].lower()
        return self.settings.environment == "production" and (not domain or domain.endswith(".local"))

    def _reply_to(self) -> str | None:
        value = one_line(self.settings.email_reply_to, 320)
        return value if value and EMAIL_RE.match(parseaddr(value)[1] or "") else None

    def _build(self, to: str, subject: str, text_body: str, html_body: str | None) -> EmailMessage:
        msg = EmailMessage()
        msg["From"] = self.settings.email_from
        msg["To"] = to
        if self._reply_to():
            msg["Reply-To"] = self._reply_to()
        msg["Subject"] = one_line(subject)
        msg["Date"] = formatdate(localtime=False)
        domain = parseaddr(self.settings.email_from)[1].split("@")[-1] or "xyfactory.local"
        msg["Message-ID"] = make_msgid(domain=domain)
        msg.set_content(text_body)
        if html_body:
            msg.add_alternative(html_body, subtype="html")
        return msg

    def _deliver(self, msg: EmailMessage) -> None:
        s = self.settings
        timeout = s.smtp_timeout_seconds
        if s.smtp_security == "ssl":
            server = smtplib.SMTP_SSL(s.smtp_host, s.smtp_port, timeout=timeout,
                                      context=ssl.create_default_context())
        else:
            server = smtplib.SMTP(s.smtp_host, s.smtp_port, timeout=timeout)
        with server:
            if s.smtp_security == "starttls":
                server.starttls(context=ssl.create_default_context())
            if s.smtp_username:
                server.login(s.smtp_username, s.smtp_password)
            server.send_message(msg)

    async def _deliver_brevo(self, to: str, subject: str, text_body: str, html_body: str | None) -> str | None:
        """Send through Brevo's HTTPS API (port 443). Returns Brevo's message id."""
        name, address = parseaddr(self.settings.email_from)
        sender = {"email": address, **({"name": name} if name else {})}
        payload = {"sender": sender, "to": [{"email": to}], "subject": one_line(subject), "textContent": text_body}
        if self._reply_to():
            reply_name, reply_address = parseaddr(self._reply_to())
            payload["replyTo"] = {"email": reply_address, **({"name": reply_name} if reply_name else {})}
        if html_body:
            payload["htmlContent"] = html_body
        async with httpx.AsyncClient(timeout=self.settings.smtp_timeout_seconds + 5) as client:
            r = await client.post(BREVO_API_URL, json=payload,
                                  headers={"api-key": self.settings.brevo_api_key, "accept": "application/json"})
        if r.status_code >= 300:
            raise RuntimeError(f"Brevo API {r.status_code}: {r.text[:200]}")
        try:
            return r.json().get("messageId")
        except ValueError:
            return None

    async def send(self, to: str, template: str, subject: str, text_body: str, html_body: str | None = None,
                   user_id=None, organization_id=None, log_subject: str | None = None) -> dict:
        """Returns {"status": "sent" | "failed" | "skipped", "error": str | None}.
        `log_subject` replaces the subject in the delivery log (e.g. to hide a one-time code)."""
        to = one_line(to, 320)
        status, error, message_id = "sent", None, None
        if not EMAIL_RE.match(to):
            status, error = "failed", "Invalid recipient address"
        elif not self.enabled:
            status, error = "skipped", "Email is off (SMTP_HOST is not set)"
        elif self._placeholder_sender():
            status, error = "failed", "EMAIL_FROM is still the example address; set the verified sender"
            log.warning("Email '%s' not sent: EMAIL_FROM is the example address", template)
        elif self.settings.brevo_api_key:
            try:
                message_id = await self._deliver_brevo(to, subject, text_body, html_body)
            except Exception as exc:  # noqa: BLE001 - reported, never raised to the caller
                status, error = "failed", f"{type(exc).__name__}: {exc}"[:300]
                log.warning("Email '%s' to %s failed: %s", template, masked(to), error)
        else:
            try:
                msg = self._build(to, subject, text_body, html_body)
                message_id = msg["Message-ID"]
                await asyncio.to_thread(self._deliver, msg)
            except Exception as exc:  # noqa: BLE001 - reported, never raised to the caller
                status, error = "failed", f"{type(exc).__name__}: {exc}"[:300]
                log.warning("Email '%s' to %s failed: %s", template, masked(to), error)
        await self._record(to, template, one_line(log_subject if log_subject is not None else subject), status, error, message_id, user_id, organization_id)
        return {"status": status, "error": error}

    async def _record(self, to, template, subject, status, error, message_id, user_id, organization_id) -> None:
        if self.db is None:
            return
        try:
            await self.db.execute(text("""
                INSERT INTO email_deliveries (to_email, user_id, organization_id, template, subject, status,
                                              error, message_id)
                VALUES (:to, :u, :o, :t, :s, :st, :e, :m)
            """), {"to": to, "u": user_id, "o": organization_id, "t": template, "s": subject, "st": status,
                   "e": error, "m": message_id})
            await self.db.commit()
        except Exception as exc:  # noqa: BLE001 - logging must not break the request
            await self.db.rollback()
            log.warning("Could not record email delivery: %s", exc)
