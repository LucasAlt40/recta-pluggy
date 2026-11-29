-- Prints one line per table: name, number of rows and a fingerprint of the whole content.
-- Same output on two servers = same data. It shows no financial data. Sessions and login
-- attempts are left out because they change on every access.
\pset format unaligned
\pset tuples_only on
\pset fieldsep ' '
SET timezone = 'UTC';
SET extra_float_digits = 1;
SELECT format(
  'SELECT %L, count(*), coalesce(left(md5(string_agg(h, '''' ORDER BY h COLLATE "C")), 12), ''-'') FROM (SELECT md5(t::text) AS h FROM public.%I t) s;',
  table_name, table_name)
FROM information_schema.tables
WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
  AND table_name NOT IN ('sessions', 'login_attempts')
ORDER BY table_name COLLATE "C"
\gexec
