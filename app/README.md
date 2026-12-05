# TrustLogix logistics system

One Node.js app that serves the website, the admin dashboard, customer tracking, the customer
account area and the driver GPS page.

| Page | Address |
| --- | --- |
| Website | `/` |
| Admin dashboard (all staff) | `/admin` |
| Public tracking | `/track` |
| Customer account | `/account` |
| Driver GPS (private, one per shipment) | `/drive/<code>` (copy it from the shipment page) |

## Run it on this computer

Needs Node.js 22.13 or newer.

```
cd app
npm install
npm start
```

Open http://localhost:8000/admin. On the first start an admin account is created and the login
details are written to `app/data/first-admin.txt`. Sign in, change the password under
**My account**, then delete that file. Lost the password? `npm run reset-password`.

When a newer version first opens an older database, it saves a copy
(`data/backup-before-v<number>.db`) and then upgrades.

## Turn on email

1. Create the mailbox (`mail@trustlogixs.com`) with your email host.
2. Copy `.env.example` to `.env` and fill in `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`.
   Resend works too: host `smtp.resend.com`, user `resend`, password = your API key.
3. Restart, then use **Settings → Email → Send test email**.
4. In your domain's DNS, add the SPF, DKIM and DMARC records your email host gives you.
   Without them, tracking emails are likely to land in spam.

Until SMTP is set, emails are saved under **Communication** and marked "Not sent". Use
**Retry sending** afterwards.

"Sent" means your email provider accepted the message. Delivery and opens are not tracked.
Customer replies arrive in the mailbox, not in the dashboard.

## What is in the dashboard

| Section | What it does |
| --- | --- |
| Dashboard | Shipment counts by stage, charts with date filter, live map, recent activity, revenue |
| Shipments | Create (or save as draft), search, filter, sort, bulk actions, tracking updates, documents, proof of delivery, labels |
| Customers | Profiles, shipment and email history, suspend, account invitation and password link |
| Communication | Composer with attachments, templates, sent and failed messages, retries |
| Invoices | Create from a shipment, PDF, mark paid |
| Reports | Filtered figures, CSV and PDF export |
| Locations, Branches & vehicles, Employees | Reference data and staff accounts |
| Audit log | Who did what, and sign-ins |
| Settings | Company, shipments, statuses and automatic emails, email, security |

### Staff roles

| Role | Access |
| --- | --- |
| Super Administrator | Everything, including settings and employee accounts |
| Operations Manager | Everything except settings and changing employee accounts |
| Shipment Manager | Shipments, tracking, customers, locations, emails, documents |
| Customer Support | View shipments, manage customers, send emails |
| Branch Manager | Their branch's shipments, plus invoices and reports for them. The customer list is not limited by branch |
| Driver | Only shipments assigned to them: tracking updates and proof of delivery |

## Day-to-day use

1. **Locations**: add offices, hubs, airports, ports and delivery points. Type the address; it is
   found on the map for you. Click the map only to place a pin yourself.
2. **Shipments → New shipment**: choose or add sender and receiver, route and package details.
   Publishing generates the tracking number and emails it.
3. Open the shipment to post tracking updates. Pick where the package is (the route stops are
   listed first) or type a place, add a message to the customer, and optionally an internal note,
   a document or a new delivery date. History is added to, never overwritten.
   Automatic emails are marked do-not-reply. To send them from a separate address, set
   `MAIL_NOREPLY` in `.env` to an alias your mailbox is allowed to send as.
4. For live GPS, send the **Driver GPS link** to the driver. They open it on their phone and press
   **Start sharing**.
5. At delivery, record the receiver's name, photo and signature under **Documents & delivery**.

How live tracking behaves:

- It uses the driver's phone. The page must stay open with the screen on; phones stop sending
  location when locked.
- Browsers only share GPS over `https` (or `localhost`), so test phone tracking on the live domain.
- For sea, air or rail legs without a driver, post status updates with a location instead.
- Lines on the map join recorded points directly. They do not follow roads or flight paths.
- Place names are looked up with OpenStreetMap (addresses and GPS points are sent to it).
  Google Maps is not connected yet.

## Known limits

- Invoices are marked paid by hand. No payment gateway is connected.
- Staff cannot reset their own forgotten password. A Super Administrator resets it under
  **Employees**; for the main account use `npm run reset-password`.
- PDFs (labels, invoices, reports) only cover Western European characters.
- A logo uploaded in Settings changes emails, labels and PDFs, not the web pages.
- Email server details are set in `.env`, not in the dashboard.

## Put it online (trustlogixs.com)

The host must run Node.js apps (a VPS, or a plan with Node.js app support). Plain PHP hosting will not work.

1. Upload the whole project, keeping the layout: `index.html`, `css/`, `js/`, `assets/` and `app/`.
   Do not upload your local `app/data` folder or `app/node_modules`.
2. In `app/`, run `npm install --omit=dev`.
3. Create `app/.env` with:
   ```
   APP_URL=https://trustlogixs.com
   HOST=0.0.0.0
   TRUST_PROXY=1
   PORT=<the port your host gives you>
   DATA_DIR=<a folder outside the upload folder, so redeploys keep your data>
   ADMIN_PASSWORD=<a long password for the first account>
   ```
   plus the SMTP lines.
4. Set the startup file to `app/server.js` and enable HTTPS for the domain.
5. Back up `DATA_DIR` regularly. It holds the database and every uploaded file.

Maps use OpenStreetMap's free servers, which are meant for light use. If traffic grows, set
`TILE_URL` to a paid map provider.

## Tests

```
npm test
```
