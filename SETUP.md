# IDC Portal: free setup guide (about 20 minutes)

Everything below is free: **Supabase** (database, logins, image storage) and **GitHub Pages** (hosts the site). No card needed for either.

## 1. Create the free Supabase project
1. Sign up at supabase.com and click **New project** (choose the Free plan, pick any region, set a database password and save it).
2. Open **SQL Editor > New query**, paste the whole of `sql/schema.sql` and click **Run**. You should see "Success".
3. Open **Authentication > Providers > Email** and **turn OFF "Confirm email"** (the portal uses technical emails, so no confirmation mail can be sent).
4. Open **Project Settings > API** and copy the **Project URL** and the **anon public** key.

## 2. Connect the site
Open `js/config.js` and paste the Project URL and anon key between the quotes. (The anon key is safe to be public. The database rules protect the data.)

## 3. Put the site online (GitHub Pages)
1. Create a free GitHub account, then a **new public repository** (e.g. `idc-portal`).
2. Upload everything in this folder (`index.html`, `styles.css`, `assets`, `js`; the `sql` folder and this guide are optional).
3. Repository **Settings > Pages > Build and deployment > Deploy from a branch > main / (root) > Save**.
4. After a minute your portal is live at `https://YOUR-USERNAME.github.io/idc-portal/`. Share that link.

## 4. Create the admin and the 4 judges
For you and for each judge:
1. Supabase **Authentication > Users > Add user > Create new user**: enter an email and password, and tick **Auto Confirm User**.
2. In **SQL Editor** run (change the email, role and name):
```sql
insert into public.profiles(user_id, role, display_name)
select id, 'admin', 'Organizer' from auth.users where email = 'you@example.com';
-- for judges use 'judge' instead of 'admin', e.g. 'Judge 1'
```
Judges and admin sign in on the portal with their **email + password** (participants use their ID). The admin can grade too.

## 5. Running the contest
| When | What you do |
|---|---|
| Participant pays | They open the portal > **Request access** and fill the form |
| Registrations tab | Click **Approve**. The portal makes the ID (`IDC-001`, `IDC-002`…) and an activation code, then offers **Open WhatsApp** with the message ready to send |
| Participant | **Activate** tab: ID + email + code, chooses a password, then signs in with ID + password |
| Each day | **Manage briefs**: pick the day number, category, upload the flyer, set the deadline, tick **Published** |
| Participants | Upload up to 6 designs per brief (the limit is editable in Settings). After the deadline uploads still work but show a **Late** flag |
| Judging | **Grade designs**: pick a brief, score each design on the criteria and add a comment. Each judge grades independently |
| Results | **Settings**: tick "Publish scores" when ready. **Leaderboard** shows the ranking and a CSV download |

Forgot password: **Registrations > Reset password**, then send the new one on WhatsApp. Lost activation code: **New code**.

## How scores are calculated
- Default criteria (editable in Settings): Creativity 30, Brief adherence 30, Typography 20, Execution 20 = 100.
- A design's score = the **average of all judges** who graded it.
- For each brief, a participant's score = their **best design** that day (so posting more designs never inflates the total).
- Overall winner = highest **total across all 10 briefs** (max 1000).
- Judges see only Participant IDs, not names.

## Free-plan limits to know
- **Storage is 1 GB.** Images are auto-compressed to about 500 KB, so roughly 2,000 designs fit. If you expect more than that, lower the per-brief limit in Settings or ask for a link to Behance/Drive for extras.
- **Supabase pauses a free project after about 1 week with no activity.** Open the portal (or the Supabase dashboard) at least once a week, and just before the contest starts. If paused, click **Restore** in the dashboard.
- Deleting a brief deletes the designs submitted to it.
