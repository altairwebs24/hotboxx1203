-- Lets the admin dashboard receive new orders instantly (Supabase Realtime).
-- Only admins can read orders from the browser; customers still only see their own
-- order status through the existing server functions.

GRANT SELECT ON public.orders TO authenticated;

DROP POLICY IF EXISTS "admins read orders" ON public.orders;
CREATE POLICY "admins read orders"
ON public.orders FOR SELECT TO authenticated
USING (public.is_admin(auth.uid()));

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'orders'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.orders;
  END IF;
END $$;
