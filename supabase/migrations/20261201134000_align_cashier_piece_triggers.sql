-- ==============================================================================
-- Migration : Alignement des triggers de numérotation des pièces de caisse (20261201134000)
--
-- Contexte : la base de production attribue la pièce comptable CSH1/AAAA/NNNNN
-- uniquement lors de la comptabilisation (status = 'posted'), via
-- assign_piece_comptable_on_post (cf. supabase/recovery/remote_public_schema.sql).
-- Les migrations du dépôt créaient au contraire trg_assign_piece_comptable
-- (BEFORE INSERT, sur chaque ligne, brouillons compris). Une base reconstruite
-- depuis le dépôt numérotait donc les brouillons, contrairement à la production.
--
-- Cette migration est idempotente : appliquée en production, elle ne fait que
-- réaffirmer l'état existant ; appliquée sur une base neuve, elle l'aligne.
--
-- Le serveur Node ne calcule plus aucun numéro : il s'appuie exclusivement sur
-- ces triggers (attribution atomique via cashier_piece_counters).
--
-- Note : les fichiers 202609200001_* / 20260920220725_202609200001_* et
-- 202609201200_* / 20260921001957_202609201200_* sont des doublons historiques.
-- Ils sont conservés car leurs versions figurent probablement dans l'historique
-- des migrations distantes ; les supprimer casserait `supabase db push`.
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.cashier_piece_counters (
  annee integer PRIMARY KEY,
  dernier_numero integer NOT NULL DEFAULT 0
);

CREATE OR REPLACE FUNCTION public.assign_piece_comptable_on_post()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  annee_piece integer;
  prochain_numero integer;
  candidat_piece text;
  existe boolean;
BEGIN
  -- Un utilisateur connecté non administrateur (accès PostgREST direct) ne peut
  -- jamais imposer sa propre pièce à l'insertion. Sur UPDATE, la pièce existante
  -- est protégée par trg_protect_cashier_transaction_integrity.
  IF TG_OP = 'INSERT' AND (SELECT auth.uid()) IS NOT NULL AND NOT public.is_admin() THEN
    NEW.piece_comptable := NULL;
  END IF;

  IF NEW.piece_comptable IS NOT NULL AND btrim(NEW.piece_comptable) <> '' THEN
    RETURN NEW;
  END IF;

  IF NEW.status <> 'posted' THEN
    RETURN NEW;
  END IF;

  annee_piece := COALESCE(
    NULLIF(substring(NEW.date::text FROM '^(\d{4})-'), '')::int,
    NULLIF(substring(NEW.date::text FROM '(\d{4})$'), '')::int,
    EXTRACT(YEAR FROM now())::int
  );

  INSERT INTO public.cashier_piece_counters (annee, dernier_numero)
  VALUES (annee_piece, 0)
  ON CONFLICT (annee) DO NOTHING;

  LOOP
    UPDATE public.cashier_piece_counters
    SET dernier_numero = dernier_numero + 1
    WHERE annee = annee_piece
    RETURNING dernier_numero INTO prochain_numero;

    IF prochain_numero IS NULL THEN
      RAISE EXCEPTION 'Impossible d''obtenir le compteur de caisse pour l''année %', annee_piece;
    END IF;

    candidat_piece := 'CSH1/' || annee_piece || '/' || lpad(prochain_numero::text, 5, '0');

    SELECT EXISTS (
      SELECT 1 FROM public.cashier_transactions WHERE piece_comptable = candidat_piece
    ) INTO existe;

    IF NOT existe THEN
      NEW.piece_comptable := candidat_piece;
      EXIT;
    END IF;
  END LOOP;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.assign_piece_comptable_on_post() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.assign_piece_comptable_on_post() TO service_role;

-- Suppression de l'ancien trigger qui numérotait chaque insertion (brouillons compris)
DROP TRIGGER IF EXISTS trg_assign_piece_comptable ON public.cashier_transactions;

DROP TRIGGER IF EXISTS trg_assign_piece_comptable_on_post_insert ON public.cashier_transactions;
CREATE TRIGGER trg_assign_piece_comptable_on_post_insert
  BEFORE INSERT ON public.cashier_transactions
  FOR EACH ROW
  WHEN (NEW.status = 'posted')
  EXECUTE FUNCTION public.assign_piece_comptable_on_post();

DROP TRIGGER IF EXISTS trg_assign_piece_comptable_on_post_update ON public.cashier_transactions;
CREATE TRIGGER trg_assign_piece_comptable_on_post_update
  BEFORE UPDATE OF status ON public.cashier_transactions
  FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM NEW.status AND NEW.status = 'posted')
  EXECUTE FUNCTION public.assign_piece_comptable_on_post();

-- Garantie d'unicité des pièces (déjà présente en production)
CREATE UNIQUE INDEX IF NOT EXISTS uq_cashier_transactions_piece_comptable
  ON public.cashier_transactions (piece_comptable)
  WHERE piece_comptable IS NOT NULL;

-- Recalage des compteurs sur les numéros les plus élevés déjà attribués
INSERT INTO public.cashier_piece_counters (annee, dernier_numero)
SELECT
  (regexp_match(piece_comptable, '^CSH1/(\d{4})/(\d+)$'))[1]::int AS annee,
  MAX((regexp_match(piece_comptable, '^CSH1/(\d{4})/(\d+)$'))[2]::int) AS dernier_numero
FROM public.cashier_transactions
WHERE piece_comptable ~ '^CSH1/\d{4}/\d+$'
GROUP BY 1
ON CONFLICT (annee) DO UPDATE
  SET dernier_numero = GREATEST(public.cashier_piece_counters.dernier_numero, EXCLUDED.dernier_numero);
