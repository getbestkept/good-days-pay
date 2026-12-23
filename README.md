# Good Day's Pay

Hours, payments and invoices for each client. A plain web page (no build step) that saves to Supabase.

- `index.html`: the whole app
- `config.js`: Supabase address and publishable key (safe to be public; never put a secret or service_role key here)
- `supabase/schema.sql`: tables, access rules and the invoice file store
- `lib/`: Supabase client, ExcelJS and jsPDF
