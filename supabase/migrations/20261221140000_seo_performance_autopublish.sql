-- Opt-in, metadata-only performance optimization; existing permissions and daily correction counter are unchanged.
ALTER TABLE public.seo_settings ADD COLUMN IF NOT EXISTS auto_performance_publish boolean NOT NULL DEFAULT false;
