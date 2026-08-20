# MediScan v6 — personal client medicine tracking

MediScan is a mobile-first static web app with a Supabase backend. Every client can create an account, keep a personal medicine plan, log doses, set browser reminders, upload current medicine photos or clinic/hospital lists, and read source-linked general medicine overviews. An allowlisted admin can see all client profiles, plans, and uploads, record review notes, and assign medicines with reminder times.

MediScan is a tracking aid, not a medical device. It does not diagnose, prescribe, verify a pill from a picture, or replace a medicine label, clinician, pharmacist, or emergency service.

## Included

- `signup.html`: name, age, email, password, confirmation, and safety consent
- `signin.html` and `reset-password.html`: Supabase password authentication and recovery
- `dashboard.html`: separate private dashboard for each client
- Personal medicines, daily schedules, taken/snoozed dose logs, and browser alerts
- Private image/PDF uploads up to 8 MB with expiring preview links
- Source-linked medicine guide with safe unknown-medicine behavior
- `admin.html`: all-client directory, medicine plans, upload review, medicine assignment, inbox, guide editor, and settings
- Supabase schema, Auth profile trigger, private Storage bucket, explicit Data API grants, and row-level security
- Responsive animation with reduced-motion support
- Vercel, Netlify Drop, PWA, and local-preview configuration

## 1. Connect Supabase

1. Create a Supabase project.
2. Open **SQL Editor**, paste the entire contents of `supabase/schema.sql`, and run it once. Re-running it is supported for upgrades.
3. In **Project Settings / API**, copy the Project URL and the publishable key (`sb_publishable_...`). The older anon JWT format is also accepted.
4. Replace the two placeholders in `assets/supabase-config.js`:

```js
window.MEDISCAN_CONFIG = Object.freeze({
  supabaseUrl: 'https://YOUR_PROJECT.supabase.co',
  supabasePublishableKey: 'sb_publishable_YOUR_KEY'
});
```

Never place a secret key or service-role key in this project.

### Authentication URL settings

In **Authentication → URL Configuration**:

- Set **Site URL** to the final production URL, for example `https://your-site.vercel.app`.
- Add redirect URLs for the production domain. The simplest option is `https://your-site.vercel.app/**` or `https://your-site.netlify.app/**`.
- While testing locally, also allow `http://localhost:4173/**`.

Email confirmation can stay enabled. A new client will be asked to confirm the email before entering the dashboard. Configure the Supabase email provider before a high-volume launch.

### Create the admin

1. Create the admin in **Authentication → Users**.
2. In **SQL Editor**, run this after replacing the email:

```sql
insert into public.admins (user_id, email)
select id, email
from auth.users
where email = 'YOUR_ADMIN_EMAIL'
on conflict (user_id) do update set email = excluded.email;
```

Open `/admin.html` and sign in with that account. Admin access comes from the database allowlist, never from editable user metadata.

## 2. Deploy on Vercel

### Vercel dashboard

1. Extract this ZIP into a Git repository. Keep `index.html` at the repository root.
2. Import the repository in Vercel.
3. Choose **Other** as the framework preset.
4. Leave **Build Command** empty and set **Output Directory** to `.` if Vercel asks.
5. Deploy, then add the final Vercel domain to Supabase Authentication URL Configuration.

### Vercel CLI

From the extracted folder:

```bash
npx vercel --prod
```

The included `vercel.json` enables clean URLs and security headers.

## 3. Deploy with Netlify Drop

1. Configure Supabase in the extracted files first.
2. Drag the extracted `mediscan-publish-ready` folder into [Netlify Drop](https://app.netlify.com/drop), or upload a ZIP whose root directly contains `index.html`.
3. Add the generated Netlify domain to Supabase Authentication URL Configuration.
4. Test signup, email confirmation, login, upload, client dashboard, and `/admin.html`.

No build command is required. `netlify.toml` publishes the project root.

## Local preview

With Node.js 18 or newer:

```bash
npm run dev
```

Then open `http://localhost:4173`.

## Important production behavior

- Each client sees only their own profile, medicines, schedules, logs, and files. Allowlisted admins can review all clients.
- Medical files are stored in the private `medical-uploads` bucket. The UI creates short-lived signed URLs rather than public file URLs.
- Uploads enter a review queue. This version intentionally does not claim to identify medicines or interpret prescriptions automatically. An admin can review the original and assign a medicine/reminder to the client.
- Browser reminders are best-effort and checked while MediScan is open or active as an installed PWA. They are not a substitute for an operating-system or pharmacy reminder.
- The public reminder demo remains device-local. Signed-in client data uses Supabase.
- Age and medical uploads may be regulated personal data. Before serving real patients—especially minors—the site owner must add the privacy notice, retention/deletion policy, consent process, access controls, and legal safeguards required in the deployment country.

## Launch checklist

- [ ] `supabase/schema.sql` completes without an error
- [ ] Project URL and publishable key are in `assets/supabase-config.js`
- [ ] Production and local URLs are allowed in Supabase Auth URL Configuration
- [ ] A new client can sign up, confirm email, sign in, and reset a password
- [ ] Profile name and age save in the personal dashboard
- [ ] Medicine add/edit/pause/delete and daily taken/snooze actions work
- [ ] An image or PDF upload appears privately for both client and admin
- [ ] Admin allowlist login works and all non-admin clients appear
- [ ] Admin can save an upload review and assign a medicine/reminder
- [ ] Source-linked guide, contact inbox, and settings editor work
- [ ] Mobile widths, reduced motion, and notification permission were tested
- [ ] Site is served over HTTPS

## Project structure

```text
mediscan-publish-ready/
├── index.html
├── signup.html
├── signin.html
├── reset-password.html
├── dashboard.html
├── admin.html
├── 404.html
├── manifest.webmanifest
├── sw.js
├── vercel.json
├── netlify.toml
├── package.json
├── preview-server.mjs
├── assets/
│   ├── styles.css
│   ├── auth.css
│   ├── client.css
│   ├── admin.css
│   ├── app.js
│   ├── auth.js
│   ├── dashboard.js
│   ├── admin.js
│   ├── supabase-config.js
│   └── icon.svg
└── supabase/
    └── schema.sql
```
