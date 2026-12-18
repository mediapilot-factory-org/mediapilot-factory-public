LOCK TABLE channel_private_test_receipts IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM channel_private_test_receipts) THEN
    RAISE EXCEPTION 'Channel private test receipts prevent rollback';
  END IF;
END $$;

DROP TRIGGER redact_channel_private_test_on_youtube_withdrawal ON youtube_data_erasure_requests;
DROP FUNCTION redact_channel_private_test_on_youtube_withdrawal();
DROP TABLE channel_private_test_receipts;
