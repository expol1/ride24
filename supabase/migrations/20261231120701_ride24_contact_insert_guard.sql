CREATE FUNCTION public.ride24_contact_insert_guard() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  IF current_user NOT IN ('postgres','supabase_admin','service_role') THEN
    NEW.admin_reply := NULL;
    NEW.replied_at := NULL;
    NEW.status := 'new';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.ride24_contact_insert_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER ride24_contact_insert_guard BEFORE INSERT ON public.contact_messages FOR EACH ROW EXECUTE FUNCTION public.ride24_contact_insert_guard();
