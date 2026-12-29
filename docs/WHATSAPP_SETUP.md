# Setting up automatic WhatsApp messages

AMS by VSCodesLabs can message customers by itself: a booking confirmation the moment a booking is made, reminders before the
appointment, a receipt when a payment arrives, a payment reminder when someone presses **Remind**, and more. You choose
which ones are on, per channel, under **Messages → Automations** (see the table at the end).

**What a salon gives you: two values.** A **Phone number ID** and a **permanent access token** from its Meta WhatsApp
account. Paste them under *Settings → Connections → WhatsApp → Connect*. Everything else happens by itself (see
[What happens by itself](#what-happens-by-itself)).

Until messages are switched to live sending on the server, the system runs in **test mode**: every message is written to
the server log and nothing reaches a phone.

## Onboarding a salon (checklist)

Things only the salon (or you, with the salon's Meta login) can do, because they happen in Meta's own tools:

1. **A Meta Business portfolio** at business.facebook.com with **business verification** done (*Security center → Start
   verification*), and the business info filled in: legal name, country, website. Without verification Meta may accept
   messages and then not deliver them.
2. **A payment method** on the WhatsApp Business Account (*WhatsApp Manager → Account tools → Payment settings*).
   Business-started messages are charged by Meta; without a valid card they are accepted and then not delivered.
3. **The salon's number registered** on WhatsApp Business (*WhatsApp Manager → Phone numbers → Add phone number*, including
   the display name approval). A number can be on the WhatsApp Business *service* **or** the normal WhatsApp / WhatsApp
   Business *app*, not both.
4. **The two values**:
   * **Phone number ID**: *WhatsApp → API setup* in the Meta app, under the number. It is a long number, *not* the phone
     number itself.
   * **Permanent access token**: *Business settings → Users → System users → Add* (role *Admin*) → *Add assets* (the app
     and the WhatsApp account, full control) → *Generate token* with `whatsapp_business_messaging` and
     `whatsapp_business_management`, set to never expire. The temporary token on the API setup page stops after 24 hours.

Then in AMS by VSCodesLabs:

5. **Connect.** *Settings → Connections → WhatsApp → Connect*, paste the two values, press **Connect**. If either is wrong,
   the form says which one, and nothing is saved.
6. **Look at the card.** It shows the number and business name WhatsApp sends as, whether WhatsApp lets it send, and how
   many message wordings are approved. If WhatsApp is blocking the account (steps 1–3 not done), the card lists each reason
   and what to do. Press **Check now** after fixing something in Meta.
7. **Send a test** on **Messages → Automations** once the wording shows *Approved by WhatsApp* (usually minutes).

## What happens by itself

* **The connection is checked with Meta when it is saved**: the right ID and token, which number and business name, and
  whether WhatsApp lets it send (and if not, why: payment method, verification, business info, …). It is checked again
  every few hours and whenever you press **Check now**.
* **The business account is found from the number.** Nobody needs to look up the WhatsApp Business Account ID. (If Meta
  ever cannot tell, the form asks for it under *More options*.)
* **Every switched-on message's wording is sent to WhatsApp for approval**, in the form Meta requires (numbered
  placeholders, an example for each), as **Utility** (bookings, reminders, receipts, bills) or **Marketing** (offers,
  birthday wishes, thank-yous, "we miss you"). Switching a message on, or editing its wording, sends it at once.
* **Approval is followed**: every few minutes, and instantly when delivery ticks are set up (below). Each message shows
  its state on **Messages → Automations** and **Message templates**: *Waiting for WhatsApp approval*, *Approved*,
  *Rejected* (with WhatsApp's reason), *Needs rewording* (wording WhatsApp would refuse, such as one that starts with a
  placeholder or is mostly placeholders).
* **Messages wait for approval instead of being lost.** A booking confirmation made while its wording is still being
  reviewed waits (for up to a day, checked every 5 minutes) and goes out as soon as WhatsApp approves. Waiting does not
  use up a retry.
* **Edits never interrupt sending.** After a wording is edited, the earlier approved wording keeps being used until
  WhatsApp approves the new one.
* **No silent plain text.** Real messages are only ever sent with approved wording: WhatsApp accepts plain text from a
  business and then drops it unless the customer wrote in the last 24 hours. Only *Send a test* falls back to plain text
  while nothing is approved yet, and it says so.

Each salon's approvals belong to its own WhatsApp Business Account; salons never share or see each other's.

## Delivery ticks (optional)

To show *sent → delivered → read* in the delivery log, and to hear about approvals instantly:

1. On the WhatsApp card, open **Delivery ticks** and copy the **Callback URL** and **Verify token**. Every connection has
   its own.
2. In the Meta app: *WhatsApp → Configuration → Webhook → Edit*, paste both, then subscribe to `messages` and
   `message_template_status_update`.
3. Copy the **App secret** (*App settings → Basic*) and paste it on the WhatsApp connection under *Edit → More options*.
   Receipts are only accepted when they are signed with it.

Meta must be able to reach the address, so this needs the real https site (for a trial on your own computer, use a tunnel
such as ngrok or Cloudflare Tunnel). Without delivery ticks everything still works; the log just stops at *sent*.

## Switching to live sending (once per server)

On the server set `NOTIFICATIONS_MODE=live` in `.env` and restart the API and the worker (production requires it). In
test mode WhatsApp is never contacted: nothing is checked or submitted, and the connection card says so.

## When something does not arrive

**Messages → Delivery log** shows WhatsApp's reason in plain words. The WhatsApp card shows account-level problems.

| WhatsApp says | It means | Fix |
| --- | --- | --- |
| Card: *WhatsApp is blocking it* — payment method (`141006`) | No valid card on the WhatsApp account | Add a card in WhatsApp Manager → Payment settings |
| Card: business not verified (`141010`) | Meta has not verified the business | Business settings → Security center → Start verification |
| Card: business profile incomplete (`131000`) | Legal name, country or website missing | Business settings → Business info |
| *Waiting for WhatsApp approval* | WhatsApp is still reviewing the wording | Nothing: it goes out when approved (at most a day) |
| *Rejected by WhatsApp* | WhatsApp refused the wording (reason shown) | Reword it on *Message templates*; it is resubmitted by itself |
| `131030` / not on the allowed list | Meta's free test number only messages numbers you verified | Add the recipient under API setup → *To*, or connect the salon's own number |
| `131026` / could not deliver | The number does not use WhatsApp, or has not accepted its terms | Use another channel for that customer |
| `190` / token not accepted | A temporary or revoked token | Make a permanent system-user token (checklist step 4) |

## What still needs Meta (not possible to automate today)

* **Signing up the salon's Meta account from inside AMS by VSCodesLabs** ("Embedded Signup": the salon logs in with Facebook and the
  number is connected without copying any values). Meta only offers it to a verified business that is approved as a
  *Tech Provider*, so our own business (VSCodesLabs) must be verified first. The connection code is ready for it:
  Embedded Signup would supply the same Phone number ID and token.
* **Business verification and the payment method** are always the salon's own, in Meta.

## Good to know

* **Customer permission.** Booking, reminder, receipt, bill and payment-reminder messages are *service* messages: they go to
  customers who have a number on file and have not opted out (a customer can opt out per channel on their profile). Offers,
  birthday wishes and "we miss you" are *marketing*: they only go to customers marked as having agreed. Do not message
  people who have not agreed to hear from you on WhatsApp.
* **Cost.** Meta charges per message, by category (utility is cheaper than marketing) and country. Check Meta's current
  price list for India before switching on high-volume messages such as reminders.
* **Quiet hours.** Reminders and payment reminders respect the quiet hours under *Settings → Reminders*.
* **Never twice.** A confirmation, reminder or receipt is never queued twice for the same event; the buttons that send
  again (*Send confirmation again*, *Send reminder now*, *Send bill*) wait ten minutes between sends.
* **Failures never stop work.** If WhatsApp is down, bookings and payments still complete; the message is retried with growing
  delays and then marked failed in the delivery log, where you can press *Try again*.
* **Managing templates by hand** is still possible: type an approved template's name on *Message templates → Edit*, and
  AMS by VSCodesLabs uses that name for that message instead of submitting its own.

## Every message at a glance

| Message | Goes out | Default | WhatsApp category |
| --- | --- | --- | --- |
| Booking confirmation | Right after a booking is made (front desk or online); also *Send confirmation again* on an appointment | On | Utility |
| Appointment reminder | Before each appointment at the times in *Settings → Reminders*; also *Send reminder now* | On | Utility |
| Booking moved | When a booking is moved | On | Utility |
| Booking cancelled | When a booking is cancelled | On | Utility |
| Payment receipt | When a payment is received | On | Utility |
| Thank you after the visit | When a service is finished | **Off** | Marketing |
| Pending payment reminder | When someone presses **Remind** on *Billing → Pending payments* (and automatically if switched on in *Settings → Reminders*) | On | Utility |
| Bill sent | When someone presses **Send bill** on a bill | On | Utility |
| Birthday wishes | On the customer's birthday (customers who agreed to offers) | On | Marketing |
