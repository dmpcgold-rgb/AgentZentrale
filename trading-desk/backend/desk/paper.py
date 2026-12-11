"""Deterministic, virtual-only order accounting. No broker or network calls.

Persist state changes and fills atomically under a per-account lock. Quotes,
market-session status, and kill-switch state must come from trusted services.
"""
from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation, localcontext
import hashlib
import re

D = Decimal
ZERO = D(0)
BPS = D(10000)


class PaperVeto(ValueError):
    def __init__(self, code: str):
        self.code = code
        super().__init__(code)


@dataclass(frozen=True)
class RiskLimits:
    day_loss: Decimal = D("0.02")
    trade_risk: Decimal = D("0.005")
    max_positions: int = 5
    spread_bps: Decimal = D(10)  # full spread
    slippage_bps: Decimal = D(5)
    fee_bps: Decimal = D(5)
    max_age_seconds: int = 120

    def __post_init__(self):
        if not (ZERO < self.day_loss <= 1 and ZERO < self.trade_risk <= 1
                and 0 < self.max_positions <= 100 and 0 < self.max_age_seconds <= 900
                and all(ZERO <= x < 1000 for x in
                        (self.spread_bps, self.slippage_bps, self.fee_bps))):
            raise ValueError("invalid risk configuration")


def _num(value, code="invalid-number", positive=True):
    try:
        if isinstance(value, bool):
            raise InvalidOperation()
        v = D(str(value))
        if (not v.is_finite() or v.adjusted() > 12 or v.as_tuple().exponent < -12
                or (positive and v <= ZERO)):
            raise InvalidOperation()
        return v
    except (TypeError, ValueError, InvalidOperation):
        raise PaperVeto(code) from None


def _s(value):
    return format(value, "f")


def _time(value=None):
    if value is None:
        return datetime.now(timezone.utc)
    try:
        t = value if isinstance(value, datetime) else datetime.fromisoformat(value)
        if t.tzinfo is None or t.utcoffset() is None:
            raise ValueError()
        return t.astimezone(timezone.utc)
    except (TypeError, ValueError, OverflowError):
        raise PaperVeto("invalid-timestamp") from None


def new_book(capital="10000", currency="USD"):
    c = _num(capital, "invalid-capital")
    if currency != "USD":
        raise PaperVeto("unsupported-currency")
    return dict(currency=currency, initial_capital=_s(c), cash=_s(c),
                positions={}, fills={}, closed_trades=[], fees="0",
                realized="0", equity_curve=[], day=None,
                day_start_equity=_s(c), day_halted=False)


def _quote(symbol, quotes, now, limits, currency, executable=True):
    q = quotes.get(symbol)
    if (not isinstance(q, dict) or q.get("symbol", symbol) != symbol
            or q.get("verified") is not True or not str(q.get("source") or "").strip()
            or (executable and q.get("tradable") is not True)):
        raise PaperVeto("unverified-quote")
    if q.get("currency") != currency:
        raise PaperVeto("unsupported-currency")
    t = q.get("at") or q.get("as_of")
    if not t:
        raise PaperVeto("unverified-quote")
    mark_time = _time(t)
    age = (now - mark_time).total_seconds()
    if not 0 <= age <= limits.max_age_seconds:
        raise PaperVeto("stale-quote")
    return _num(q.get("price"), "invalid-quote"), q, mark_time


def _adjust(price, limits, side):
    cost = (limits.spread_bps / 2 + limits.slippage_bps) / BPS
    return price * (1 + cost if side == "buy" else 1 - cost)


def _fee(notional, limits):
    return notional * limits.fee_bps / BPS


def _position_risk(position, limits):
    stop_value = D(position["quantity"]) * _adjust(D(position["stop_loss"]), limits, "sell")
    return max(ZERO, D(position["cost_basis"]) - stop_value + _fee(stop_value, limits))


def _equity(book, quotes, now, limits, override=None):
    equity = D(book["cash"])
    pnl = ZERO
    for symbol, position in book["positions"].items():
        px = ((override or {}).get(symbol) or
              _quote(symbol, quotes, now, limits, book["currency"], False)[0])
        value = D(position["quantity"]) * px
        equity += value
        pnl += value - D(position["cost_basis"])
    return equity, pnl


def _day_start(book, now):
    today = now.date().isoformat()
    if book["day"] == today:
        return D(book["day_start_equity"])
    return (D(book["equity_curve"][-1]["equity"]) if book["equity_curve"]
            else D(book["initial_capital"]))


def _rolling(book, equity, now, limits):
    date = now.date().isoformat()
    start = _day_start(book, now)
    if date != book["day"]:
        book.update(day=date, day_start_equity=_s(start), day_halted=False)
    if start <= 0 or equity <= start * (1 - limits.day_loss):
        book["day_halted"] = True


def _append_mark(book, equity, now):
    if book["equity_curve"] and now < _time(book["equity_curve"][-1]["at"]):
        raise PaperVeto("out-of-order")
    book["equity_curve"].append(dict(at=now.isoformat(), equity=_s(equity)))


def mark(book, quotes, now=None, limits=None):
    """Call from server scheduled updates to persist observed day halt/drawdown."""
    now, limits = _time(now), limits or RiskLimits()
    with localcontext() as ctx:
        ctx.prec = 40
        equity, _ = _equity(book, quotes, now, limits)
        result = deepcopy(book)
        _rolling(result, equity, now, limits)
        _append_mark(result, equity, now)
        return result


def execute(book, order, quotes, now=None, limits=None, *,
            trading_enabled=True, data_ok=True):
    """Return a new state plus fill, or raise PaperVeto leaving state untouched."""
    now, limits = _time(now), limits or RiskLimits()
    if not isinstance(order, dict):
        raise PaperVeto("invalid-order")
    request = str(order.get("id") or order.get("request_id") or "")
    symbol = str(order.get("symbol") or "").strip().upper()
    side = order.get("side")
    if not re.fullmatch(r"[A-Za-z0-9._:-]{1,120}", request):
        raise PaperVeto("invalid-request-id")
    if not re.fullmatch(r"[A-Z0-9^][A-Z0-9.^_:/=-]{0,30}", symbol):
        raise PaperVeto("invalid-symbol")
    if side not in ("buy", "sell"):
        raise PaperVeto("invalid-side")
    qty = _num(order.get("quantity"), "invalid-quantity")
    stop = target = None
    if side == "buy":
        stop = _num(order.get("stop_loss", order.get("stop")), "stop-required")
        target = _num(order.get("take_profit", order.get("target")), "target-required")
    fingerprint = [symbol, side, _s(qty.normalize()),
                   _s(stop.normalize()) if stop is not None else None,
                   _s(target.normalize()) if target is not None else None]
    prior = book["fills"].get(request)
    if prior:
        if prior["fingerprint"] != fingerprint:
            raise PaperVeto("idempotency-conflict")
        return deepcopy(book), {**deepcopy(prior), "duplicate": True}
    if trading_enabled is not True:
        raise PaperVeto("trading-disabled")
    if data_ok is not True:
        raise PaperVeto("data-error")
    with localcontext() as ctx:
        ctx.prec = 40
        px, quote, qt = _quote(symbol, quotes, now, limits, book["currency"])
        # An exposure-reducing SELL is allowed at daily halt. A price/API or
        # emergency halt still blocks every new fill, including pending exits.
        if book["equity_curve"] and now < _time(book["equity_curve"][-1]["at"]):
            raise PaperVeto("out-of-order")
        old = book["positions"].get(symbol)
        fill_price = _adjust(px, limits, side)
        value = qty * fill_price
        fee = _fee(value, limits)
        cash = D(book["cash"])
        updated = deepcopy(book)
        if side == "buy":
            equity, _ = _equity(book, quotes, now, limits, {symbol: px})
            _rolling(updated, equity, now, limits)
            if updated["day_halted"]:
                raise PaperVeto("daily-loss-cap")
            if old:
                raise PaperVeto("already-open")  # no unreviewed averaging in
            if len(updated["positions"]) >= limits.max_positions:
                raise PaperVeto("position-cap")
            if not (stop < px <= fill_price < target):
                raise PaperVeto("invalid-brackets")
            cost = value + fee
            pessimistic_exit = qty * _adjust(stop, limits, "sell")
            planned_loss = cost - pessimistic_exit + _fee(pessimistic_exit, limits)
            if planned_loss > equity * limits.trade_risk:
                raise PaperVeto("per-trade-risk-cap")
            room = equity - D(updated["day_start_equity"]) * (1 - limits.day_loss)
            if planned_loss + sum((_position_risk(p, limits) for p in book["positions"].values()), ZERO) > room:
                raise PaperVeto("aggregate-risk-cap")
            if cost > cash:
                raise PaperVeto("insufficient-cash")
            if equity + qty * px - cost <= D(updated["day_start_equity"]) * (1 - limits.day_loss):
                raise PaperVeto("daily-loss-cap")
            updated["positions"][symbol] = dict(quantity=_s(qty), cost_basis=_s(cost),
                                                  stop_loss=_s(stop), take_profit=_s(target),
                                                  opened_at=now.isoformat(), opening_request_id=request)
            cash -= cost
        else:
            if not old or qty > D(old["quantity"]):
                raise PaperVeto("no-short-position")
            original_qty = D(old["quantity"])
            original_basis = D(old["cost_basis"])
            basis = original_basis if qty == original_qty else original_basis * qty / original_qty
            pnl = value - fee - basis
            cash += value - fee
            remainder = original_qty - qty
            if remainder == ZERO:
                del updated["positions"][symbol]
            else:
                updated["positions"][symbol].update(quantity=_s(remainder),
                                                    cost_basis=_s(original_basis - basis))
            updated["realized"] = _s(D(book["realized"]) + pnl)
            updated["closed_trades"].append(dict(request_id=request, symbol=symbol,
                quantity=_s(qty), cost_basis=_s(basis), realized=_s(pnl),
                opened_at=old["opened_at"], closed_at=now.isoformat(), partial=remainder > ZERO))
        updated.update(cash=_s(cash), fees=_s(D(book["fees"]) + fee))
        fill = dict(mode="paper", request_id=request, fingerprint=fingerprint,
                    symbol=symbol, side=side, quantity=_s(qty), price=_s(fill_price),
                    fee=_s(fee), mark=_s(px), currency=book["currency"],
                    quote_at=qt.isoformat(), quote_source=quote["source"],
                    quote_source_url=quote.get("source_url"), at=now.isoformat())
        updated["fills"][request] = fill
        try:
            equity, _ = _equity(updated, quotes, now, limits, {symbol: px})
        except PaperVeto:
            if side != "sell":
                raise
            # Selling one symbol can reduce exposure even if others lack
            # marks. Do not invent equity or reset the daily baseline.
        else:
            _rolling(updated, equity, now, limits)
            _append_mark(updated, equity, now)
        if book["fills"] and now < max(_time(f["at"]) for f in book["fills"].values()):
            raise PaperVeto("out-of-order")
        return updated, {**deepcopy(fill), "duplicate": False}


def exit_orders(book, quotes, now=None, limits=None):
    """Return proposed exits for fresh, tradable marks only; execute separately."""
    now, limits = _time(now), limits or RiskLimits()
    out = []
    for symbol, position in book["positions"].items():
        try:
            price, _, _ = _quote(symbol, quotes, now, limits, book["currency"])
        except PaperVeto:
            continue
        cause = ("stop-loss" if price <= D(position["stop_loss"]) else
                 "take-profit" if price >= D(position["take_profit"]) else None)
        if cause:
            origin = position.get("opening_request_id") or position["opened_at"]
            key = hashlib.sha256(f"{symbol}|{origin}|{position['quantity']}".encode()).hexdigest()
            out.append(dict(id="exit:"+key, symbol=symbol, side="sell",
                            quantity=position["quantity"], reason=cause))
    return out


def metrics(book, quotes, now=None, limits=None):
    now, limits = _time(now), limits or RiskLimits()
    with localcontext() as ctx:
        ctx.prec = 40
        try:
            equity, unrealized = _equity(book, quotes, now, limits)
        except PaperVeto:
            equity, unrealized = None, None
        start = _day_start(book, now)
        curve = book["equity_curve"]
        peak, dd = D(book["initial_capital"]), ZERO
        for n in [D(p["equity"]) for p in curve] + ([equity] if equity is not None else []):
            peak = max(peak, n)
            dd = max(dd, (peak - n) / peak)
        open_risk = sum((_position_risk(p, limits) for p in book["positions"].values()), ZERO)
        remaining_day_risk = (equity - start * (1-limits.day_loss)
                              if equity is not None else None)
        closed = book["closed_trades"]
        # Fraction of profitable realized fills; partial exits are fills too.
        wins = sum(D(c["realized"]) > 0 for c in closed)
        return dict(mode="paper", currency=book["currency"], cash=book["cash"],
                    equity=_s(equity) if equity is not None else None,
                    realized=book["realized"], fees=book["fees"],
                    unrealized=_s(unrealized) if unrealized is not None else None,
                    daily_pnl=_s(equity - start) if equity is not None else None,
                    day_halted=(book["day"] == now.date().isoformat() and book["day_halted"])
                        or (equity is not None and equity <= start * (1-limits.day_loss)),
                    max_drawdown=_s(dd), win_rate=_s(D(wins) / len(closed)) if closed else None,
                    risk_utilization=_s(open_risk / remaining_day_risk)
                        if remaining_day_risk and remaining_day_risk > 0 else None,
                    remaining_day_risk=_s(max(ZERO, remaining_day_risk))
                        if remaining_day_risk is not None else None,
                    open_risk=_s(open_risk), valuation_complete=equity is not None,
                    positions=deepcopy(book["positions"]), equity_curve=deepcopy(curve),
                    closed_trades=deepcopy(closed))
