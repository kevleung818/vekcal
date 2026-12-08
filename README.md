# Vekai

Vekai brings the number calculator and mobile-number readings together. Visitors can preview the number calculator locally. 單個易經算 is HK$89 for one mobile number, and 整合廿易經算 is HK$390 for twenty mobile numbers. Both require a signed-in account and a completed Stripe payment before the result is saved as paid.

## Run locally

Requires Node.js 22 or newer.

```sh
npm install
cp .env.example .env
npm run dev
```

Open [http://localhost:4173](http://localhost:4173). The number preview works immediately. Account creation uses a local SQLite file at `data/vekai.sqlite` when `DATABASE_URL` is empty, and applies its schema on startup. A new account stays unverified and has no session until its email or SMS code is confirmed. Resend or Twilio has to be configured to send that code. Set `DATABASE_URL` to use PostgreSQL instead. Both paid readings open a Stripe Checkout session and stay unpaid until Stripe confirms the payment.

## Grok Build

Launch the site from this project. Grok provides PostgreSQL because `cursor-app.json` sets `"database": "postgres"`. Put secrets in `.env` in this folder (it is not committed):

- `STRIPE_SECRET_KEY` so a signed-in user can pay
- `RESEND_API_KEY` and `EMAIL_FROM=Vekai <vek@vekcompany.com>` so email signup can send a code
- `STRIPE_WEBHOOK_SECRET` when a Stripe webhook is pointed at `/api/payments/stripe/webhook`

Leave `APP_URL` empty unless the public address is fixed. Checkout returns to the address that served the page. The browser sends the mobile numbers to `/api/billing/checkout`. The server calculates the reading, opens Stripe, and shows the result only after Stripe reports the payment as paid. A return from Checkout confirms the session immediately; the webhook is a second confirmation.

單個易經算 is HK$89 and 整合廿易經算 is HK$390. The database schema is applied on server startup.

Stripe Checkout hosts card entry for that calculator; Vekai never receives or stores card details. Do not put credentials in the repository or browser code.

## Accounts and records

Users may register with either an email address or an international mobile number (`+` country code) and password. When verification providers are configured, email codes use Resend and SMS codes use Twilio. Passwords are stored as scrypt hashes and browser sessions use HttpOnly, SameSite cookies.

Display name and gender identity are optional profile fields. Paid readings and transaction records (amount, HKD, product, status, timestamps, user id) are tied to the account and can be reopened from My Results. Number-calculator inputs are used to calculate the result but the original sequence is omitted from saved result data.

## 管理後台

將管理員已驗證的 Vekai 帳戶電郵加入 `ADMIN_EMAILS`（多個地址以逗號分隔），並設定 `GITHUB_CLIENT_ID`、`GITHUB_CLIENT_SECRET` 及 `APP_URL`。在 GitHub 建立 OAuth App，將 callback URL 設為 `<APP_URL>/api/auth/github/callback`。登入時必須使用 GitHub 已驗證的主要電郵，並與管理員名單及已驗證的 Vekai 帳戶相符；否則不會建立登入工作階段。網站頁首的「管理後台登入」會開啟 GitHub 授權。儀表板只提供營運統計及近期帳戶、付款、解讀清單，不提供修改或刪除操作，也不傳回解讀內容。

## Services and languages

網站介面與新解讀目前僅提供繁體中文。單個易經算輸入一個 8 至 15 位手機號碼；整合廿易經算輸入二十個。結果沿用數字測算的本卦與結果。

## Validation

```sh
npm test
npm run check
```
