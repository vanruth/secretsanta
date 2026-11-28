# Secret Santa (Vercel + Notion)

A Secret Santa site where people join with their own name, wishlist and passphrase. An external referee runs and checks the draw. The organiser never sees who has whom, and nobody needs a Claude account.

Everything is saved in two Notion databases that the site creates for you. Matches and private keys are encrypted in each person's browser before they reach Notion, so the Notion owner sees names, wishlists and scrambled text, never the pairs.

---

## Set it up (about 15 minutes, once)

### 1. Notion: make a home page and a connection

1. In Notion, create an empty page called **Secret Santa**. The site will put its databases inside it.
2. Go to **notion.com/my-integrations** and create a new **internal** integration. Name it "Secret Santa" and pick your workspace. Under capabilities, keep **Read**, **Update** and **Insert content** switched on.
3. Copy the integration's **secret** (it starts with `ntn_` or `secret_`). This is your `NOTION_TOKEN`. Keep it private.
4. Go back to the **Secret Santa** page, click **•••** (top right) → **Connections**, and add your "Secret Santa" integration.
5. Copy the page's link (**Share → Copy link**). This is your `NOTION_PAGE_ID`. The whole link works.

### 2. GitHub: upload the files

1. Create a free account at github.com if you don't have one.
2. Click **+ → New repository**. Name it `secret-santa`, choose **Private**, and click **Create repository**.
3. On the empty repository page, click **uploading an existing file**.
4. Drag in everything from this folder: `index.html`, `package.json`, `vercel.json`, `README.md` and the whole **api** folder. Use Chrome or Edge so the folder uploads with its contents.
5. Click **Commit changes**.

### 3. Vercel: put it online

1. Sign in at vercel.com with your GitHub account. The free Hobby plan is fine for personal use.
2. Click **Add New → Project**, find `secret-santa` and click **Import**.
3. Leave the framework as **Other**. Open **Environment Variables** and add both:
   - `NOTION_TOKEN` = your integration secret
   - `NOTION_PAGE_ID` = your Notion page link
4. Click **Deploy**.

### 4. Check it works

Open `https://YOUR-PROJECT.vercel.app/api/santa?action=health`.

- `{"ok":true,...}` means you're done. Two databases, **Secret Santa · Events** and **Secret Santa · People**, now appear in your Notion page.
- An error message explains what to fix. The usual ones:
  - *"Notion rejected the token"*: re-copy the secret into Vercel.
  - *"Notion can't see the page"*: repeat step 1.4.
  - *"not set up yet"*: the variables are missing. Add them, then in Vercel go to **Deployments → ••• → Redeploy**.

If you change an environment variable later, redeploy for it to take effect.

---

## Running an exchange

1. **Organiser:** open your site, fill in **Create an event** and choose a referee option. You get:
   - a **join link**: share it with everyone;
   - your **organiser link**: keep it private. It's the only way to manage the event from another device;
   - a **referee invite**: send it privately to your referee. Whoever opens it first and sets a passphrase becomes the referee.
2. **Participants:** open the join link and enter their name, wishlist and a passphrase. They can come back any time to edit their wishlist.
3. **Organiser:** add any pairs who shouldn't match, then **Lock sign-ups** once there are at least 3 people.
4. **Referee:** opens their link, runs the draw, checks the list and presses **Release matches**.
5. **Participants:** come back, sign in if needed, and tap **Reveal my match**. You can see on your organiser desk who has opened theirs.

You can run as many events as you like on the same site.

---

## Good to know

- **Passphrases can't be reset.** They are the only key to each person's match. If someone forgets theirs before the draw, remove them and ask them to join again.
- **Don't rename the Notion databases or their columns.** The site looks them up by name. Adding your own views, filters or sorts is fine.
- **Who can see what:**
  - Participants see only their own match.
  - The referee sees the full list.
  - The organiser sees names, wishlists and who has opened their match, but not the pairs.
  - Anyone with access to the Notion page sees names and wishlists, plus scrambled text for keys and matches.
- **Trust, honestly:** whoever controls the Vercel project or the Notion workspace could change the site's code or tamper with sign-ups before the draw. The encryption stops them *reading* matches from stored data. It doesn't make a dishonest site owner impossible. For an office or family exchange, that's the right trade-off.
- Notion allows about three requests a second. Big groups (40+) may take several seconds to draw.
