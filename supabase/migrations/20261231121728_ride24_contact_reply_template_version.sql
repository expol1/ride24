ALTER TABLE public.contact_reply_deliveries ADD COLUMN template_version smallint NOT NULL DEFAULT 1 CHECK (template_version IN (1, 2));
