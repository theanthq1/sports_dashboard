# Sports Lines Dashboard

This is the first hosted workflow for NBA and men's college basketball. It uses Supabase for the database, scheduler, backend functions, and authentication. It does not send email yet.

## What it does

- The web dashboard lets you sign in and click **Run today's games**.
- `start-run` makes one Oddize request and stores the day's games, opening spreads, and `game start - 15 minutes` check times.
- Supabase Cron invokes `process-due-checks` every minute.
- Games with the same 15-minute target are processed in one Oddize request.
- Each sportsbook's current spread is compared with its recorded opening spread.
- Games and lines remain visible on the Today tab with statuses: `waiting`, `pre-game`, `active`, or `result`.
- The Graded Results tab keeps completed games permanently.
- `update-results` checks completed scores from ESPN every ten minutes and records the winner and final score.

## Supabase setup

1. Create a free Supabase project.
2. In Supabase, open Database → Extensions and enable `pg_cron` if it is not already enabled. The SQL file also attempts to enable it automatically.
3. Open SQL Editor and run `supabase/schema.sql`.
4. In Project Settings → API, copy the project URL and publishable key into `frontend/index.html`.
5. Set these Edge Function secrets:

```text
ODDIZE_API_KEY=your_oddize_key
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_SECRET_KEY=your_supabase_secret_key
CRON_SECRET=choose-a-long-random-value
```

6. Store the Cron URL and secret in Supabase Vault. Run this after replacing the values. Vault stores the secret encrypted.

```sql
create extension if not exists supabase_vault with schema vault;

select vault.create_secret(
  'https://your-project.supabase.co/functions/v1',
  'project_url'
);

select vault.create_secret(
  'the-same-value-as-CRON_SECRET',
  'cron_secret'
);
```

7. Deploy the four functions in `supabase/functions` using the Supabase CLI:

```bash
supabase functions deploy start-run
supabase functions deploy process-due-checks --no-verify-jwt
supabase functions deploy update-statuses --no-verify-jwt
supabase functions deploy update-results --no-verify-jwt
```

Set the function secrets with:

```bash
supabase secrets set ODDIZE_API_KEY="your_oddize_key" SUPABASE_URL="https://your-project.supabase.co" SUPABASE_SECRET_KEY="your_supabase_secret_key" CRON_SECRET="the-same-value-as-CRON_SECRET"
```

8. Host `frontend/index.html` as a static site. GitHub Pages is sufficient for the testing version. The page uses Supabase Auth, so enable email/password authentication in Supabase Authentication settings.

## Important behavior

The system stores opening lines before the check. At the scheduled check, a game is marked `unchanged` only when every stored sportsbook/team spread has the same point value. A moved or missing line is excluded from qualifying results but remains visible on the daily dashboard for transparency.

The function takes a snapshot when Cron notices the target time. Cron runs once per minute, so this is a 15-minute snapshot with normal scheduler seconds of variation, not a guaranteed millisecond-precise capture.

The current version uses only point spreads. It does not compare prices such as `-110`, and it does not send email yet.
