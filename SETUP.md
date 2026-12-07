# Stock Finder: shared Ray-Ban stock across all shops

Staff can see straight away which shop has a frame. It does not depend on any POS: every shop uses the same phone page.

- **Find**: type `2140 901` (or scan a UPC) to see the quantity in every shop. Tap an item for its photo and its movements.
- **Sold today**: at closing, staff add the frames sold that day and press Save. The stock comes off their shop.
- **Receive**: photograph or upload the paper/scanned DO. Google reads it and fills in the list. Staff check each line against the paper and save.
- **Transfer**: send frames to another shop. They come off this shop and go onto the other one in one step.
- **More → Admin**: load each shop's stock from its POS export (Excel/CSV). This replaces that shop's counts.

**App link:** https://stock.iweargroup.com

### Logins, cost codes, transfers
- **Users tab**: one row per person: `UserID | Name | Shop | Password | Role (Staff/Admin) | Active (Y/N)`. Set Active to `N` to block someone. Change a password by editing the cell; that person is logged out on their next refresh.
- **Roles (Users tab, Role column)**:
  - **Staff** (one view login per shop): look up stock and reports. Sold today is sent as a request; the shop's Manager or an Admin approves it before stock is deducted.
  - **Manager**: records sales directly; approves Staff sales and confirms arriving transfers for their shops (own shop + column G); *requests* stock in, stock out, adjustments and transfers, which an Admin approves. Gets a 🔔 for their shops.
  - **Admin**: everything directly; approves or rejects requests (Report → Approvals, Transfer tab). Only Admins change stock counts directly.
- **Requests tab**: every Manager request with status (PENDING / APPROVED / REJECTED / CANCELLED), who asked and who decided.
- **Notifications**: the owner's 🔔 shows movements by anyone else since last opened, plus requests waiting. It refreshes every minute while the app is open.
- **Logins tab**: every login attempt, with time, user, shop, device and Result (OK / WRONG PASSWORD / LOCKED 15 MIN).
- **Login security**: 5 wrong passwords lock that User ID for 15 minutes. A successful login gives the phone a login pass (the password is never stored on the phone). The pass lasts 30 days and stops working at once when that user's password is changed, the user is set inactive (Active = N), or they tap Log out. To log someone out of every device, change their password.
- **Shops column (Users tab, column G)**: for Managers, the shops they work for besides their own: blank = own shop only, a list such as `CCM, 4EYE, SS`, or `ALL`. They can record sales and send requests for any of those shops (a "Working for" selector appears in the app). Ignored for Staff and Admins.
- **Report tab (app)**: Export (stock list to Excel, any shop/brand), Adjust (set counted quantity with a reason; logged as ADJUST), Activity (all movements by shop/type/date, to Excel), Import (Admin; replaces a shop's stock from a POS export). Tap any frame for its full activity, including the opening stock loaded from the POS reports.
- **Cost code**: type the cost in RM in the Stock tab's **Cost** column. Staff see only the letters (RODENSTICK = 1234567890, whole ringgit: 384.48 → 384 → DIE). The cost itself never reaches the app.
- **Transfers**: a shop requests → the Admin approves or rejects in the Transfer tab (stock leaves the sending shop on approval and shows "+n coming") → the receiving shop taps **Received** (stock is added). Every step is in the **Transfers** and **Log** tabs.
- **Admin** users can switch the shop they work as (More tab) and load POS stock exports.

All data lives in **one Google Sheet** that you own. You can open it any time to check or fix numbers.

---

## One-time setup (about 15 minutes, owner only)

1. **Create the Sheet.** In Google Drive: New → Google Sheets. Name it `Stock Finder`.
2. **Add the code.** In the Sheet: Extensions → Apps Script.
   - Replace everything in `Code.gs` with the contents of [`Code.gs`](Code.gs).
   - Click **+** next to Files → **HTML**, name it `Index` (exactly), and paste in [`Index.html`](Index.html).
3. **Turn on Drive (needed to read scanned DOs).** In the Apps Script editor's left bar, click **Services +** → choose **Drive API** → keep version **v3** → Add.
4. **Create the sheets.** At the top, pick the function `setup` → **Run**. Approve the permissions it asks for (it is your own script).
   Back in the Sheet you will now see the tabs **Stock, Shops, Log, Settings**.
5. **Enter your shops.** Tab **Shops**: one row per shop.
   | Code | Name | PIN | Active |
   |---|---|---|---|
   | KLCC | Suria KLCC | 4821 | Y |
   | MV | Mid Valley | 7305 | Y |
   - `Code` is short, with no spaces. It becomes a column in the **Stock** tab automatically.
   - Delete the two sample rows (S1/S2), and delete the `S1`/`S2` columns in **Stock**.
   - Set your own admin PIN in **Settings → AdminPIN** (it starts as 9999).
6. **Publish the page.** Deploy → New deployment → type **Web app**:
   - Execute as: **Me**
   - Who has access: **Anyone** (staff don't need Google accounts. Shop PINs protect every change.)
   - Copy the **Web app URL**.
7. **Put it on each shop's phone/iPad.** Open the URL → Share → **Add to Home Screen**. Log in once with that shop's PIN and staff name. The phone stays logged in.

> When you change the code later: Deploy → Manage deployments → ✏️ → Version: **New version** → Deploy. The URL stays the same.

## First stock load (from each POS)

1. Export a stock-on-hand report from that shop's POS as Excel or CSV.
2. Open the page → **More** → enter the admin PIN → choose the shop → choose the file.
3. Match the columns. You can use either one **Full code** column (e.g. `0RB2140 901 50-22`) or separate Model / Colour / Size columns, plus **Quantity on hand**. UPC and Description are optional but useful.
   Keep **Ray-Ban only** ticked to skip other brands. The preview shows how many SKUs and frames will load.
4. Press **Replace … stock**. The column choices are remembered per shop for next time, so a stock-take re-import is quick.

## Daily routine for staff

- **Customer asks for a model** → Find → type the model. A green chip means that shop has it.
- **Closing** → Sold today → add each Ray-Ban sold (type the model or scan its barcode) → Save. The list stays on the phone until it is saved, so it can be built up during the day.
- **Delivery arrives** → Receive → photograph each DO page → Read DO → **check every line and quantity against the paper** → enter the DO number → Save. Anything not found can be added with **+ Item not in list yet**.
- **Sending a frame to another shop** → Transfer → choose the shop → add frames → Record.

## Good to know

- **SKU = Model + Colour + Size**, e.g. `RB2140 901 50`. The leading `0` Luxottica prints (`0RB2140`) and the bridge size (`-22`) are dropped so every source matches.
- **Photos**: tap an item → Add photo. Photos are saved in the Drive folder *Stock Finder - photos* (anyone with the link can view them). Original DO scans are kept in *Stock Finder - DO scans*.
- **Red chip / "only N here"**: the count went below zero or the shop doesn't have enough. Usually this means a sale or delivery was missed. Check the item's movements and correct it in the Sheet.
- **Correcting a number by hand**: edit the shop column in the **Stock** tab. Avoid doing this at the exact moment staff are saving, because the page writes the whole tab.
- **Log** tab: every sale, delivery, transfer and import, with time, shop, staff, quantity and the balance after.
- **Other brands later**: add a prefix in `BRAND_PREFIX` (top of both files), e.g. `OO: 'Oakley'`. Reading those brands' codes from DOs needs a small change to the code pattern.
- **Reading DOs depends on scan quality.** Flat, well-lit photos work best. Long DOs: upload each page as its own photo. Staff must always check the result before saving.

## Updating the server (one tap)

One-time setup (computer or Safari "Request Desktop Website"):
1. Switch on the **Apps Script API**: script.google.com/home/usersettings → Google Apps Script API → On.
2. Apps Script → ⚙️ Project Settings → tick **Show "appsscript.json" manifest file in editor**. Open `appsscript.json`, replace everything with the `appsscript.json` from this repository, Save.
3. Paste the newest Code.gs, Save.
4. Choose **setupAutoUpdate** in the function list → ▷ Run → Allow. The log says "OK: Apps Script API works".
5. Deploy → Manage deployments → ✏️ → New version → Deploy (the last time by hand).

After that: Stock Finder → **More → Server → Update server** (Admins only). It takes Code.gs only from this repository's main branch, keeps Index.html and appsscript.json, publishes a new version on the same web address and records "SERVER UPDATE" in the Log tab. If anything fails, the running version stays.

## Monthly stock take

Report → **Stock take**. Anyone who works for the shop (Staff too) can count.

1. Record today's sales first, then count before opening or after closing.
2. **Start stock take.** Others at the shop open the same page and count with you; each phone shows the others' work within a few seconds.
3. For each frame: tap **✓** if the shelf matches the system, otherwise type how many are there (0 if missing). Every tap is saved at once, so anyone can stop and someone else can carry on later.
4. A frame on the shelf that isn't on the list: use **Found a frame** and count it.
5. When everything is checked, **Send to owner**. The differences go to Admin approval as one request; on approval the stock is corrected. Rejected → the stock take reopens for a recount. An Admin's own stock take is applied straight away.

**Export** gives the shop's list (model, colour, size, quantity) with a ✓ beside correct frames and the counted number for the rest; before starting it's a blank paper count sheet.
Tabs created automatically: `StockTakes` (one row per stock take) and `StockTakeLines` (every check, who and when).

## Telegram notifications (free)

Telegram messages for approvals waiting, requests approved or rejected, and stock moved by others.
Admins also get **every sale** (frames, receipt, which account, which shop, who approved), including their own, and **every login** (who, which shop, which phone) plus a warning when a login is locked after 5 wrong passwords.

**Owner, once:**
1. In Telegram, open **@BotFather** → send `/newbot` → give a name (e.g. *IWG Stock Finder*) and a username ending in `bot`. Copy the **token** it gives you.
2. Apps Script → ⚙️ Project Settings → Script properties → **Add script property**: `TELEGRAM_BOT_TOKEN` = the token. Keep it secret. Never paste it into chats or the code.
3. Deploy the latest Code.gs as a new version.

**Each person, once:** Stock Finder → **More** → **1. Connect Telegram** → Telegram opens → tap **START** → back in Stock Finder tap **2. I pressed Start**. The link works for 15 minutes and only once.

To stop: More → Turn off Telegram notifications. To cut someone off, remove the `tg_<userid>` script property.

## Phone notifications (free, via OneSignal)

Who gets what: approvers get "Approval needed" (Admins for everything; a shop's Manager for Staff sales); the person who asked gets "Request approved / rejected"; Admins and the shop's Managers get "stock moved" when someone else sells, receives, adjusts or transfers. Nobody is notified about their own actions.

One-time setup (owner):
1. Sign up free at onesignal.com → **New App/Website** → name it `Stock Finder` → platform **Web** → **Typical Site**.
2. Site URL `https://stock.iweargroup.com`; leave the service worker settings at their defaults (the file `OneSignalSDKWorker.js` is already on the site). Save.
3. In OneSignal **Settings → Keys & IDs**: copy the **App ID**, and create/copy a **REST API key**.
4. In the Sheet → Extensions → Apps Script → ⚙️ **Project Settings** → **Script properties** → add `ONESIGNAL_APP_ID` (the App ID) and `ONESIGNAL_REST_KEY` (the REST API key) → Save. Keep the REST key secret: never paste it in chat or in the code.
5. Deploy the latest Code.gs as a new version.

Each person, once per phone: **iPhone (iOS 16.4+)**: Safari → Share → Add to Home Screen → open from the icon → More → Turn on notifications → Allow. **Android**: open in Chrome → More → Turn on notifications → Allow.
