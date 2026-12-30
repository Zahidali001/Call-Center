This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

## Local environment

Local development needs the same environment variables configured in the
Vercel project. Copy `.env.example` to `.env.local` and replace the
placeholders with values from Supabase Project Settings > API. The
`SUPABASE_SERVICE_ROLE_KEY` is server-only: do not expose it in the browser,
commit it, or prefix it with `NEXT_PUBLIC_`.

Keep `NEXT_PUBLIC_APP_ORIGIN` set to the canonical public HTTPS origin. It is
used to restrict the app's CORS response header to the approved application
origin instead of allowing every website.

Production responses use a per-request nonce-based Content Security Policy.
The policy keeps inline style attributes for the progress indicators used by
the UI, but no longer permits inline script execution or inline style elements.

The daily admin source-report importer accepts CSV files only. It reads the
file as text, enforces a 10 MB file limit, a 25,000-row limit, and a 100-column
limit, then sends normalized rows to the authenticated analysis endpoint. The
expected source-report mappings include `visit_date`, `m_code`, `Cell`, `Name`,
and `CURRENT BRAND`.

After changing dependencies, run `npm install` to refresh `package-lock.json`,
then run `npm run build` and `npm audit --omit=dev` before deployment.

After changing `.env.local`, stop and restart `npm run dev`.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.

## Android publication sync

The Android app reads publication state from Firebase Realtime Database at
`integrity_publish_status`. The web project synchronizes that state after an
Admin publishes or reopens a reporting date.

Configure these server-only Vercel environment variables:

- `FIREBASE_DATABASE_URL` (optional; defaults to the BA Tracker database URL)
- `FIREBASE_DATABASE_SECRET` (required; Firebase Realtime Database admin token)

After deployment, open Report Publishing and select **Sync Android Status** to
backfill dates that were published before this synchronization was installed.
