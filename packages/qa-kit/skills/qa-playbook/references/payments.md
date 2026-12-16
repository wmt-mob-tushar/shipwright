# Payments
- Never use a real card or live key, in any environment. Use the provider's sandbox and published test cards. Stripe examples: success `4242424242424242`, declined `4000000000000002`, insufficient funds `4000000000009995`, attaches then fails on renewal `4000000000000341`.
- **Money is confirmed by the server.** A redirect, success screen or `?status=success` can be premature, replayed or forged: the order must stay pending until the server confirms it.
- **Cases:** success, decline, insufficient funds, expired card, wrong CVV, 3DS pass and fail and abandon, cancel at the gateway, Back during payment, network loss after paying, double tap on Pay, refresh on the result page, partial and full refund, retry after failure, currency, tax, rounding, discounts, zero total.
- **Consistency:** the amount matches at cart, gateway, confirmation, order history, invoice and admin panel. Exactly one charge and one order per attempt, even when notifications arrive twice.
- **Subscriptions:** renewal, failed renewal goes to past due, cancel, upgrade and downgrade, proration. Billing time is on the provider's side, so use its test clock.
- Card fields usually live in cross-origin iframes: locate the frame by a stable name, never by index.
