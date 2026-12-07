"""XF-07: the request form's Quantity and Required duration are validated by the server too,
so the frontend checks cannot be bypassed.

Schema tests need no database. The HTTP tests run with
  E2E_DATABASE_URL=postgresql+asyncpg://postgres@localhost:5433/xy \
  PYTHONPATH=. python -m pytest tests/test_visionary_request_validation.py -q
"""
import uuid

import pytest
from pydantic import ValidationError

from app.visionary.schemas import DURATION_MESSAGE, QUANTITY_MESSAGE, RequestDraftIn, RequestIn

SEND = {"manufacturer_id": "m1", "machine": "CNC Machining", "quantity": {"value": 5, "unit": "units"},
        "required_duration": "1_month", "manufacturing_location": "Chennai",
        "budget": {"amount": 200000, "currency": "INR"}, "timeline": "1_3_months",
        "additional_requirements": ""}
DRAFT = {"machine": "CNC Machining", "quantity": {"value": 5, "unit": "units"}, "required_duration": "",
         "manufacturing_location": "", "budget": {"amount": 0, "currency": "INR"}, "timeline": "",
         "additional_requirements": ""}

BAD_QUANTITIES = [0, -5, -1, 1.5, 5.0, "5", "abc", "", None, True, False]


@pytest.mark.parametrize("model, base", [(RequestIn, SEND), (RequestDraftIn, DRAFT)])
class TestQuantity:
    @pytest.mark.parametrize("value", [1, 5, 1000, 1_000_000_000])
    def test_whole_numbers_of_at_least_one_are_accepted(self, model, base, value):
        body = model(**{**base, "quantity": {"value": value}})
        assert body.quantity.value == value

    @pytest.mark.parametrize("value", BAD_QUANTITIES + [1_000_000_001])
    def test_everything_else_is_rejected_not_converted(self, model, base, value):
        with pytest.raises(ValidationError):
            model(**{**base, "quantity": {"value": value}})

    @pytest.mark.parametrize("quantity", [{}, None, {"unit": "units"}])
    def test_missing_quantity_is_rejected(self, model, base, quantity):
        body = {**base, "quantity": quantity}
        if quantity is None:
            body.pop("quantity")
        with pytest.raises(ValidationError):
            model(**body)

    def test_the_message_says_what_is_wrong(self, model, base):
        with pytest.raises(ValidationError) as caught:
            model(**{**base, "quantity": {"value": 0}})
        assert QUANTITY_MESSAGE in str(caught.value)


class TestRequiredDuration:
    def test_every_listed_duration_is_accepted(self):
        for duration in ("1_week", "2_weeks", "1_month", "2_months", "3_months", "6_months"):
            assert RequestIn(**{**SEND, "required_duration": duration}).required_duration == duration

    @pytest.mark.parametrize("duration", ["", "   ", None])
    def test_missing_duration_blocks_sending(self, duration):
        with pytest.raises(ValidationError) as caught:
            RequestIn(**{**SEND, "required_duration": duration})
        assert DURATION_MESSAGE in str(caught.value)

    def test_omitted_duration_blocks_sending(self):
        body = {k: v for k, v in SEND.items() if k != "required_duration"}
        with pytest.raises(ValidationError):
            RequestIn(**body)

    def test_unknown_duration_blocks_sending(self):
        with pytest.raises(ValidationError):
            RequestIn(**{**SEND, "required_duration": "forever"})

    def test_saving_a_draft_does_not_need_a_duration(self):
        assert RequestDraftIn(**DRAFT).required_duration == ""


# ---------------------------------------------------------------- over HTTP
from test_e2e_local import DB, client  # noqa: E402,F401  (shared fixture)

needs_db = pytest.mark.skipif(not DB, reason="E2E_DATABASE_URL not set")


@needs_db
@pytest.mark.parametrize("value", [0, -5, 1.5, "5", None])
async def test_send_and_save_reject_a_bad_quantity(client, value):
    org = str(uuid.uuid4())
    r = await client.post("/visionary/requests", json={**SEND, "manufacturer_id": org,
                                                       "quantity": {"value": value, "unit": "units"}})
    assert r.status_code == 422, r.text
    r = await client.put(f"/visionary/manufacturers/{org}/draft", json={**DRAFT, "quantity": {"value": value}})
    assert r.status_code == 422, r.text


@needs_db
@pytest.mark.parametrize("duration", ["", "forever", None])
async def test_send_rejects_a_missing_duration(client, duration):
    r = await client.post("/visionary/requests", json={**SEND, "manufacturer_id": str(uuid.uuid4()),
                                                       "required_duration": duration})
    assert r.status_code == 422, r.text
