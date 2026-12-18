DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM story_approved_kickoff_receipts
  ) THEN
    RAISE EXCEPTION
      'Migration 0021 rollback would destroy durable StoryApproved kickoff evidence';
  END IF;
END;
$$;

DROP TABLE IF EXISTS story_approved_kickoff_receipts;

DROP FUNCTION IF EXISTS protect_story_approved_kickoff_receipt();
