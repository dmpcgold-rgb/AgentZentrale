import unittest
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from desk.paper import RiskLimits, PaperVeto, execute, exit_orders, mark, metrics, new_book

NOW = datetime(2026, 12, 11, 16, tzinfo=timezone.utc)

def quote(symbol="AAPL", price="100", **kwargs):
    return dict(symbol=symbol, price=price, as_of=NOW.isoformat(), source="provider",
                currency="USD", verified=True, tradable=True) | kwargs

def order(symbol="AAPL", qty="2", key="order-1", **kwargs):
    return dict(request_id=key, symbol=symbol, quantity=qty, side="buy", stop="99", target="105") | kwargs

class PaperTest(unittest.TestCase):
    def assert_veto(self, code, book, req, quotes, now=NOW, **kwargs):
        with self.assertRaises(PaperVeto) as cm:
            execute(book, req, quotes, now, **kwargs)
        self.assertEqual(cm.exception.code, code)

    def test_roundtrip_accounting_and_idempotency(self):
        initial = new_book()
        filled, fill = execute(initial, order(), {"AAPL": quote()}, NOW)
        self.assertEqual(Decimal(filled["cash"]), Decimal("9799.69990000"))
        self.assertEqual(initial["cash"], "10000")
        self.assertEqual(fill["mode"], "paper")
        retry, receipt = execute(filled, order(qty="2.00"), {}, NOW, data_ok=False)
        self.assertEqual(retry, filled)
        self.assertTrue(receipt["duplicate"])
        self.assert_veto("idempotency-conflict", filled, order(qty="3"), {})
        q = {"AAPL": quote(price="105")}
        exits = exit_orders(filled, q, NOW)
        self.assertEqual(len(exits), 1)
        self.assertEqual(exits[0]["reason"], "take-profit")
        closed, _ = execute(filled, exits[0], q, NOW)
        self.assertEqual(closed["positions"], {})
        self.assertEqual(Decimal(closed["realized"]), Decimal("9.385005"))
        self.assertEqual(metrics(closed, {}, NOW)["win_rate"], "1")

    def test_data_veto_and_no_short(self):
        b = new_book()
        for code, q in [
            ("unverified-quote", quote(verified=False)),
            ("unverified-quote", quote(tradable=False)),
            ("stale-quote", quote(as_of=(NOW - timedelta(seconds=121)).isoformat())),
            ("stale-quote", quote(as_of=(NOW + timedelta(seconds=1)).isoformat())),
            ("unsupported-currency", quote(currency="EUR")),
            ("invalid-quote", quote(price="NaN")),
            ("unverified-quote", quote(source="")),
        ]:
            self.assert_veto(code, b, order(), {"AAPL": q})
        self.assert_veto("no-short-position", b, order(side="sell"), {"AAPL": quote()})
        self.assert_veto("trading-disabled", b, order(), {}, trading_enabled=False)
        self.assert_veto("data-error", b, order(), {}, data_ok=False)

    def test_risk_cap_positions_halt_and_utc_roll(self):
        initial = new_book()
        aapl = {"AAPL": quote()}
        self.assert_veto("per-trade-risk-cap", initial, order(qty="100"), aapl)
        self.assert_veto("invalid-brackets", initial, order(stop="100"), aapl)
        active, _ = execute(initial, order(qty="26"), aapl, NOW)
        all_quotes = aapl | {"MSFT": quote(symbol="MSFT")}
        self.assert_veto("position-cap", active, order(symbol="MSFT", key="2"), all_quotes,
                         limits=RiskLimits(max_positions=1))
        fell = all_quotes | {"AAPL": quote(price="90")}
        halted = mark(active, fell, NOW)
        self.assertTrue(halted["day_halted"])
        self.assert_veto("daily-loss-cap", halted, order(symbol="MSFT", key="2"), all_quotes)
        stop = exit_orders(halted, fell, NOW)
        self.assertEqual(stop[0]["reason"], "stop-loss")
        sold, _ = execute(halted, stop[0], fell, NOW)
        self.assertTrue(sold["day_halted"])
        later = NOW + timedelta(days=1)
        reset, _ = execute(sold, order(symbol="MSFT", key="2"),
                           {"MSFT": quote(symbol="MSFT", as_of=later.isoformat())}, later)
        self.assertFalse(reset["day_halted"])

    def test_cash_and_aggregate_risk(self):
        b = new_book()
        q = {"AAPL": quote()}
        self.assert_veto("insufficient-cash", b, order(qty="100", stop="99.99"), q)
        limits = RiskLimits(day_loss=Decimal("0.02"), trade_risk=Decimal("0.02"))
        active, _ = execute(b, order(qty="70", stop="98"), q, NOW, limits)
        q["MSFT"] = quote(symbol="MSFT")
        self.assert_veto("aggregate-risk-cap", active, order(symbol="MSFT", qty="28", key="2", stop="98"),
                         q, limits=limits)
        self.assertEqual(len(active["fills"]), 1)
        self.assertEqual(len(active["positions"]), 1)

    def test_partial_and_unverified_valuation(self):
        b, _ = execute(new_book(), order(qty="3"), {"AAPL": quote()}, NOW)
        self.assertIsNone(metrics(b, {}, NOW)["equity"])
        self.assertEqual(exit_orders(b, {"AAPL": quote(price="80", tradable=False)}, NOW), [])
        reduced, _ = execute(b, order(qty="1", key="sell", side="sell"),
                             {"AAPL": quote(price="103")}, NOW)
        self.assertEqual(reduced["positions"]["AAPL"]["quantity"], "2")
        self.assertTrue(reduced["closed_trades"][0]["partial"])

if __name__ == "__main__":
    unittest.main()
